// src/API/methods/migrationTableSteps.ts
// 表结构 / 笔记回填 / 附件 / 分享 / 保险库等迁移步骤（R-04：从 migration.ts 抽出）。
//
// 这些步骤都幂等、失败可重试；以 partial 形式合并回 migrationImpl，
// `this: NavigationAPI` 的类型不变。
import type { NavigationAPI } from "../http";
import { logger } from "../../../shared/logger";
import {
    ATTACHMENTS_TABLE_STATEMENTS,
    FOLDER_TAG_TABLE_STATEMENTS,
    NOTES_FTS_TABLE_SQL,
    VAULT_TABLE_STATEMENTS,
    migrationState,
} from "./internals";
import type { D1PreparedStatement } from "../schema";
import { encryptSecret } from "../crypto";
import { countWikiLinks } from "../../utils/noteWikiLinkCount";
import { FTS_CONTENT_LIMIT, segmentCJK } from "../../utils/ftsQuery";
import { stripCopyCalloutMarkers } from "./migrationCopy";

export const migrationTableStepMethods = {
/**
 * notes 补 `archived` 列（阶段三的「归档」）。
 *
 * ⚠️ `CREATE TABLE IF NOT EXISTS` 对**已经存在的表不会补列**：
 * 建表语句里加字段只对全新库有效，已经部署过的实例必须 ALTER。
 * 漏了这一步的症状：老库上 `SELECT archived FROM notes` 报「no such column」，
 * 整个记事本 500，而本地新库一切正常 —— 极难查。
 */
migrateNoteColumns: async function (this: NavigationAPI ): Promise<void> {
    // ⚠️ 每一列**各判各的**，绝不能写成「archived 在就直接 return」——
    // 那是上一版留下的真 bug：线上库里 archived 早就有了，于是这个 return 把后面
    // folder_id 的 ALTER 一起跳过，notes 表永远没有 folder_id 列，
    // 而 NOTE_FIELDS 里已经带上了它 → 所有 notes 接口一律 500「加载记事本失败」。
    // 新表建出来了、列没建出来，就是这个不对称造成的。
    try {
        if (!(await this.hasColumn("notes", "archived"))) {
            await this.db.exec("ALTER TABLE notes ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
        }
    } catch (error) {
        // 列已存在 / 表还不存在（全新库会先建表）—— 都不是问题
        void error;
    }
    try {
        if (!(await this.hasColumn("notes", "folder_id"))) {
            // 可空列，不给 NOT NULL 默认值：老笔记一条都不用回填就成了「未归类」
            await this.db.exec("ALTER TABLE notes ADD COLUMN folder_id INTEGER");
        }
    } catch (error) {
        // 同上，忽略
        void error;
    }
},

/**
 * 阶段三收尾：note_folder / note_tag / note_note_tag 三张新表。
 *
 * 为什么不能只靠 runMigrations 第 1 步那个 batch：
 *   - `migrateIfNeeded` 读到**相同的** SCHEMA_VERSION 会直接返回，一条建表都不跑；
 *   - 新表只写在 CREATE_STATEMENTS 里的话，只有「全新库」才会建出来；
 *   - 已经部署过的实例（表结构停留在 4） upgrading 到 5 时，batch 里那三条
 *     `CREATE TABLE IF NOT EXISTS` 本来会执行 —— 但**版本号不匹配**会让
 *     migrateIfNeeded 根本不进 runMigrations。
 * 显式逐条执行是唯一稳的做法，失败（表已存在）忽略即可。
 */
migrateFolderTagTables: async function (this: NavigationAPI ): Promise<void> {
    for (const sql of FOLDER_TAG_TABLE_STATEMENTS) {
        // D1 exec 按行拆SQL，不适合多行DDL；prepare整条执行。
        // IF NOT EXISTS 已处理并发建表；不能吞错误后仍写新版本。
        await this.db.prepare(sql).run();
    }
    if (!(await this.hasColumn("note_folder", "parent_id"))) {
        try {
            await this.db.exec("ALTER TABLE note_folder ADD COLUMN parent_id INTEGER");
        } catch (error) {
            if (!(await this.hasColumn("note_folder", "parent_id"))) throw error;
        }
    }
    // 文件夹外观两列（schema 11）。⚠️ 每列**各判各的**，不能写成
    // 「icon 在就直接 return」—— 那是 archived/folder_id 那次真 bug 的原样复刻。
    // 老库上 note_folder 早就在了，CREATE TABLE 里的新列对它无效，必须 ALTER。
    for (const column of ["icon", "color"] as const) {
        if (await this.hasColumn("note_folder", column)) continue;
        try {
            await this.db.exec(`ALTER TABLE note_folder ADD COLUMN ${column} TEXT`);
        } catch (error) {
            // 并发迁移时列可能已存在；确认真的存在才算没事
            if (!(await this.hasColumn("note_folder", column))) throw error;
        }
    }
},

/**
 * 图片附件的元数据表（2026-07，schema 12）。
 *
 * ⚠️ 只有**元数据**在 D1 —— 二进制在 R2（首选）或 KV（降级）。
 * D1 单行上限约 2MB，一张图就顶满，所以绝不能把图片本体塞进来
 * （inkstone 同样如此，constants.ts:19 的注释里写明了这点）。
 *
 * 为什么这张表必须在迁移里显式建：已经部署过的实例上，
 * 「版本号读得到就整段跳过迁移」的快路径（见 migrateIfNeeded）
 * 会连建表都跳过 → 表永远不存在 → 附件接口一律 500。
 * 这与 migrateFolderTagTables 当初的 500 是同一个坑。
 */
migrateAttachmentsTable: async function (this: NavigationAPI ): Promise<void> {
    for (const sql of ATTACHMENTS_TABLE_STATEMENTS) {
        // 同上：D1 exec 按行拆 SQL，不适合多行 DDL；prepare 整条执行。
        await this.db.prepare(sql).run();
    }
},

/**
 * 2026-10-09：分享表补「访问口令」与「浏览次数」两列。
 * 老库上 note_share 早建好了，CREATE TABLE IF NOT EXISTS 不补列，
 * 这里用 hasColumn + ALTER 兜底（与 migrateNoteColumns 那套同一个姿势）。
 * password 可空（没设口令就是公开）；views 默认 0，老数据从 0 计起。
 */
migrateNoteShareColumns: async function (this: NavigationAPI ): Promise<void> {
    if (!(await this.hasColumn("note_share", "password"))) {
        try {
            await this.db.exec("ALTER TABLE note_share ADD COLUMN password TEXT");
        } catch {
            // 列已存在（并发迁移）或表不存在，忽略
        }
    }
    if (!(await this.hasColumn("note_share", "views"))) {
        try {
            await this.db.exec("ALTER TABLE note_share ADD COLUMN views INTEGER NOT NULL DEFAULT 0");
        } catch {
            // 列已存在（并发迁移）或表不存在，忽略
        }
    }
},

/**
 * 建笔记全文检索的 FTS5 虚拟表（2026-10-09）。
 *
 * ⚠️ 刻意**不抛错**：FTS5 是可选的加速件，不是功能本体。建不出来（D1 没编
 * FTS5 模块、或者虚拟表的磁盘格式在这版 SQLite 上不受支持）时把
 * `notesFtsReady` 置 false，searchNotes 自动退回 LIKE 全表扫 ——
 * 慢一点但结果一样，绝不能因为一张加速表建不出来就让整个站点起不来。
 */
migrateNotesFtsTable: async function (this: NavigationAPI ): Promise<void> {
    try {
        await this.db.exec(NOTES_FTS_TABLE_SQL);
        // 建完立刻探一次：CREATE VIRTUAL TABLE 在某些环境上是「懒失败」，
        // 真正 MATCH 时才炸。这里先跑一条空查询把失败提前到迁移阶段。
        await this.db
            .prepare("SELECT note_id FROM notes_fts WHERE notes_fts MATCH ? LIMIT 1")
            .bind("\"a\"")
            .all();
        // 表建出来了、MATCH 也真的跑过 = 虚拟表可用。
        // ⚠️ 这只是「表可用」，**不是**「索引是齐的」—— 行数对不对得上由
        // ensureNotesFtsReady 在迁移收尾时统一探（它同样会覆盖这里的 true）。
        migrationState.ftsReady = true;
    } catch (error) {
        migrationState.ftsReady = false;
        logger.error("全文检索表不可用，搜索将退回 LIKE：", { err: error, component: "migration" })
    }
},

/**
 * notes 补 `starred`（收藏）与 `rev`（乐观并发版本号）两列（2026-10-09）。
 *
 * 同样是老库必须 ALTER 才有 —— CREATE TABLE IF NOT EXISTS 不补列，
 * 而 notes 表在所有已部署实例上早就存在了。
 * rev 还要给已有行填 1（默认值只对新行生效，老行是 NULL，
 * `rev = ?` 的并发守卫在 NULL 上永远不成立 → 保存直接 409 变「改不动」）。
 */
migrateNoteStarRevColumns: async function (this: NavigationAPI ): Promise<void> {
    if (!(await this.hasColumn("notes", "starred"))) {
        try {
            await this.db.exec("ALTER TABLE notes ADD COLUMN starred INTEGER NOT NULL DEFAULT 0");
        } catch {
            // 列已存在（并发迁移）或表不存在，忽略
        }
    }
    if (!(await this.hasColumn("notes", "rev"))) {
        try {
            await this.db.exec("ALTER TABLE notes ADD COLUMN rev INTEGER NOT NULL DEFAULT 1");
        } catch {
            // 同上
        }
        // 老行的 rev 是 NULL（DEFAULT 只作用于新插入的行），回填成 1
        try {
            await this.db.prepare("UPDATE notes SET rev = 1 WHERE rev IS NULL").run();
        } catch {
            // 回填失败不该让站点起不来；代价只是那几行第一次保存可能报冲突
        }
    }
},

/**
 * notes 补 `link_count` 列（2026-10-24）：这一行正文里的 `[[双链]]` 条数。
 *
 * 为什么要存一列：数据页的「双链」一格要的是**当前账号的全站总数**，而前端只持有
 * 截断后的列表（`?fields=list`），本地算不了；只能后端统计。老实现是
 * 「SELECT content FROM notes 全表拉回 JS 逐条正则」—— 打开一次数据页就把当前账号的
 * **全部正文**从 D1 搬进 Worker：几百条笔记就是几 MB 的传输 + 几 MB 的正则扫描，
 * 全为了一个两位数。现在改成「写入时算好、读取时 SUM 一列」：读变成 O(1)。
 *
 * 写入侧的三条路径（createNote / updateNote / importNotes）必须都维护这一列，
 * 漏一处就会慢慢累出偏差 —— 所以统计口径统一走 `utils/noteWikiLink.countWikiLinks`。
 *
 * 老数据要回填一次（这一次确实扫全表，但只在版本升级时跑一次）：
 *   · 哨兵用 **NULL 而不是 0** —— 「0 条双链」是合法值，不能和「还没算过」混淆；
 *   · 分批（每批 200 条），避免一次把全部正文读进内存；
 *   · 分页靠 `WHERE link_count IS NULL LIMIT 200`：每批填完就不再被选中，
 *     不需要额外游标。
 */
migrateNoteLinkCount: async function (this: NavigationAPI ): Promise<void> {
    if (!(await this.hasColumn("notes", "link_count"))) {
        try {
            // 可空、无默认值：NULL = 还没算过（见上面哨兵的说明）
            await this.db.exec("ALTER TABLE notes ADD COLUMN link_count INTEGER");
        } catch {
            // 列已存在（并发迁移）或表不存在，忽略
        }
    }
    for (;;) {
        let batch: { id: number; content: string | null }[];
        try {
            const rows = await this.db
                .prepare("SELECT id, content FROM notes WHERE link_count IS NULL LIMIT 200")
                .all<{ id: number; content: string | null }>();
            batch = rows.results || [];
        } catch {
            // notes 表还不存在（全新库：建表语句在第 1 步，本步骤排在它后面，
            // 但某些降级/自愈路径可能还没跑到）—— 没有行需要回填
            return;
        }
        if (batch.length === 0) return;
        try {
            await this.db.batch(
                batch.map(row =>
                    this.db
                        .prepare("UPDATE notes SET link_count = ?1 WHERE id = ?2")
                        .bind(countWikiLinks(row.content ?? ""), row.id)
                )
            );
        } catch {
            // 回填失败不该让站点起不来：剩下的行下次迁移还会被选中（仍为 NULL）。
            // 代价只是「双链」那个数字暂时偏小。
            return;
        }
    }
},

/**
 * 删掉历史笔记里残留的 `> [!COPY]` 标记行（复制块语法下线后的数据收尾，schema 30）。
 *
 * 口径只有一条：**只删标记行，正文一字不动** —— 具体边界全在
 * `stripCopyCalloutMarkers` 里（纯函数，可单测、可复用于任何调用方）。
 * 这个方法只负责三件事：**选行**、**写回并连带维护下游**、**坏行隔离**。
 *
 * 三个刻意的写法：
 *
 * 1. `LIKE '%[!COPY]%'` 只是**预筛**，不是判据。SQLite 的 LIKE 对 ASCII
 *    大小写不敏感（`[!copy]` 也能选中），省掉「把全库正文拉回 JS」那趟；
 *    真正删不删由纯函数逐行判。宁可多选、不可漏选 —— 漏了的行会一直
 *    以 `[!COPY]` 字样杵在用户正文里。
 *
 * 2. `rev = rev + 1` 但**不动 `updated_at`**。rev 是客户端判定缓存新旧的
 *    乐观锁，不 +1 的话别的设备手里那份脏正文永远不会失效（一直显示 `[!COPY]`）；
 *    而 `updated_at` 决定笔记列表的排序，动它等于替用户把笔记顺序重排一遍 ——
 *    纯副作用，没有任何收益，所以坚决不碰。
 *
 * 3. 逐行 try/catch 隔离。一条笔记写失败只跳过它自己（正文保持原样，
 *    至少不会丢数据），不让整步挂掉 —— 整步挂掉会被记成「迁移未完成」，
 *    于是每次冷启动都重试、每次都在同一行上再失败一遍。
 *
 * 已知代价（诚实记录）：因为坏行被跳过、而整步仍算完成，那条笔记会
 * 一直留着 `[!COPY]` 字样。相比「整站每次启动都报迁移失败」，这个代价更小；
 * 而且洗不掉的原因（D1 抖动 / 单行数据异常）已经在上面的 warn 日志里点名了。
 */
migrateStripCopyCalloutMarkers: async function (this: NavigationAPI ): Promise<void> {
    let cleanedNotes = 0;
    let cleanedRecycle = 0;
    let failed = 0;

    // ── 1) notes 正文 ──
    let rows: Array<{ id: number; user_id: number | null; title: string | null; content: string | null }>;
    try {
        const result = await this.db
            .prepare("SELECT id, user_id, title, content FROM notes WHERE content LIKE ?")
            .bind("%[!COPY]%")
            .all<{ id: number; user_id: number | null; title: string | null; content: string | null }>();
        rows = result.results || [];
    } catch (error) {
        // notes 表还不存在（全新库 / 有些降级路径还没建表）：没有行需要洗。
        // 不抛：这一步的价值是洗老数据，全新库本来就干净。
        logger.warn("读取待清理的笔记失败（本次跳过 COPY 标记行清理）:", { err: error, component: "migration" })
        return;
    }

    for (const row of rows) {
        const before = row.content ?? "";
        const after = stripCopyCalloutMarkers(before);
        // 预筛会捞到「正文里就写着 [!COPY] 四个字」这类正常笔记，
        // 纯函数判定没变化 —— 这类行必须**一个字节都不写回**（否则白涨 rev）。
        if (after === before) continue;
        try {
            await this.db
                .prepare("UPDATE notes SET content = ?, rev = rev + 1 WHERE id = ?")
                .bind(after, row.id)
                .run();
        } catch (error) {
            failed += 1;
            logger.warn("清理一条笔记的 COPY 标记行失败（正文保持原样，跳过这条）:", { err: error, component: "migration" })
            continue;
        }
        cleanedNotes += 1;

        // 全文索引要跟着重写：索引里存的是**已分词**的文本（segmentCJK），
        // 而且现在还带着 `[!COPY]` 那几个 token —— 不重写就会出现
        // 「搜 COPY 能搜到、搜正文里的词却搜不到」这种反向不一致。
        // 与 syncNoteFts 同一条写入契约：rowid 恒等于 notes.id。
        try {
            await this.db.batch([
                this.db.prepare("DELETE FROM notes_fts WHERE rowid = ?").bind(row.id),
                this.db
                    .prepare(
                        "INSERT OR REPLACE INTO notes_fts (rowid, note_id, user_id, title, body) VALUES (?, ?, ?, ?, ?)"
                    )
                    .bind(
                        row.id,
                        row.id,
                        row.user_id ?? null,
                        segmentCJK(row.title || ""),
                        segmentCJK(after.slice(0, FTS_CONTENT_LIMIT))
                    ),
            ]);
        } catch (error) {
            // FTS5 不可用 / 表不存在：搜索本来就降级成 LIKE，正文已经洗干净了，
            // 不能因为一张加速表把这一步判成失败（同 migrateNotesFtsTable 的口径）。
            logger.warn("重写全文索引失败（搜索仍可用，索引可能短暂不一致）:", { err: error, component: "migration" })
        }
    }

    // ── 2) 回收站里的笔记快照 ──
    // kind='note' 的 data 是 `JSON.stringify({ note, tagIds })`：
    //   · note  = 删除那一刻 `SELECT * FROM notes` 的**整行**（含 content / rev / uuid…）
    //   · tagIds = 当时的标签关联 id
    // 「还原」插回 notes 的就是 note.content 这一份，所以不洗它 =
    // 用户一点还原，脏正文又回来了。
    let recycled: Array<{ id: number; data: string }>;
    try {
        const result = await this.db
            .prepare("SELECT id, data FROM recycle_bin WHERE kind = 'note' AND data LIKE ?")
            .bind("%[!COPY]%")
            .all<{ id: number; data: string }>();
        recycled = result.results || [];
    } catch (error) {
        logger.warn("读取回收站里的笔记快照失败（本次跳过回收站清理）:", { err: error, component: "migration" })
        return;
    }

    for (const row of recycled) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(row.data);
        } catch (error) {
            // 坏 JSON 一律**不删不改**：它可能是别的版本写进去的格式，
            // 猜错结构去改写等于把用户还能还原的数据毁掉。
            failed += 1;
            logger.warn("回收站里有一条笔记快照不是合法 JSON，原样保留、跳过:", { err: error, component: "migration" })
            continue;
        }
        const wrapper = parsed as { note?: Record<string, unknown> } | null;
        const snapshot = wrapper?.note;
        const before = typeof snapshot?.content === "string" ? snapshot.content : null;
        // 不是 `{ note: {...} }` 这个形状（别的 kind 混进来 / 老格式）就不碰
        if (!snapshot || before === null) continue;
        const after = stripCopyCalloutMarkers(before);
        if (after === before) continue;
        snapshot.content = after;
        try {
            await this.db
                .prepare("UPDATE recycle_bin SET data = ? WHERE id = ?")
                .bind(JSON.stringify(parsed), row.id)
                .run();
            cleanedRecycle += 1;
        } catch (error) {
            failed += 1;
            logger.warn("清理回收站里一条笔记快照失败（原样保留，跳过这条）:", { err: error, component: "migration" })
        }
    }

    if (cleanedNotes > 0 || cleanedRecycle > 0 || failed > 0) {
        logger.info("COPY 标记行清理完成:", {
            component: "migration",
            cleanedNotes,
            cleanedRecycle,
            failed,
        })
    }
},

