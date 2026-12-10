// src/API/methods/data.ts
// NavigationAPI 的「data」域方法体。
//
// 这些是类的成员，只是搬到了独立文件：方法体与拆分前**逐字一致**，
// 用 `this: NavigationAPI` 让 TS 认得 this，再由 http.ts 用 Object.assign 混回原型。
// 别在这个文件里 new NavigationAPI，也别在模块顶层读它的状态。

import type { NavigationAPI } from "../http";
import { isAuthConfigKey, isEncryptedConfigKey, isPrivateUserConfigKey } from "../configGuards";
import { encryptSecret } from "../crypto";
import { canClearStoredSecret, readSecretForDisplay } from "./secretRead";
import { BootstrapData, Config, Group, Site, SiteBatchDeleteResult, SiteOrderUpdateResult } from "../types";
import type { D1PreparedStatement } from "../schema";
import { chunkByParamBudget } from "../d1Limits";
import { tombstoneStamp } from "./internals";
import { logger } from "../../../shared/logger";

/** 随删除事务一起落库的审计条目（不传就不写审计） */
export interface AuditEntry {
    action: string;
    actor: string;
    ip: string;
    detail?: string;
}

/** 审计与删除语句进同一个 batch：少一次串行往返，且「删了」与「记了」同生同死 */
export function auditStatement(api: NavigationAPI, audit?: AuditEntry): D1PreparedStatement | null {
    if (!audit) return null;
    return api.db
        .prepare("INSERT INTO audit_log (action, actor, ip, detail) VALUES (?, ?, ?, ?)")
        .bind(audit.action, audit.actor || "", audit.ip || "", audit.detail || "");
}

/** 从 batch 结果里取回收站行 id（拿不到就 undefined，调用方当「没进站」处理） */
function recycleIdOf(result: { meta?: unknown } | undefined): number | undefined {
    const meta = result?.meta as { last_row_id?: number } | undefined;
    return typeof meta?.last_row_id === "number" ? meta.last_row_id : undefined;
}

/**
 * 站点列表 / 单条的 SELECT：顺带带出「绑定的那篇笔记」（#477 站点↔笔记双向绑定）。
 *
 * 绑定关系存在 `notes.site_id` 上（一个站点最多一篇，约束由 updateNote 收口），
 * 所以要取「最近更新的那条」：
 *   - **不用 LEFT JOIN notes ON site_id**：万一库里有多条指向同一站点（历史导入、
 *     手工改库、约束上线之前的数据），按 site_id 去 JOIN 会让同一张卡片在列表里
 *     出现多行 —— 比没标题严重得多。这里的 JOIN 不在这个禁区里，见下面第二条；
 *   - 子查询必须带 `ORDER BY ... LIMIT 1` 才有确定结果，否则「显示哪条的标题」
 *     取决于扫描顺序，同一份数据两次请求能给出不同答案；
 *   - `n2.user_id IS s.user_id`：单账号部署两边都是 NULL，写 `= ` 会永远不成立
 *     （和 note_revision 那条 `IS ?` 是同一个坑）。
 *
 * **一次探测拿到两个字段（2026-10-26，性能）**：原来是 note_id / note_title
 * 两个**一模一样**的相关子查询各跑一遍，200 张卡就是 400 次索引探测 + 400 次排序。
 * 现在只用一个标量子查询取出那条笔记的 **id**，再用它把那一行 JOIN 回来，
 * 一次拿到 id 与 title —— 探测次数减半，排序全省。
 *
 * ⚠️ 为什么这个 JOIN 不会 fan-out：ON 条件是 `n.nid = <标量子查询>`，而它对应的
 * `notes.id` 是 INTEGER PRIMARY KEY（唯一），所以每个站点**最多匹配一行** ——
 * 即使库里真有多条指向同一站点的脏数据，也只会取到「最近更新的那条」，
 * 卡片不会重复出现。这正是上面那条「不用 LEFT JOIN」警告要防的事，换个 ON 条件就绕开了。
 *
 * ⚠️ 为什么 JOIN 的是 `(SELECT id AS nid, title AS ntitle FROM notes)` 而不是 `notes`：
 * sites 与 notes **都有 `user_id` 列、也都有 `id` 列**。直接 JOIN notes 的话，
 * 后面由 `scopeSql()` 追加的 `WHERE user_id = ?` 与 `querySite` 的 `WHERE id = ?`
 * 会变成 ambiguous column name，整个站点列表直接 500（实测）。把 JOIN 源收成
 * 只投影两列、并且**改名**（nid / ntitle），这两列就不在外层作用域里了，
 * 未限定的 `user_id` / `id` 仍然唯一指向 sites。
 *
 * 走 idx_notes_site_recent(site_id, updated_at DESC, id DESC)：
 * EXPLAIN 实测是 `SEARCH n2 USING INDEX idx_notes_site_recent (site_id=?)`，
 * 探测直接按索引序取第一条，不用再排一次序。
 */
