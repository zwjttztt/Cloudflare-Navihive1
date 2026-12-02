// src/API/methods/recycle.ts
// NavigationAPI 的「recycle」域方法体。
//
// 这些是类的成员，只是搬到了独立文件：方法体与拆分前**逐字一致**，
// 用 `this: NavigationAPI` 让 TS 认得 this，再由 http.ts 用 Object.assign 混回原型。
// 别在这个文件里 new NavigationAPI，也别在模块顶层读它的状态。

import { newUuid } from "../../utils/uuid";
import type { NavigationAPI } from "../http";
import {
    AUDIT_RETENTION_DAYS,
    AUDIT_RETENTION_DAYS_KEY,
    AUDIT_RETENTION_DAYS_MAX,
    AUDIT_RETENTION_DAYS_MIN,
    RETENTION_DAYS,
    RETENTION_DAYS_KEY,
    RETENTION_DAYS_MAX,
    RETENTION_DAYS_MIN,
} from "../configKeys";
import { D1PreparedStatement } from "../schema";
import { RecycleBatchRestoreResult, Site } from "../types";
import { GROUP_RESTORE_COLUMNS, SITE_RESTORE_COLUMNS } from "./internals";
import { chunkByParamBudget, chunkStatements, D1_MAX_BOUND_PARAMS } from "../d1Limits";
import { logger } from "../../../shared/logger";

/**
 * 表里**已经占用**的 id（还原时用来判断「这个 id 还空着吗」）。
 *
 * 为什么需要它（D-21，2026-10-30）：还原用的是 `INSERT OR REPLACE INTO sites`，
 * 而 OR REPLACE 是按**主键冲突**替换整行。于是「删了两次、两次的 id 恰好一样」
 * （删 → 回收站 A；又建一张卡正好复用同一个 id → 再删 → 回收站 B）时，
 * 连着还原 A 和 B，第二次会把第一次刚还原出来的卡片**静默顶掉** ——
 * 用户看到的现象就是「删两次只能恢复一次」。
 * 现在还原前先问一句这个 id 还空着吗，被占了就让 SQLite 另分配一个 id，两张卡都在。
 *
 * 调用方传入的 id 列表也要切批：同样是 D1 单条语句 100 个绑定参数的上限。
 */
async function occupiedIds(
    db: { prepare: (sql: string) => D1PreparedStatement },
    table: "sites" | "groups",
    ids: number[]
): Promise<Set<number>> {
    const out = new Set<number>();
    const wanted = [...new Set(ids.filter(id => Number.isInteger(id)))];
    if (wanted.length === 0) return out;
    for (const chunk of chunkByParamBudget(wanted, 0)) {
        const list = chunk.map(() => "?").join(", ");
        const result = await db
            .prepare(`SELECT id FROM ${table} WHERE id IN (${list})`)
            .bind(...chunk)
            .all<{ id: number }>();
        for (const row of result.results || []) {
            const id = Number(row?.id);
            if (Number.isFinite(id)) out.add(id);
        }
    }
    return out;
}

export interface RecycleApi {
    pushToRecycle(kind: string, data: string): Promise<number | undefined>;
    /**
     * 列出当前账号软删除的条目。
     *
     * scope（2026-10-17 回收站分家）：导航站的回收站与记事本的回收站
     * 共用一张 recycle_bin 表（kind 区分），但两边互不可见、互不误伤 ——
     * 传 "nav" 只看站点/分组，传 "note" 只看笔记，不传看全部（兼容旧调用）。
     */
    listRecycleBin(scope?: "nav" | "note"): Promise<
        Array<{ id: number; kind: "site" | "group" | "note"; name: string; deletedAt: number }>
    >;
    restoreRecycleItem(id: number): Promise<boolean>;
    restoreRecycleItems(ids: number[]): Promise<RecycleBatchRestoreResult>;
    /** 待彻底删除的笔记先写墓碑（2026-10-11，跨设备变更轮询用） */
    writeNoteTombstonesFromRecycle(rows: ReadonlyArray<{ data: string }>): Promise<void>;
    purgeRecycleItems(ids: number[]): Promise<{ purged: number[] }>;
    purgeRecycleItem(id: number): Promise<boolean>;
    /**
     * 清空回收站。scope 同 listRecycleBin：导航站清空只清站点/分组，
     * 记事本清空只清笔记（先写墓碑再删）—— 之前无 scope 的实现会把
     * 另一边的待恢复条目一起抹掉（用户 2026-10-17 要求两边分家）。
     */
    emptyRecycleBin(scope?: "nav" | "note"): Promise<boolean>;
    tableColumns(table: string): Promise<Set<string> | null>;
    reinsertRow(
        table: "sites" | "groups",
        row: Record<string, unknown>,
        fallbackColumns: string[]
    ): Promise<void>;
    buildReinsert(
        table: "sites" | "groups",
        row: Record<string, unknown>,
        fallbackColumns: string[],
        /** 已被活行占用的 id；传入时，命中冲突的还原会改用新 id（D-21） */
        occupied?: Set<number>
    ): Promise<D1PreparedStatement | null>;
    reinsertSite(site: Record<string, unknown>): Promise<void>;
    reinsertSitesBatch(rows: Record<string, unknown>[]): Promise<void>;
    recycleRowToSite(row: Record<string, unknown>): Site;
    reinsertGroup(group: Record<string, unknown>, sites: Record<string, unknown>[]): Promise<void>;
    /** 记事本：还原一条笔记（实现放在 methods/notes.ts，与 reinsertSite 同做法） */
    reinsertNote(note: Record<string, unknown>, tagIds?: number[]): Promise<void>;
    getRetentionDays(): Promise<number>;
    /** 审计日志保留期（默认 90 天，与回收站的 7 天分开） */
    getAuditRetentionDays(): Promise<number>;
    purgeExpiredRecycle(
        days: number, nowSec?: number): Promise<number>;
    cleanupExpiredRows(): Promise<{
        audit: number;
        recycle: number;
        blacklist: number;
        invites: number;
        recoveryJti: number;
        sessions: number;
        /** 过期的幂等键（D-16）：这张表以前只增不减，因为清理函数一直没人调 */
        idempotency: number;
    }>;
    deleteExpiredRecoveryMarks(nowSec: number): Promise<number>;
    deleteRowsByIds(
        table: "groups" | "sites",
        ids: readonly number[]
    ): Promise<void>;
}