migrateGroupShareTable: async function (this: NavigationAPI ): Promise<void> {
    await this.db.prepare(`CREATE TABLE IF NOT EXISTS group_share (
        group_id INTEGER PRIMARY KEY,
        group_uuid TEXT,
        user_id INTEGER,
        token TEXT NOT NULL UNIQUE,
        expires_at INTEGER,
        password TEXT,
        views INTEGER NOT NULL DEFAULT 0
    )`).run();
    await this.db.prepare(
        "CREATE INDEX IF NOT EXISTS idx_group_share_user ON group_share(user_id)"
    ).run();
},

migrateVaultTables: async function (this: NavigationAPI ): Promise<void> {
    // 两张新表 + 两个索引，逐条显式建（老库上 CREATE IF NOT EXISTS 建不出来，
    // 与 migrateGroupShareTable 同款原因）。IF NOT EXISTS 已处理重复/并发建表。
    for (const sql of VAULT_TABLE_STATEMENTS) {
        await this.db.prepare(sql).run();
    }
},

/**
 * 把**升级前**落库的明文站点凭据一次性加密写回（schema 20）。
 *
 * 背景：`insertSite` / `updateSiteRow` 早就加密落库了，但**升级前**写进去的老行
 * 是明文（读出来时 decryptSecretDeep 认不出 enc$ 前缀就原样返回）。那些卡片
 * 只要被重新保存一次就会自动变密文，剩下的是「建了之后再没编辑过」的那批。
 * 这是 D1 导出 / 备份文件里唯一可能躺着明文的一段，补上它。
 *
 * ⚠️ 必须**先探密钥再动笔**：encryptSecret 在拿不到密钥时返回**空串**
 * （见 crypto.ts），照写就是把老凭据清空 —— 那比留着明文更糟。探测方式是
 * 拿一个探针值走一遍真实的加密链路，拿回空串就整批跳过。
 *
 * ⚠️ 失败一律只记日志：这一步是安全加固，不该让站点起不来。
 */