const SITE_SELECT_WITH_NOTE = `SELECT
        s.id, s.group_id, s.name, s.url, s.icon, s.description, s.notes, s.username, s.password,
        s.order_num, s.created_at, s.updated_at,
        n.nid AS note_id,
        n.ntitle AS note_title
    FROM sites s
    LEFT JOIN (SELECT id AS nid, title AS ntitle FROM notes) n ON n.nid = (
        SELECT n2.id FROM notes n2
        WHERE n2.site_id = s.id AND n2.user_id IS s.user_id
        ORDER BY n2.updated_at DESC, n2.id DESC LIMIT 1
    )`;

/**
 * 首屏 / 列表只回「有没有密码」，不回密码本体。
 *
 * 明文凭据只在用户点「复制密码」或打开站点设置时，走 `getSiteSecret` 按需取；
 * 这样一份 bootstrap 被 XSS / 恶意扩展 / 调试快照拿到时，不会顺带交出全部站点密码。
 * 真正的备份导出走 `queryExportBundle`，不受这里影响。
 */
function redactSitePassword(site: Site): Site {
    return { ...site, password: "", hasPassword: Boolean(site.password) };
}

function redactSitePasswords(sites: Site[]): Site[] {
    return sites.map(redactSitePassword);
}

export interface DataApi {
    getGroups(): Promise<Group[]>;
    queryGroups(): Promise<Group[]>;
    getBootstrap(): Promise<BootstrapData>;
    queryBootstrap(): Promise<BootstrapData>;
    getGroup(id: number): Promise<Group | null>;
    createGroup(group: Group): Promise<Group>;
    updateGroup(id: number, group: Partial<Group>): Promise<Group | null>;
    deleteGroup(id: number, audit?: AuditEntry): Promise<{ success: boolean; recycleId?: number }>;
    getSites(groupId?: number): Promise<Site[]>;
    decryptSitePassword(site: Site): Promise<Site>;
    decryptSitePasswords(sites: Site[]): Promise<Site[]>;
    querySites(groupId?: number): Promise<Site[]>;
    getSite(id: number): Promise<Site | null>;
    querySite(id: number): Promise<Site | null>;
    createSite(site: Site): Promise<Site>;
    insertSite(site: Site): Promise<Site>;
    updateSite(id: number, site: Partial<Site>): Promise<Site | null>;
    updateSiteRow(id: number, site: Partial<Site>): Promise<Site | null>;
    deleteSites(ids: number[], audit?: AuditEntry): Promise<SiteBatchDeleteResult>;
    deleteSite(id: number, audit?: AuditEntry): Promise<{ success: boolean; recycleId?: number }>;
    /** 卡片侧增量同步：自 since 以来被删除的站点 id（跨设备轮询用） */
    siteChanges(since?: string): Promise<{ deleted: number[]; since: string }>;
    updateGroupOrder(groupOrders: { id: number; order_num: number }[]): Promise<boolean>;
    updateSiteOrder(
        siteOrders: { id: number; order_num: number; group_id?: number }[]
    ): Promise<SiteOrderUpdateResult>;
}

// 把「先 migrate、再 withSchemaRetry 转发到 query 方法」这套重复模板收成一处。
// 六个 getX/createX/updateX 都是同一形状：`await this.migrate(); return this.withSchemaRetry(() => this.queryX(...args))`。
// 用带类型的转发器表达：去掉重复、又不丢掉 DataApi 接口对每个方法签名的约束
// （运行时按表循环生成方法会牺牲 tsc 检查，本项目以类型检查为第一道关，不取）。
// 每次调用传具体的 query 方法引用，于是 R / A 在调用点被推成该方法的真实签名，而非全接口联合。
function delegate<R, A extends unknown[]>(
    self: NavigationAPI,
    query: (this: NavigationAPI, ...a: A) => Promise<R>,
    ...args: A
): Promise<R> {
    return self.migrate().then(() => self.withSchemaRetry(() => query.apply(self, args)));
}