export const recycleImpl: RecycleApi = {

    /** 把一条记录塞进回收站，返回新插入的行 id（失败返回 undefined） */
    pushToRecycle: async function (this: NavigationAPI, kind: string, data: string): Promise<number | undefined> {
        const result = await this.db
            .prepare(
                `INSERT INTO recycle_bin (kind, owner_user_id, data, deleted_at) VALUES (?, ?, ?, ?)`
            )
            .bind(kind, this.currentUserId, data, Math.floor(Date.now() / 1000))
            .run();
        const meta = result.meta as { last_row_id?: number } | undefined;
        return typeof meta?.last_row_id === "number" ? meta.last_row_id : undefined;
    },

    // ============ 回收站（软删除的兜底恢复） ============
    /** 当前账号在回收站里的条目（owner 看到自己删的；普通账号只看自己的） */
    listRecycleBin: async function (this: NavigationAPI, scope?: "nav" | "note"): Promise<
        Array<{ id: number; kind: "site" | "group" | "note"; name: string; deletedAt: number }>
    > {
        await this.migrate();
        // 过期的先清掉再列：定时任务每周才跑一次，光靠它的话「到期自动删除」并不真的成立
        await this.purgeExpiredRecycle(await this.getRetentionDays());
        // 回收站分家：导航站只看站点/分组，记事本只看笔记（共用一张表，kind 区分）
        const kindFilter =
            scope === "nav"
                ? " AND kind IN ('site', 'group')"
                : scope === "note"
                  ? " AND kind = 'note'"
                  : "";
        try {
            // LIMIT 200：回收站是「最近的删除」语义，没有翻页需求 —— 不加 LIMIT 的话
            // 长期不清理 + 大量删除会让每次打开都全表扫并逐行 JSON.parse。
            const result = await this.db
                .prepare(
                    `SELECT id, kind, data, deleted_at FROM recycle_bin WHERE owner_user_id ${this.currentUserId === null ? "IS NULL" : "= ?"}${kindFilter} ORDER BY id DESC LIMIT 200`
                )
                .bind(...(this.currentUserId === null ? [] : [this.currentUserId]))
                .all<{ id: number; kind: string; data: string; deleted_at: number }>();
            return (result.results || []).map(r => {
                let name: string;
                try {
                    // 笔记存进来的是 `{ note: {...} }`（见 notes.ts 的 deleteNote）
                    const parsed = JSON.parse(r.data) as {
                        group?: { name?: string };
                        sites?: unknown[];
                        name?: string;
                        note?: { title?: string };
                    };
                    if (r.kind === "note") {
                        // ⚠️ 之前这里把 note 降级成了 "site"、名字回退成「站点」——
                        // 于是回收站里的笔记看起来像一张卡片，用户根本认不出删的是哪条。
                        const title = parsed.note?.title;
                        name =
                            typeof title === "string" && title.trim() ? title : "无标题笔记";
                    } else {
                        name =
                            typeof parsed.name === "string"
                                ? parsed.name
                                : typeof parsed.group?.name === "string"
                                  ? parsed.group.name
                                  : r.kind === "group"
                                    ? "分组"
                                    : "站点";
                        if (r.kind === "group" && Array.isArray(parsed.sites)) {
                            name += `（含 ${parsed.sites.length} 张卡片）`;
                        }
                    }
                } catch {
                    name =
                        r.kind === "group"
                            ? "分组"
                            : r.kind === "note"
                              ? "无标题笔记"
                              : "站点";
                }
                const kind: "site" | "group" | "note" =
                    r.kind === "group" ? "group" : r.kind === "note" ? "note" : "site";
                return { id: r.id, kind, name, deletedAt: r.deleted_at };
            });
        } catch (error) {
            logger.error("读取回收站失败:", { err: error, component: "recycle" })
            return [];
        }
    },

    /** 从回收站还原一条（按原始 id 重新插入，含其站点）。返回是否成功。 */
    /**
     * 还原一条笔记：按回收站里存的那份原样插回去（换新 id）。
     *
     * 为什么单独一个方法而不是让 restoreRecycleItem 认 kind='note'：
     * 站点 / 分组还原要带着各自的关联数据（分组的 sites），笔记是单行，形状不同。
     *
     * ⚠️ `folder_id` / `archived` **必须一起还原**。
     * 删笔记时进回收站的是 `SELECT *` 的完整行（这两个字段在里面），
     * 少写一列就等于「还原时被静默清零」：归档笔记回到「全部」视图、
     * 归了文件夹的笔记掉回「未归类」——用户看着像还原成功，其实在丢状态。
     * 标签关联同理，而且它换新 id 之后旧关联一律接不回来，
     * 所以必须由 deleteNote 一起存进回收站（`{ note, tagIds }`），这里再写回去。
     */
    reinsertNote: async function (
        this: NavigationAPI,
        note: Record<string, unknown>,
        tagIds: number[] = []
    ): Promise<void> {
        const uuid = (note.uuid as string) || newUuid();
        // 删除时存进回收站的是 SELECT * 整行，site_id 也在里面。但「导入重绑成功后，
        // 用户又从回收站还原旧笔记」会撞车：站点侧的反查子查询（SITE_SELECT_WITH_NOTE）
        // 只按 site_id 取一篇，两条笔记同时指向同一站点就是静默的双绑，谁显示出来全看顺序。
        // 取舍：站点现在已经有别的笔记占着，就保住那条现有绑定（往往正是用户刚确认过的
        // 导入结果），只把**本次还原**这条的 site_id 置空；站点没被占用时原样还原。
        // 站点本身已被删、没有任何笔记占用时也不会动它 —— 悬空 site_id 是刻意保留的
        //（见 siteNoteBindingRealSql.test.ts「站点被删后笔记留下」），这里不越权清理。
        let restoredSiteId = (note.site_id as number | null) ?? null;
        if (typeof restoredSiteId === "number" && Number.isInteger(restoredSiteId) && restoredSiteId > 0) {
            const taken = await this.db
                .prepare(
                    `SELECT id FROM notes WHERE site_id = ?${this.scopeSql(true)} LIMIT 1`
                )
                .bind(...this.scopeParams([restoredSiteId]))
                .first<{ id: number }>();
            if (taken) restoredSiteId = null;
        }
        const inserted = await this.db
            .prepare(
                // ⚠️ 收藏（starred）也要带回来：删到回收站时存的是整行（SELECT *），
                // 但还原是**按白名单**逐列写的，漏一列就是「还原后收藏没了」。
                `INSERT INTO notes (user_id, uuid, title, content, pinned, starred, order_num, site_id, folder_id, archived)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 RETURNING id`
            )
            .bind(
                this.currentUserId,
                uuid,
                (note.title as string) ?? "",
                (note.content as string) ?? "",
                note.pinned ? 1 : 0,
                note.starred ? 1 : 0,
                (note.order_num as number) ?? 0,
                restoredSiteId,
                (note.folder_id as number | null) ?? null,
                note.archived ? 1 : 0
            )
            .first<{ id: number }>();
        const newId = inserted?.id;
        // 还原出来的笔记要重新进全文索引（删除时已经 drop 过），
        // 否则「删了再还原」的笔记从此搜不到 —— 界面上有、搜索里没有。
        if (newId) {
            // 同上：await，别让索引写入在响应后被掐掉
            await this.syncNoteFts(
                newId,
                (note.title as string) ?? "",
                (note.content as string) ?? ""
            );
        }
        // 标签关联写回新 id。⚠️ 别把 tagIds 直接信到底：删笔记到还原之间，
        // 用户可能已经把那个标签删了 —— 那几条关联照写回去就是新的悬空行。
        const wanted = (Array.isArray(tagIds) ? tagIds : []).filter(
            n => Number.isInteger(n) && n > 0
        );
        if (!newId || wanted.length === 0) return;
        // ⚠️ D1 每条语句最多 100 个绑定参数：IN 列表 + scopeSql 追加的 user_id 一起算，
        // 超了整条失败。切批取并集（与 notesTag.ts / data.ts 同一套约定）。
        const ok: number[] = [];
        for (const chunk of chunkByParamBudget(wanted, 1)) {
            const alive = await this.db
                .prepare(
                    `SELECT id FROM note_tag WHERE id IN (${chunk.map(() => "?").join(",")})${this.scopeSql(
                        true
                    )}`
                )
                .bind(...this.scopeParams(chunk))
                .all<{ id: number }>();
            for (const row of alive.results || []) ok.push(row.id);
        }
        if (ok.length === 0) return;
        // 每行 2 个参数（note_id + tag_id）：预算按「每项占 2」折算，直接拿 100 当
        // 每项 1 个用会超限（本机 SQLite 上限 32766，测不出来）。
        for (const chunk of chunkByParamBudget(ok, 0, Math.floor(D1_MAX_BOUND_PARAMS / 2))) {
            await this.db
                .prepare(
                    `INSERT OR REPLACE INTO note_note_tag (note_id, tag_id) VALUES ${chunk
                        .map(() => "(?, ?)")
                        .join(",")}`
                )
                .bind(...chunk.flatMap(tagId => [newId, tagId]))
                .run();
        }
    },

    restoreRecycleItem: async function (this: NavigationAPI, id: number): Promise<boolean> {
        await this.migrate();
        return this.withSchemaRetry(async () => {
            const row = await this.db
                .prepare(`SELECT kind, data FROM recycle_bin WHERE id = ? AND owner_user_id ${this.currentUserId === null ? "IS NULL" : "= ?"}`)
                .bind(...(this.currentUserId === null ? [id] : [id, this.currentUserId]))
                .first<{ kind: string; data: string }>();
            if (!row) return false;
            let parsed: unknown;
            try {
                parsed = JSON.parse(row.data);
            } catch {
                return false;
            }
            if (row.kind === "site") {
                await this.reinsertSite(parsed as Record<string, unknown>);
            } else if (row.kind === "note") {
                // 记事本：存进去的是 { note: {...}, tagIds: [...] }（见 notes.ts 的 deleteNote）
                const n = parsed as { note?: Record<string, unknown>; tagIds?: number[] };
                await this.reinsertNote(
                    n.note || (parsed as Record<string, unknown>),
                    n.tagIds || []
                );
            } else {
                const g = parsed as { group?: Record<string, unknown>; sites?: Record<string, unknown>[] };
                await this.reinsertGroup(g.group || {}, g.sites || []);
            }
            await this.db.prepare(`DELETE FROM recycle_bin WHERE id = ?`).bind(id).run();
            return true;
        });
    },

    /**
     * 批量从回收站还原：一次请求替代「前端逐条 POST」。
     *
     * 关键不只是少几次往返 —— 它还把还原出来的站点**直接返回**给前端，
     * 前端照单插回界面即可，不用再来一次 bootstrap 全量重拉（撤销慢主要就慢在这步：
     * 全量重拉要把所有分组、站点、配置重新拉一遍再整体重建界面）。
     */
    restoreRecycleItems: async function (this: NavigationAPI, ids: number[]): Promise<RecycleBatchRestoreResult> {
        await this.migrate();
        const unique = [...new Set(ids.filter(id => Number.isInteger(id)))];
        if (unique.length === 0) return { restored: [], failed: [] };

        return this.withSchemaRetry(async () => {
            const inList = unique.map(() => "?").join(", ");
            const ownerIsNull = this.currentUserId === null;
            const rows = await this.db
                .prepare(
                    `SELECT id, kind, data FROM recycle_bin WHERE id IN (${inList}) AND owner_user_id ${ownerIsNull ? "IS NULL" : "= ?"}`
                )
                .bind(...(ownerIsNull ? unique : [...unique, this.currentUserId]))
                .all<{ id: number; kind: string; data: string }>();

            const siteRows: Record<string, unknown>[] = [];
            const restored: Site[] = [];
            const doneIds: number[] = [];
            const hit = new Set<number>();

            for (const row of rows.results || []) {
                const rid = Number(row.id);
                if (!Number.isFinite(rid)) continue;
                hit.add(rid);
                // 分组条目不走这条批量路（要连分组带卡片一起还原），留给单条接口
                if (row.kind !== "site") continue;
                let parsed: unknown;
                try {
                    parsed = JSON.parse(row.data);
                } catch {
                    continue;
                }
                if (!parsed || typeof parsed !== "object") continue;
                const record = parsed as Record<string, unknown>;
                siteRows.push(record);
                doneIds.push(rid);
                restored.push(this.recycleRowToSite(record));
            }

            await this.reinsertSitesBatch(siteRows);
            if (doneIds.length > 0) {
                const delList = doneIds.map(() => "?").join(", ");
                await this.db
                    .prepare(`DELETE FROM recycle_bin WHERE id IN (${delList})`)
                    .bind(...doneIds)
                    .run();
            }

            const failed: number[] = [];
            for (const id of unique) {
                if (!hit.has(id)) failed.push(id);
            }

            // 回收站里存的是原始行，密码还是密文，解密后再给前端（否则界面上是一串 enc$）
            return { restored: await this.decryptSitePasswords(restored), failed };
        });
    },

    /**
     * 把回收站里待彻底删除的笔记先写成墓碑（2026-10-11，跨设备变更轮询用）。
     * 彻底删除对 notes 表是物理删行，没有墓碑其它设备永远看不见。
     * 解析不出 uuid 的行跳过（老数据可能没有 uuid）。
     */
    writeNoteTombstonesFromRecycle: async function (
        this: NavigationAPI,
        rows: ReadonlyArray<{ data: string }>
    ): Promise<void> {
        for (const row of rows) {
            try {
                const parsed = JSON.parse(row.data) as { note?: { uuid?: unknown } };
                const uuid = parsed?.note?.uuid;
                if (typeof uuid !== "string" || !uuid) continue;
                await this.db
                    .prepare("INSERT INTO note_tombstone (user_id, note_uuid) VALUES (?, ?)")
                    .bind(this.currentUserId, uuid)
                    .run();
            } catch (error) {
                // 墓碑写不进去只影响其它设备对这次删除的感知，不阻断删除本身
                logger.error("写入笔记墓碑失败:", { err: error, component: "recycle" })
            }
        }
    },

    /**
     * 批量永久删除回收站记录（撤销后又删一次时用），一次 `DELETE ... IN` 搞定。
     * 返回真正删掉的 id；DELETE 是单条语句，成败一致，所以不逐个区分。
     */
    purgeRecycleItems: async function (this: NavigationAPI, ids: number[]): Promise<{ purged: number[] }> {
        await this.migrate();
        const unique = [...new Set(ids.filter(id => Number.isInteger(id)))];
        if (unique.length === 0) return { purged: [] };
        const inList = unique.map(() => "?").join(", ");
        const ownerIsNull = this.currentUserId === null;
        // 先把笔记条目的 uuid 抓出来写墓碑，再删（顺序反了就取不到了）
        const noteRows = await this.db
            .prepare(
                `SELECT data FROM recycle_bin WHERE id IN (${inList}) AND kind = 'note' AND owner_user_id ${ownerIsNull ? "IS NULL" : "= ?"}`
            )
            .bind(...(ownerIsNull ? unique : [...unique, this.currentUserId]))
            .all<{ data: string }>();
        await this.writeNoteTombstonesFromRecycle(noteRows.results || []);
        const result = await this.db
            .prepare(
                `DELETE FROM recycle_bin WHERE id IN (${inList}) AND owner_user_id ${ownerIsNull ? "IS NULL" : "= ?"}`
            )
            .bind(...(ownerIsNull ? unique : [...unique, this.currentUserId]))
            .run();
        return { purged: result.success ? unique : [] };
    },

    /** 永久删除一条回收站记录（数据不可恢复） */
    purgeRecycleItem: async function (this: NavigationAPI, id: number): Promise<boolean> {
        await this.migrate();
        const row = await this.db
            .prepare(
                `SELECT data FROM recycle_bin WHERE id = ? AND kind = 'note' AND owner_user_id ${this.currentUserId === null ? "IS NULL" : "= ?"}`
            )
            .bind(...(this.currentUserId === null ? [id] : [id, this.currentUserId]))
            .first<{ data: string }>();
        if (row) await this.writeNoteTombstonesFromRecycle([row]);
        const result = await this.db
            .prepare(
                `DELETE FROM recycle_bin WHERE id = ? AND owner_user_id ${this.currentUserId === null ? "IS NULL" : "= ?"}`
            )
            .bind(...(this.currentUserId === null ? [id] : [id, this.currentUserId]))
            .run();
        return result.success;
    },

    /** 清空当前账号的回收站（scope 决定清哪一类：导航站清站点/分组，记事本只清笔记） */
    emptyRecycleBin: async function (this: NavigationAPI, scope?: "nav" | "note"): Promise<boolean> {
        await this.migrate();
        const kindFilter =
            scope === "nav"
                ? " AND kind IN ('site', 'group')"
                : scope === "note"
                  ? " AND kind = 'note'"
                  : "";
        // 记事本范围（或兼容模式的全部）要先给笔记写墓碑：跨设备变更轮询靠它感知
        if (!scope || scope === "note") {
            const noteRows = await this.db
                .prepare(
                    `SELECT data FROM recycle_bin WHERE kind = 'note' AND owner_user_id ${this.currentUserId === null ? "IS NULL" : "= ?"}`
                )
                .bind(...(this.currentUserId === null ? [] : [this.currentUserId]))
                .all<{ data: string }>();
            await this.writeNoteTombstonesFromRecycle(noteRows.results || []);
        }
        const result = await this.db
            .prepare(
                `DELETE FROM recycle_bin WHERE owner_user_id ${this.currentUserId === null ? "IS NULL" : "= ?"}${kindFilter}`
            )
            .bind(...(this.currentUserId === null ? [] : [this.currentUserId]))
            .run();
        return result.success;
    },

    /** 表的真实列集合；读不到（表不存在 / pragma 不支持）返回 null */
    tableColumns: async function (this: NavigationAPI, table: string): Promise<Set<string> | null> {
        try {
            const result = await this.db
                .prepare("SELECT name FROM pragma_table_info(?)")
                .bind(table)
                .all<{ name: string }>();
            const names = (result.results || []).map(row => row.name);
            return names.length > 0 ? new Set(names) : null;
        } catch {
            return null;
        }
    },

    /**
     * 把一条原始行按原 id 插回（密码仍是原密文，不解密）。
     *
     * 用原始行自带的列，而不是写死的字段清单：站点/分组是按 user_id 做账号隔离的，
     * 清单漏掉 user_id 会让还原出来的行 user_id 为 NULL，立刻被 scopeSql 的
     * "user_id = ?" 过滤掉 —— 用户看到的就是「点了还原，什么也没发生」。
     */
    reinsertRow: async function (
        this: NavigationAPI,
        table: "sites" | "groups",
        row: Record<string, unknown>,
        fallbackColumns: string[]
    ): Promise<void> {
        // 单条还原也要问一句 id 空不空：见 occupiedIds 的注释（D-21）
        const occupied = await occupiedIds(this.db, table, [Number(row?.id)]);
        const statement = await this.buildReinsert(table, row, fallbackColumns, occupied);
        if (statement) await statement.run();
    },

    /**
     * 组装「把原始行插回表」的语句（只组装不执行，方便批量提交）。
     * 组装不出任何列时返回 null（表里没这些列，插了也没意义）。
     */
    buildReinsert: async function (
        this: NavigationAPI,
        table: "sites" | "groups",
        row: Record<string, unknown>,
        fallbackColumns: string[],
        occupied?: Set<number>
    ): Promise<D1PreparedStatement | null> {
        const known = await this.tableColumns(table);
        let data = row;

        // 归属兜底：多账号上线之前删的条目里没有 user_id，还原时归给当前账号
        // （否则插回去是 NULL，照样看不见）。鉴权关闭时 currentUserId 为 null，保持原样。
        if (!known || known.has("user_id")) {
            if (data.user_id === undefined || data.user_id === null) {
                data = { ...data, user_id: this.currentUserId };
            }
        }

        let cols = Object.keys(data).filter(c => /^[A-Za-z_][A-Za-z0-9_]*$/.test(c));
        cols = known ? cols.filter(c => known.has(c)) : cols.filter(c => fallbackColumns.includes(c));

        // D-21：这个 id 已经被一张活着的卡片占了 → 不指定 id，让 SQLite 另分配一个。
        // 否则 INSERT OR REPLACE 会把那张活卡片整行替换掉（「删两次只能恢复一次」）。
        const wantedId = Number(data.id);
        if (occupied instanceof Set && Number.isInteger(wantedId) && occupied.has(wantedId)) {
            cols = cols.filter(c => c !== "id");
        }
        if (cols.length === 0) return null;

        const placeholders = cols.map(() => "?").join(", ");
        const vals = cols.map(c => (data[c] === undefined ? null : data[c]));
        return this.db
            .prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`)
            .bind(...vals);
    },
    reinsertSite: async function (this: NavigationAPI, site: Record<string, unknown>): Promise<void> {
        await this.reinsertRow("sites", site, SITE_RESTORE_COLUMNS);
    },

    /**
     * 批量插回站点：组装成一批 prepared statement 后一次 batch 提交，
     * 还原 20 张卡只花一次 D1 往返（逐条 run 就是 20 次）。
     */
    reinsertSitesBatch: async function (this: NavigationAPI, rows: Record<string, unknown>[]): Promise<void> {
        if (rows.length === 0) return;
        // 一次问清这批 id 里哪些已经被占了（切批的 SELECT，不是逐条问）
        const occupied = await occupiedIds(
            this.db,
            "sites",
            rows.map(row => Number(row?.id))
        );
        const built = await Promise.all(
            rows.map(row => this.buildReinsert("sites", row, SITE_RESTORE_COLUMNS, occupied))
        );
        const statements = built.filter((s): s is D1PreparedStatement => s !== null);
        if (statements.length === 0) return;
        // 一个 batch 装不下就分批发：D1 没有跨 batch 的事务，但还原是幂等的
        // （重复还原只会让 skipped 变多，不会重复建卡），分批发失败重跑即可收敛。
        for (const chunk of chunkStatements(statements)) {
            await this.db.batch(chunk);
        }
    },

    /** 把回收站里的原始行（DB 列名）转成前端的 Site 形状，交给界面直接渲染 */
    recycleRowToSite: function (this: NavigationAPI, row: Record<string, unknown>): Site {
        const asNumber = (value: unknown, fallback = 0): number => {
            if (typeof value === "number" && Number.isFinite(value)) return value;
            if (typeof value === "string" && value.trim() !== "") {
                const parsed = Number(value);
                if (Number.isFinite(parsed)) return parsed;
            }
            return fallback;
        };
        const asText = (value: unknown): string =>
            typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
        const asOptional = (value: unknown): string | undefined =>
            value === null || value === undefined || value === "" ? undefined : asText(value);

        return {
            id: asNumber(row.id, 0) || undefined,
            group_id: asNumber(row.group_id),
            name: asText(row.name),
            url: asText(row.url),
            icon: asText(row.icon),
            description: asText(row.description),
            notes: asText(row.notes),
            username: asOptional(row.username),
            password: asOptional(row.password),
            order_num: asNumber(row.order_num),
            created_at: asOptional(row.created_at),
            updated_at: asOptional(row.updated_at),
        };
    },

    /** 把分组原始行按原 id 插回，再插回其站点（站点 group_id 指向原分组 id） */
    reinsertGroup: async function (this: NavigationAPI, group: Record<string, unknown>, sites: Record<string, unknown>[]): Promise<void> {
        await this.reinsertRow("groups", group, GROUP_RESTORE_COLUMNS);
        for (const site of sites) {
            await this.reinsertSite(site);
        }
    },

    /** 保留期（天）：配置里没有就用默认 7 天，越界的一律夹回上下界 */
    getRetentionDays: async function (this: NavigationAPI ): Promise<number> {
        const raw = parseInt((await this.getConfig(RETENTION_DAYS_KEY)) || "", 10);
        if (!Number.isFinite(raw)) return RETENTION_DAYS;
        return Math.min(Math.max(raw, RETENTION_DAYS_MIN), RETENTION_DAYS_MAX);
    },

    /** 审计日志保留期：默认 90 天；配置项是 audit.retentionDays（不跟回收站共用） */
    getAuditRetentionDays: async function (this: NavigationAPI): Promise<number> {
        const raw = parseInt((await this.getConfig(AUDIT_RETENTION_DAYS_KEY)) || "", 10);
        if (!Number.isFinite(raw)) return AUDIT_RETENTION_DAYS;
        return Math.min(Math.max(raw, AUDIT_RETENTION_DAYS_MIN), AUDIT_RETENTION_DAYS_MAX);
    },

    /** 清掉超过保留期的回收站条目，返回清掉的行数（deleted_at 是 epoch 秒） */
    purgeExpiredRecycle: async function (
        this: NavigationAPI,
        days: number,
        nowSec = Math.floor(Date.now() / 1000)
    ): Promise<number> {
        try {
            // 到期自动清空的笔记同样写墓碑：用户没手动删，但其它设备仍需知道「没了」
            const expiredNotes = await this.db
                .prepare(
                    "SELECT data FROM recycle_bin WHERE kind = 'note' AND deleted_at < ?"
                )
                .bind(nowSec - days * 24 * 3600)
                .all<{ data: string }>();
            await this.writeNoteTombstonesFromRecycle(expiredNotes.results || []);
            const r = await this.db
                .prepare("DELETE FROM recycle_bin WHERE deleted_at < ?")
                .bind(nowSec - days * 24 * 3600)
                .run();
            return Number((r.meta as { changes?: number } | undefined)?.changes ?? 0);
        } catch (error) {
            logger.error("清理回收站失败:", { err: error, component: "recycle" })
            return 0;
        }
    },

    /**
     * 过期数据清理（每周定时任务调用）。
     *
     * 有五类东西只增不减，放久了会把 D1 撑成随时间线性增长的负担：
     *   - audit_log：登录、改密、删站点…每条一行；
     *   - recycle_bin：删错的站点 / 分组，过了后悔期就没用了；
     *   - token_blacklist：登出过期的令牌（过期后校验已不会再查它）；
     *   - auth.recoveryJti.*：恢复令牌用过后留的防重放标记（configs 里一行一个 key）；
     *   - invites：过期 / 已用掉的邀请码；
     *   - user_sessions：登录设备记录，令牌过期后这行就只剩占地方。
     * 审计日志与回收站统一按保留期（默认 7 天，站点所有者可改）保留，
     * 邀请码也留同样久便于排查。
     */
    cleanupExpiredRows: async function (this: NavigationAPI ): Promise<{
        audit: number;
        recycle: number;
        blacklist: number;
        invites: number;
        recoveryJti: number;
        sessions: number;
        idempotency: number;
    }> {
        const counts = { audit: 0, recycle: 0, blacklist: 0, invites: 0, recoveryJti: 0, sessions: 0, idempotency: 0 };
        const nowSec = Math.floor(Date.now() / 1000);
        const days = await this.getRetentionDays();
        const auditDays = await this.getAuditRetentionDays();

        counts.audit = await this.purgeExpiredAudit(auditDays);
        // D-16：幂等键表（idempotency_keys）也有 expires_at，且 purgeExpiredIdempotency
        // 早就实现好了、也早就进了契约测试 —— 只是**生产环境一直没人调**，
        // 于是重启后残留的键会一直躺在表里（键里带着请求摘要，只增不减最占地方）。
        // 这里只做接线：不新增清理函数，也不改它的判据（expires_at <= now）。
        // 注意入参是 Date.now() 的毫秒时间戳，**不是**保留期天数 —— 与 audit/recycle 不同。
        counts.idempotency = await this.purgeExpiredIdempotency();
        counts.recycle = await this.purgeExpiredRecycle(days, nowSec);

        // 笔记删除墓碑（2026-10-11）同样按保留期清：它的唯一使命是让其它设备的
        // 轮询看见一次删除，超过保留期的墓碑已经没有读者，留着只会线性膨胀。
        try {
            await this.db
                .prepare(
                    "DELETE FROM note_tombstone WHERE deleted_at < datetime(?, 'unixepoch')"
                )
                .bind(nowSec - days * 24 * 3600)
                .run();
        } catch (error) {
            logger.error("清理笔记墓碑失败:", { err: error, component: "recycle" })
        }

        // 站点删除墓碑（2026-10-13，卡片侧增量同步用）：同上，按保留期清
        try {
            await this.db
                .prepare(
                    "DELETE FROM site_tombstone WHERE deleted_at < datetime(?, 'unixepoch')"
                )
                .bind(nowSec - days * 24 * 3600)
                .run();
        } catch (error) {
            logger.error("清理站点墓碑失败:", { err: error, component: "recycle" })
        }

        try {
            const r = await this.db
                .prepare("DELETE FROM token_blacklist WHERE exp < ?")
                .bind(nowSec)
                .run();
            counts.blacklist = Number((r.meta as { changes?: number } | undefined)?.changes ?? 0);
        } catch (error) {
            logger.error("清理令牌黑名单失败:", { err: error, component: "recycle" })
        }

        // 登录会话：令牌过期后这行就没用了（验签必挂），留着只会让设备列表越堆越长
        try {
            const r = await this.db
                .prepare("DELETE FROM user_sessions WHERE expires_at < ?")
                .bind(nowSec)
                .run();
            counts.sessions = Number((r.meta as { changes?: number } | undefined)?.changes ?? 0);
        } catch (error) {
            logger.error("清理登录会话失败:", { err: error, component: "recycle" })
        }

        try {
            const r = await this.db
                .prepare(
                    "DELETE FROM invites WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)"
                )
                .bind(nowSec - days * 24 * 3600, nowSec - days * 24 * 3600)
                .run();
            counts.invites = Number((r.meta as { changes?: number } | undefined)?.changes ?? 0);
        } catch (error) {
            logger.error("清理邀请码失败:", { err: error, component: "recycle" })
        }

        // 恢复令牌的 jti 标记是 configs 里一行一个 key，只能按前缀挑出来逐个删
        counts.recoveryJti = await this.deleteExpiredRecoveryMarks(nowSec);

        return counts;
    },
    deleteExpiredRecoveryMarks: async function (this: NavigationAPI, nowSec: number): Promise<number> {
        try {
            const rows = await this.db
                .prepare("SELECT key, value FROM configs WHERE key LIKE 'auth.recoveryJti.%'")
                .all<{ key: string; value: string }>();
            let removed = 0;
            for (const row of rows.results || []) {
                // value 存的就是令牌自带的 exp（秒）：过期后即使重放也通不过验证，标记可以丢掉
                const exp = Number(row.value);
                if (!Number.isFinite(exp) || exp < nowSec) {
                    await this.deleteConfig(row.key);
                    removed++;
                }
            }
            return removed;
        } catch (error) {
            logger.error("清理恢复令牌标记失败:", { err: error, component: "recycle" })
            return 0;
        }
    },

    /** 按 id 批量删行。D1 单条语句的绑定参数有上限，分片删，避免大站一次删不完 */
    deleteRowsByIds: async function (
        this: NavigationAPI,
        table: "groups" | "sites",
        ids: readonly number[]
    ): Promise<void> {
        if (ids.length === 0) return;
        const CHUNK = 100;
        for (let offset = 0; offset < ids.length; offset += CHUNK) {
            const chunk = ids.slice(offset, offset + CHUNK);
            const placeholders = chunk.map(() => "?").join(",");
            await this.db
                .prepare(`DELETE FROM ${table} WHERE id IN (${placeholders})`)
                .bind(...chunk)
                .run();
        }
    },
};