encryptLegacySitePasswords: async function (this: NavigationAPI ): Promise<void> {
    const probe = await encryptSecret("probe", this.keyring);
    if (!probe) {
        logger.warn("跳过历史站点凭据加密：加密密钥不可用（宁可留明文，也不能写空）", { component: "migration" })
        return;
    }
    const BATCH = 200;
    // 上限只是防御死循环：正常情况每批都会把命中的行变成 enc$，扫完自然退出
    for (let round = 0; round < 50; round += 1) {
        const rows = await this.db
            .prepare(
                `SELECT id, password FROM sites
                 WHERE password IS NOT NULL AND password <> '' AND password NOT LIKE 'enc$%'
                 LIMIT ${BATCH}`
            )
            .all<{ id: number; password: string }>();
        const found = rows.results || [];
        if (found.length === 0) return;

        const statements: D1PreparedStatement[] = [];
        for (const row of found) {
            const cipher = await encryptSecret(row.password, this.keyring);
            // 加密失败（空串）就不动这一行 —— 绝不能把凭据写成空
            if (!cipher) continue;
            statements.push(
                this.db
                    .prepare("UPDATE sites SET password = ? WHERE id = ?")
                    .bind(cipher, row.id)
            );
        }
        if (statements.length > 0) await this.db.batch(statements);
        if (found.length < BATCH) return;
    }
}};