export const dataImpl: DataApi = {

    // 分组相关 API
    getGroups: function (this: NavigationAPI): Promise<Group[]> {
        return delegate(this, this.queryGroups);
    },
    queryGroups: async function (this: NavigationAPI ): Promise<Group[]> {
        // 多账号：只看自己的分组（系统级调用不带上用户上下文，照旧看全量）
        const result = await this.db
            .prepare(
                `SELECT id, name, order_num, created_at, updated_at FROM groups${this.scopeSql(
                    false
                )} ORDER BY order_num`
            )
            .bind(...this.scopeParams([]))
            .all<Group>();
        return result.results || [];
    },

    // 首屏 / 刷新：一次请求取回全部分组、站点与配置。
    // 用 db.batch 把 3 条查询合并为一次 D1 往返，替代原先「1 次分组 + 每个分组一次站点」的 N+1 请求。
    getBootstrap: function (this: NavigationAPI): Promise<BootstrapData> {
        return delegate(this, this.queryBootstrap);
    },
    queryBootstrap: async function (this: NavigationAPI ): Promise<BootstrapData> {
        const [groupsResult, sitesResult, configsResult] = await this.db.batch<unknown>([
            this.db
                .prepare(
                    `SELECT id, name, order_num, created_at, updated_at FROM groups${this.scopeSql(
                        false
                    )} ORDER BY order_num`
                )
                .bind(...this.scopeParams([])),
            this.db
                .prepare(`${SITE_SELECT_WITH_NOTE}${this.scopeSql(false)} ORDER BY order_num`)
                .bind(...this.scopeParams([])),
            this.db.prepare("SELECT key, value FROM configs"),
        ]);

        // db.batch 的元素类型是「可能为空」；三句查询本身一定各回一条结果，
        // 这里的空数组兜底只服务类型收窄，取不到时就是空数据而不是崩。
        const groups = (groupsResult?.results ?? []) as Group[];
        const sites = (sitesResult?.results ?? []) as Site[];
        const configRows = (configsResult?.results ?? []) as Config[];

        const configs: Record<string, string> = {};
        for (const row of configRows) {
            // 管理员凭据不下发到浏览器，避免出现「拿到配置就等于拿到密码」
            if (isAuthConfigKey(row.key)) continue;
            // 严格私有的那批（WebDAV）只认自己那份：全局里有同键（迁移残留）一律不采纳。
            // 外观键（site.*）保留全站那份当底稿，下面再用账号自己的覆盖 ——
            // 自己没改过标题/背景的话，看到的就是站点所有者定的样子。
            if (this.currentUserId !== null && isPrivateUserConfigKey(row.key)) continue;
            // webdav.password / webdav.backupPassword 落库是密文。
            // ⚠️ 2026-12-09（R-09 收尾）：加密键**不再解密下发**，只回空串占位。
            // 首屏一次拿到全部凭据（站点密码、WebDAV / AI / 备份口令）意味着任一
            // XSS 或调试快照就能一锅端；现在这里只保证「键存在」，真需要值的界面
            // （AI 设置、备份设置）走单条 GET /api/configs/{key} 按需取。
            configs[row.key] = isEncryptedConfigKey(row.key)
                ? ""
                : row.value;
        }

        // 覆盖上当前账号自己的那份（WebDAV 备份配置 + 自己的外观）；加密键同样只留占位
        if (this.currentUserId !== null) {
            const own = await this.queryUserConfigs(this.currentUserId);
            for (const [key, value] of Object.entries(own)) {
                configs[key] = isEncryptedConfigKey(key) ? "" : value;
            }
        }

        return {
            groups,
            // 站点密码同样是密文落库，首屏必须和 querySites / querySite 一样解密还原：
            // 不解密的话刷新后「复制密码」复制出去的是 enc$...，改站点再保存就变双重加密
            sites: redactSitePasswords(sites),
            configs,
        };
    },
    getGroup: async function (this: NavigationAPI, id: number): Promise<Group | null> {
        const result = await this.db
            .prepare(
                `SELECT id, name, order_num, created_at, updated_at FROM groups WHERE id = ?${this.scopeSql(
                    true
                )}`
            )
            .bind(...this.scopeParams([id]))
            .first<Group>();
        return result;
    },
    createGroup: async function (this: NavigationAPI, group: Group): Promise<Group> {
        const result = await this.db
            .prepare(
                "INSERT INTO groups (name, order_num, user_id) VALUES (?, ?, ?) RETURNING id, name, order_num, created_at, updated_at"
            )
            .bind(group.name, group.order_num, this.currentUserId)
            .all<Group>();
        const created = result.results?.[0];
        if (!created) {
            throw new Error("创建分组失败");
        }
        return created;
    },
    updateGroup: async function (this: NavigationAPI, id: number, group: Partial<Group>): Promise<Group | null> {
        // 使用参数化查询，避免SQL注入
        const updates: string[] = ["updated_at = CURRENT_TIMESTAMP"];
        const params: (string | number)[] = [];

        // 安全地添加字段
        if (group.name !== undefined) {
            updates.push("name = ?");
            params.push(group.name);
        }

        if (group.order_num !== undefined) {
            updates.push("order_num = ?");
            params.push(group.order_num);
        }

        // 构建安全的参数化查询（带上归属账号：改不了别人的分组）
        const query = `UPDATE groups SET ${updates.join(
            ", "
        )} WHERE id = ?${this.scopeSql(
            true
        )} RETURNING id, name, order_num, created_at, updated_at`;
        params.push(id);

        const result = await this.db
            .prepare(query)
            .bind(...this.scopeParams(params))
            .all<Group>();

        return result.results?.[0] ?? null;
    },

    /**
     * 卡片侧的增量变更（跨设备同步用）：自 since 以来被删除的站点 id。
     *
     * 与 notes/changes 同一个理由 —— 删除是物理删行，只看 updated_at 的轮询
     * 永远看不见「少了哪张」，必须靠墓碑。改/增的行本身带 updated_at，
     * 客户端比对整份 bootstrap 就能发现，所以这里只回删除。
     */
    siteChanges: async function (
        this: NavigationAPI,
        since?: string
    ): Promise<{ deleted: number[]; since: string }> {
        await this.migrate();
        const cursor = new Date().toISOString();
        const params: (string | number)[] = [];
        let where = "";
        if (since && Date.parse(since)) {
            // ⚠️ 直接比文本、不走 datetime()：datetime() 会把游标**截断到秒**，
            // 于是同一秒里发生的旧删除也会被当成「之后的变更」重复下发。
            // 存进墓碑的是 'YYYY-MM-DD HH:MM:SS.mmm'，游标归一化成同一个格式再比。
            where = " WHERE deleted_at > ?";
            params.push(since.replace("T", " ").replace("Z", ""));
        }
        try {
            const rows = await this.db
                .prepare(
                    `SELECT site_id FROM site_tombstone${where}${this.scopeSql(where.length > 0)}`
                )
                .bind(...this.scopeParams(params))
                .all<{ site_id: number }>();
            const deleted = (rows.results || [])
                .map(row => row?.site_id)
                .filter((id): id is number => typeof id === "number");
            return { deleted: [...new Set(deleted)], since: cursor };
        } catch (error) {
            // 表不存在（老库还没迁上来）不该让同步端点 500：退化成「没有删除」
            logger.error("读取站点删除墓碑失败:", { err: error, component: "data" })
            return { deleted: [], since: cursor };
        }
    },

    /**
     * 删除分组：先连同它的站点一起搬进回收站（软删除），再真正删除。
     * 返回 recycleId 供前端「撤销」时精确还原，避免本地重建产生重复副本。
     *
     * 往返优化：两个 SELECT 互不依赖并行发；回收站写入 + 删除真身 + 审计
     * 合进同一个 db.batch（= 一次往返 + 一个事务），以前是 3~4 次串行往返。
     */
    deleteGroup: async function (
        this: NavigationAPI,
        id: number,
        audit?: AuditEntry
    ): Promise<{ success: boolean; recycleId?: number }> {
        await this.migrate();
        return this.withSchemaRetry(async () => {
            const [group, sitesResult] = await Promise.all([
                this.db
                    .prepare(`SELECT * FROM groups WHERE id = ?${this.scopeSql(true)}`)
                    .bind(...this.scopeParams([id]))
                    .first<Record<string, unknown>>(),
                this.db
                    .prepare(`SELECT * FROM sites WHERE group_id = ?${this.scopeSql(true)}`)
                    .bind(...this.scopeParams([id]))
                    .all<Record<string, unknown>>(),
            ]);
            if (!group) return { success: false };
            const statements: D1PreparedStatement[] = [
                this.db
                    .prepare(
                        "INSERT INTO recycle_bin (kind, owner_user_id, data, deleted_at) VALUES (?, ?, ?, ?)"
                    )
                    .bind(
                        "group",
                        this.currentUserId,
                        JSON.stringify({ group, sites: sitesResult.results || [] }),
                        Math.floor(Date.now() / 1000)
                    ),
                this.db
                    .prepare(`DELETE FROM groups WHERE id = ?${this.scopeSql(true)}`)
                    .bind(...this.scopeParams([id])),
            ];
            const auditStmt = auditStatement(this, audit);
            if (auditStmt) statements.push(auditStmt);
            const results = await this.db.batch(statements);
            const recycleId = recycleIdOf(results[0]);
            return { success: true, recycleId };
        });
    },

    // 网站相关 API
    getSites: function (this: NavigationAPI, groupId?: number): Promise<Site[]> {
        return delegate(this, this.querySites, groupId);
    },

    /**
     * 站点密码在库里是密文，读出来统一解密还原给调用方。
     * 历史明文（没有 enc$ 前缀）会原样返回，升级过程无感。
     */
    decryptSitePassword: async function (this: NavigationAPI, site: Site): Promise<Site> {
        if (!site || !site.password) return site;
        // 用 Deep 版：已被套成多重加密的历史脏值也能解回明文（首屏拿到密文再保存就会套一层）
        return {
            ...site,
            password: await readSecretForDisplay(site.password, this.keyring, `site:${site.id}:password`),
        };
    },
    decryptSitePasswords: async function (this: NavigationAPI, sites: Site[]): Promise<Site[]> {
        return Promise.all(sites.map(site => this.decryptSitePassword(site)));
    },
    querySites: async function (this: NavigationAPI, groupId?: number): Promise<Site[]> {
        let query = SITE_SELECT_WITH_NOTE;
        const params: (string | number)[] = [];

        if (groupId !== undefined) {
            query += " WHERE group_id = ?";
            params.push(groupId);
        }

        // 只取属于自己的卡片：否则 A 账号能看到 B 账号的链接与登录凭据
        query += this.scopeSql(groupId !== undefined);

        query += " ORDER BY order_num";

        const result = await this.db
            .prepare(query)
            .bind(...this.scopeParams(params))
            .all<Site>();
        return redactSitePasswords(result.results || []);
    },
    getSite: function (this: NavigationAPI, id: number): Promise<Site | null> {
        return delegate(this, this.querySite, id);
    },
    querySite: async function (this: NavigationAPI, id: number): Promise<Site | null> {
        const result = await this.db
            .prepare(`${SITE_SELECT_WITH_NOTE} WHERE id = ?${this.scopeSql(true)}`)
            .bind(...this.scopeParams([id]))
            .first<Site>();
        return result ? this.decryptSitePassword(result) : result;
    },
    createSite: function (this: NavigationAPI, site: Site): Promise<Site> {
        return delegate(this, this.insertSite, site);
    },
    insertSite: async function (this: NavigationAPI, site: Site): Promise<Site> {
        const result = await this.db
            .prepare(
                `
      INSERT INTO sites (group_id, name, url, icon, description, notes, username, password, order_num, user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id, group_id, name, url, icon, description, notes, username, password, order_num, created_at, updated_at
    `
            )
            .bind(
                site.group_id,
                site.name,
                site.url,
                site.icon || "",
                site.description || "",
                site.notes || "",
                site.username || "",
                // 站点登录凭据落库即加密（读出来时解密）
                await encryptSecret(site.password || "", this.keyring),
                site.order_num,
                this.currentUserId
            )
            .all<Site>();

        const created = result.results?.[0];
        if (!created) {
            throw new Error("创建站点失败");
        }
        // RETURNING 取回的是库里的密文，解密后再返回给前端
        return this.decryptSitePassword(created);
    },
    updateSite: function (this: NavigationAPI, id: number, site: Partial<Site>): Promise<Site | null> {
        return delegate(this, this.updateSiteRow, id, site);
    },
    updateSiteRow: async function (this: NavigationAPI, id: number, site: Partial<Site>): Promise<Site | null> {
        // 使用参数化查询，避免SQL注入
        const updates: string[] = ["updated_at = CURRENT_TIMESTAMP"];
        const params: (string | number)[] = [];

        // 安全地添加字段
        if (site.group_id !== undefined) {
            updates.push("group_id = ?");
            params.push(site.group_id);
        }

        if (site.name !== undefined) {
            updates.push("name = ?");
            params.push(site.name);
        }

        if (site.url !== undefined) {
            updates.push("url = ?");
            params.push(site.url);
        }

        if (site.icon !== undefined) {
            updates.push("icon = ?");
            params.push(site.icon);
        }

        if (site.description !== undefined) {
            updates.push("description = ?");
            params.push(site.description);
        }

        if (site.notes !== undefined) {
            updates.push("notes = ?");
            params.push(site.notes);
        }

        if (site.username !== undefined) {
            updates.push("username = ?");
            params.push(site.username);
        }

        if (site.password !== undefined) {
            // P2-5：空密码可能是「换了密钥解不开 → 界面显示空」的回传，不是用户真要清空。
            // 旧密文还在且解不开时拒绝覆盖（日志只记 site id，不记密文）。
            if (site.password === "") {
                const existing = await this.db
                    .prepare(`SELECT password FROM sites WHERE id = ?${this.scopeSql(true)}`)
                    .bind(...this.scopeParams([id]))
                    .first<{ password: string }>();
                if (
                    !(await canClearStoredSecret(
                        existing?.password,
                        this.keyring,
                        `site:${id}:password`,
                        "write"
                    ))
                ) {
                    return null;
                }
            }
            updates.push("password = ?");
            // 站点登录凭据落库即加密（读出来时解密），D1 导出/备份泄露也解不出明文
            params.push(await encryptSecret(site.password, this.keyring));
        }

        if (site.order_num !== undefined) {
            updates.push("order_num = ?");
            params.push(site.order_num);
        }

        // 构建安全的参数化查询（带上归属账号，避免改到别人的卡片）
        const query = `UPDATE sites SET ${updates.join(
            ", "
        )} WHERE id = ?${this.scopeSql(
            true
        )} RETURNING id, group_id, name, url, icon, description, notes, username, password, order_num, created_at, updated_at`;
        params.push(id);

        const result = await this.db
            .prepare(query)
            .bind(...this.scopeParams(params))
            .all<Site>();

        const updated = result.results?.[0];
        if (!updated) {
            return null;
        }
        // RETURNING 取回的是库里的密文，解密后再返回给前端
        return this.decryptSitePassword(updated);
    },

    /**
     * 批量删除站点：一次请求搬完，替代「前端 for 循环逐个 DELETE」。
     *
     * ⚠️ 2026-10-30 重写（P1 第 12 项）。以前这段有两个会留半截状态的毛病：
     *
     *  1) 一条 SQL 塞 500 个 id：`SELECT ... WHERE id IN (?×500)`。本机 SQLite 的
     *     变量上限是 32766，跑得飞起；D1 的上限是 **100 个绑定参数**，一到线上整条失败。
     *     现在按 `chunkByParamBudget` 切批（并预留 scopeSql 追加的那个 user_id 参数）。
     *  2) 「写回收站」与「删真身」分属两个 batch，中间崩一次就留下「回收站里有、
     *     站点还在」——用户看到的是卡片没删掉、回收站却多了一堆条目，且无从解释。
     *     现在每批一次 batch，回收站 / 墓碑 / 删除 / 审计在同一个事务里。
     *
     * 顺序：**墓碑写在删真身之前**。同一批里顺序不影响原子性，但这个顺序表达的是
     * 「先留痕、再动手」—— 反过来的话，任何一次拆分提交（将来有人为了别的理由拆）
     * 都会留下「墓碑已删、卡片还在」的幽灵卡片：其它设备已经被告知这张卡没了，
     * 本机却还在显示它。
     *
     * ⚠️ 跨批仍然做不到原子：D1 没有跨 batch 的事务。批 1 成功、批 3 失败时，
     * 批 1 那部分已经删掉了。这是 D1 能给的最好结果（对比以前的「回收站有、站点还在」，
     * 后者是既删不掉也说不清的状态）。
     */
    deleteSites: async function (
        this: NavigationAPI,
        ids: number[],
        audit?: AuditEntry
    ): Promise<SiteBatchDeleteResult> {
        await this.migrate();
        const unique = [...new Set(ids.filter(id => Number.isInteger(id)))];
        if (unique.length === 0) return { items: [], failed: [] };

        return this.withSchemaRetry(async () => {
            // scopeSql 会追加 `user_id = ?`，切批时必须把这个参数的位置留出来
            const scopeReserve = this.currentUserId === null ? 0 : 1;
            const chunks = chunkByParamBudget(unique, scopeReserve);

            // ---- 阶段①：只读，认出哪些 id 真的存在，并按批备好语句 ----
            // 先全部读完再统一提交：读与写本来就不是一个事务（D1 的 batch 只装语句，
            // 没法「先 SELECT 再按结果 INSERT」），所以提前读不会额外损失原子性。
            const planned: Array<{
                ids: number[];
                recycle: D1PreparedStatement[];
                tombstones: D1PreparedStatement[];
                del: D1PreparedStatement;
            }> = [];
            const failed: number[] = [];

            for (const chunk of chunks) {
                const inList = chunk.map(() => "?").join(", ");
                const rows = await this.db
                    .prepare(`SELECT * FROM sites WHERE id IN (${inList})${this.scopeSql(true)}`)
                    .bind(...this.scopeParams(chunk))
                    .all<Record<string, unknown>>();

                const found = new Map<number, Record<string, unknown>>();
                for (const row of rows.results || []) {
                    const id = Number(row.id);
                    if (Number.isFinite(id)) found.set(id, row);
                }

                const okIds: number[] = [];
                const recycle: D1PreparedStatement[] = [];
                const tombstones: D1PreparedStatement[] = [];
                const stamp = tombstoneStamp();
                for (const id of chunk) {
                    const row = found.get(id);
                    if (!row) {
                        failed.push(id);
                        continue;
                    }
                    okIds.push(id);
                    recycle.push(
                        this.db
                            .prepare(
                                "INSERT INTO recycle_bin (kind, owner_user_id, data, deleted_at) VALUES (?, ?, ?, ?)"
                            )
                            .bind("site", this.currentUserId, JSON.stringify(row), Math.floor(Date.now() / 1000))
                    );
                    // 墓碑：批量删除的每一张都要留一条，其它设备才知道少了哪些
                    tombstones.push(
                        this.db
                            .prepare(
                                "INSERT INTO site_tombstone (user_id, site_id, deleted_at) VALUES (?, ?, ?)"
                            )
                            .bind(this.currentUserId, id, stamp)
                    );
                }
                if (okIds.length === 0) continue;

                const delList = okIds.map(() => "?").join(", ");
                planned.push({
                    ids: okIds,
                    recycle,
                    tombstones,
                    del: this.db
                        .prepare(`DELETE FROM sites WHERE id IN (${delList})${this.scopeSql(true)}`)
                        .bind(...this.scopeParams(okIds)),
                });
            }
            if (planned.length === 0) return { items: [], failed };

            // ---- 阶段②：每批一次 batch（= 一个事务）----
            const items: Array<{ id: number; recycleId?: number }> = [];
            for (let i = 0; i < planned.length; i++) {
                const step = planned[i];
                if (!step) continue;
                const statements: D1PreparedStatement[] = [...step.recycle, ...step.tombstones, step.del];
                // 审计只写一条，挂在最后一批上（一次调用一条审计，与以前一致）
                if (i === planned.length - 1) {
                    const auditStmt = auditStatement(this, audit);
                    if (auditStmt) statements.push(auditStmt);
                }
                try {
                    const results = await this.db.batch(statements);
                    // results 前 k 条就是回收站 INSERT，按位置取回 recycleId
                    step.ids.forEach((id, j) => {
                        items.push({ id, recycleId: recycleIdOf(results[j]) });
                    });
                } catch (error) {
                    // 跨批无法原子：D1 没有跨 batch 的事务。本批及之后尚未提交的 id 全部并入
                    // failed，已提交批次（items）保留，并标记 partial —— 客户端据此如实提示
                    // 「重新删除可续传」，而不是当成一次完整成功的删除（否则界面会误以为都删掉了）。
                    // 单批场景（planned.length === 1）：保持原「全或无」的原子性，失败照旧上抛（500）。
                    if (planned.length === 1) throw error;
                    return {
                        items,
                        failed: [
                            ...failed,
                            ...items.filter(item => item.recycleId === undefined).map(item => item.id),
                            ...planned.slice(i).flatMap(s => s.ids),
                        ],
                        partial: true,
                    };
                }
            }

            return {
                items,
                failed: [
                    ...failed,
                    ...items.filter(item => item.recycleId === undefined).map(item => item.id),
                ],
            };
        });
    },

    /**
     * 删除站点：先搬进回收站（软删除，原样保留含密文密码的原始行），再真正删除。
     * 返回 recycleId 供前端「撤销」精确还原。
     *
     * 往返优化：回收站写入 + 删除真身 + 审计合进同一个 db.batch（一次往返 + 事务），
     * 以前是 SELECT → INSERT 回收站 → DELETE 三次串行往返。
     */
    deleteSite: async function (
        this: NavigationAPI,
        id: number,
        audit?: AuditEntry
    ): Promise<{ success: boolean; recycleId?: number }> {
        await this.migrate();
        return this.withSchemaRetry(async () => {
            const row = await this.db
                .prepare(`SELECT * FROM sites WHERE id = ?${this.scopeSql(true)}`)
                .bind(...this.scopeParams([id]))
                .first<Record<string, unknown>>();
            if (!row) return { success: false };
            const statements: D1PreparedStatement[] = [
                this.db
                    .prepare(
                        "INSERT INTO recycle_bin (kind, owner_user_id, data, deleted_at) VALUES (?, ?, ?, ?)"
                    )
                    .bind("site", this.currentUserId, JSON.stringify(row), Math.floor(Date.now() / 1000)),
                this.db
                    .prepare(`DELETE FROM sites WHERE id = ?${this.scopeSql(true)}`)
                    .bind(...this.scopeParams([id])),
            ];
            const auditStmt = auditStatement(this, audit);
            if (auditStmt) statements.push(auditStmt);
            // 删除墓碑：让其它设备的 /api/sites/changes 能看见「少了哪张卡」
            statements.push(
                this.db
                    .prepare(
                        "INSERT INTO site_tombstone (user_id, site_id, deleted_at) VALUES (?, ?, ?)"
                    )
                    .bind(this.currentUserId, id, tombstoneStamp())
            );
            const results = await this.db.batch(statements);
            return { success: true, recycleId: recycleIdOf(results[0]) };
        });
    },

    // 批量更新排序
    updateGroupOrder: async function (this: NavigationAPI, groupOrders: { id: number; order_num: number }[]): Promise<boolean> {
        if (groupOrders.length === 0) return true;
        // 使用事务确保所有更新一起成功或失败
        return await this.db
            .batch(
                groupOrders.map(item =>
                    this.db
                        .prepare(
                            `UPDATE groups SET order_num = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?${this.scopeSql(
                                true
                            )}`
                        )
                        .bind(...this.scopeParams([item.order_num, item.id]))
                )
            )
            .then(() => true)
            .catch(() => false);
    },

    /**
     * 批量更新站点排序。
     * item 里带 group_id 时同时把卡片移动到新分组 —— 这样「排序 + 跨组移动」
     * 只需要一次请求、一次 D1 batch 就能写完，不必逐张卡片发请求。
     */
    updateSiteOrder: async function (
        this: NavigationAPI,
        siteOrders: { id: number; order_num: number; group_id?: number }[]
    ): Promise<SiteOrderUpdateResult> {
        if (siteOrders.length === 0) {
            return { success: true, updated: [], failed: [] };
        }
        await this.migrate();

        // 跨组移动要先确认「目标分组也是自己的」：
        // 以前只给 sites 加了 user_id 条件，group_id 却任意填 —— 拖拽时能把卡片塞进
        // 别人的分组（那之后它既不在自己能看到的分组里，自己也就找不回来了）。
        // 校验不通过的项只更新排序、不改所属分组。
        const wantedGroupIds = [
            ...new Set(
                siteOrders
                    .map(item => item.group_id)
                    .filter((id): id is number => typeof id === "number")
            ),
        ];
        const allowed = await this.filterOwnedGroupIds(wantedGroupIds);

        const buildStatement = (item: { id: number; order_num: number; group_id?: number }) => {
            const tail = `${this.scopeSql(true)}`;
            const moveTo =
                item.group_id !== undefined && allowed.has(item.group_id)
                    ? item.group_id
                    : undefined;
            return moveTo === undefined
                ? this.db
                      .prepare(
                          `UPDATE sites SET order_num = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?${tail}`
                      )
                      .bind(...this.scopeParams([item.order_num, item.id]))
                : this.db
                      .prepare(
                          `UPDATE sites SET order_num = ?, group_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?${tail}`
                      )
                      .bind(...this.scopeParams([item.order_num, moveTo, item.id]));
        };

        // D1 单次 batch 的语句条数有上限，站点多的时候分批提交，避免整批失败
        const CHUNK_SIZE = 100;

        const updated: number[] = [];
        const failed: number[] = [];

        try {
            for (let i = 0; i < siteOrders.length; i += CHUNK_SIZE) {
                const chunk = siteOrders.slice(i, i + CHUNK_SIZE);
                // 逐条看命中行数：UPDATE 一行都没匹配上（rows_written 为 0）说明这张卡片
                // 不存在或不是自己的 —— 表面上 batch 成功，其实那条压根没写进去
                const results = (await this.db.batch(chunk.map(buildStatement))) as Array<{
                    success?: boolean;
                    meta?: { rows_written?: number };
                }>;

                chunk.forEach((item, index) => {
                    const row = results[index];
                    const written = row?.meta?.rows_written;
                    // 拿不到行数（某些环境 / 假实现）时退一步，只信 success 标志
                    const ok = written === undefined ? row?.success !== false : written > 0;
                    if (ok) updated.push(item.id);
                    else failed.push(item.id);
                });
            }

            if (failed.length > 0) {
                logger.warn(`批量更新站点排序：${failed.length} 条未生效（id: ${failed.join(",")}）`, { component: "data" })
            }
            return { success: failed.length === 0, updated, failed };
        } catch (error) {
            // 整批挂了：本批和后面还没提交的都算失败，已提交的按已生效的算
            logger.error("批量更新站点排序失败:", { err: error, component: "data" })
            const rest = siteOrders.slice(updated.length + failed.length).map(item => item.id);
            return { success: false, updated, failed: [...failed, ...rest] };
        }
    },
};
