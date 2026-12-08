// src/API/methods/internals.ts
// 拆 http.ts 时抽出来的共享内部件：建表 / 索引 SQL、迁移缓存、邀请码、凭据脱敏。
// 只给 src/API/methods/* 和 http.ts 自己用，不是对外 API（对外仍从 ../http 走）。

import { LocalPrefsBackup, Site } from "../types";
import { sqlNowMs } from "../../utils/sqlTime";
import { normalizeUrl } from "../../utils/url";

// 笔记文件夹 / 标签这三张表的 DDL 单独提出来：
// 它们**只在迁移里逐条建**（runMigrations 第 6.5 步），不进 CREATE_STATEMENTS 那个 batch。
// 原因写在 migration.ts 那一步的注释里 —— 老库上已经在的 notes 表不会因
// CREATE TABLE IF NOT EXISTS 补出新表，而这三张新表在老库上根本不存在，
// 得单独显式执行；放进 batch 反而会让它和「补列」抢同一批事务。
const NOTE_FOLDER_TABLE_SQL = `CREATE TABLE IF NOT EXISTS note_folder (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    parent_id INTEGER,
    name TEXT NOT NULL,
    icon TEXT,
    color TEXT,
    order_num INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);`;

const NOTE_TAG_TABLE_SQL = `CREATE TABLE IF NOT EXISTS note_tag (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    name TEXT NOT NULL,
    color TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);`;

/**
 * 笔记的修订快照（inkstone 顶栏「版本历史」）。
 *
 * 存的是**上一版内容**：保存正文时先把改动前的样子落一行，用户就能「退回那一刻」。
 * 每条笔记只留最近 REVISION_KEEP_PER_NOTE 条（见 notes.ts 的裁剪），
 * 所以这张表不会随时间无限膨胀 —— 这是能不能上线的关键（D1 有容量上限）。
 */
const NOTE_REVISION_TABLE_SQL = `CREATE TABLE IF NOT EXISTS note_revision (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id INTEGER NOT NULL,
    user_id INTEGER,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);`;

/** 按 note_id 查历史，没有索引就是整表扫（recycle_bin 那边已经吃过一次这个亏） */
const NOTE_REVISION_INDEX_SQL =
    `CREATE INDEX IF NOT EXISTS idx_note_revision_note ON note_revision(note_id, id DESC);`;

const NOTE_TAG_LINK_TABLE_SQL = `CREATE TABLE IF NOT EXISTS note_note_tag (    note_id INTEGER NOT NULL,
    tag_id INTEGER NOT NULL,
    PRIMARY KEY (note_id, tag_id)
);`;

/**
 * 图片附件元数据表（2026-07，schema 12）。
 *
 * ⚠️ 只有**元数据**在 D1；二进制在 R2（首选）或 KV（降级），见 worker/attachments.ts。
 * D1 单行上限约 2MB —— 一张图就顶满，所以绝不能把本体塞进来。
 *
 * `id` 是 uuid 字符串而不是自增整数：key 里带它，
 * 而 key 形如 `attach/<user_id>/<uuid>`（attachmentObjectKey），
 * 这样按用户列前缀就能清理某个账号的全部对象，不用在 D1 里逐行反查。
 */
export const ATTACHMENTS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    user_id INTEGER,
    note_id INTEGER,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    storage TEXT NOT NULL,
    object_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
);`;

/** 配额要按 user_id 实时 SUM(size)，所以这张索引是功能必需而非性能优化 */
export const ATTACHMENTS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_attachments_user
    ON attachments(user_id);`;

/** 迁移里逐条执行的「新表」DDL（见 migrateAttachmentsTable） */
export const ATTACHMENTS_TABLE_STATEMENTS = [ATTACHMENTS_TABLE_SQL, ATTACHMENTS_INDEX_SQL];

/**
 * 保险库（方案 B，端到端加密，schema 26）两张表。
 *
 * ⚠️ 服务端只存**密文**，永远解不出明文：
 *   - `vault_keys`（每用户一行）：KDF 盐 + 迭代数 + 用主密码包的 wrapped_dek +
 *     用恢复码包的 wrapped_dek_recovery。改主密码只是重裹 wrapped_dek 一次。
 *   - `vault_entries`（每条一行）：整条的 ciphertext + iv（+ 可选 site_id 关联导航卡片）。
 *     条目标题/URL/用户名/密码/备注全在 ciphertext 里，服务端连「叫什么」都不知道。
 * 账号隔离沿用 user_id + scopeSql（单账号部署 uid 可能是 NULL，用 `IS ?` 兼容，见 data.ts）。
 * iv / ciphertext / salt 都是 base64 文本（由客户端 utils/vaultCrypto.ts 产出）。
 */
const VAULT_KEYS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS vault_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    kdf_salt TEXT NOT NULL,
    kdf_iterations INTEGER NOT NULL,
    wrapped_dek_iv TEXT NOT NULL,
    wrapped_dek TEXT NOT NULL,
    wrapped_dek_recovery_iv TEXT NOT NULL,
    wrapped_dek_recovery TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);`;

const VAULT_ENTRIES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS vault_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    site_id INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);`;

const VAULT_KEYS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_vault_keys_user ON vault_keys(user_id);`;
const VAULT_ENTRIES_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_vault_entries_user ON vault_entries(user_id);`;

/** 迁移里逐条执行的保险库 DDL（见 migrateVaultTables） */
export const VAULT_TABLE_STATEMENTS = [
    VAULT_KEYS_TABLE_SQL,
    VAULT_ENTRIES_TABLE_SQL,
    VAULT_KEYS_INDEX_SQL,
    VAULT_ENTRIES_INDEX_SQL,
];

/**
 * 笔记全文检索的 FTS5 虚拟表（2026-10-09，照 inkstone 的 notes_fts）。
 *
 * ⚠️ 分词器必须是 unicode61 而不是 trigram：trigram 要求查询串**至少 3 个字符**，
 * 中文两字词（「设计」「表结」）会一条都搜不到 —— 实测 `t MATCH '设计'` 返回 0 行，
 * 而这是中文搜索里最常见的输入。unicode61 + 写入/查询两侧统一 segmentCJK
 * （见 utils/ftsQuery.ts）才能覆盖 1~2 个字的查询。
 *
 * ⚠️ note_id / user_id 是 UNINDEXED：它们只用来定位，不参与全文匹配，
 * 否则数字也会被当成 token 塞进索引。
 *
 * ⚠️⚠️ **定位一行只准用 `rowid`，不准用 `note_id`**（2026-10-28，性能）。
 *
 * `UNINDEXED` 的含义是「不进全文倒排索引」—— 它**不是**普通 SQL 索引。
 * 于是 `DELETE FROM notes_fts WHERE note_id = ?` 在 fts5 上没有可用的约束，
 * 只能整表扫一遍虚拟表（EXPLAIN QUERY PLAN 实测 `SCAN notes_fts VIRTUAL TABLE INDEX 0:`），
 * 而每保存一次笔记都要跑一次这条 DELETE（先删后插是 fts5 的「更新」写法）。
 *
 * 实测（真 node:sqlite，保存一条笔记 = DELETE + INSERT，各测 3 次取中位数）：
 *   · 3000 条：`WHERE note_id` 0.368 ms/save → `WHERE rowid` 0.010 ms/save（36×）
 *   · 1 万条：`WHERE note_id` 1.136 ms/save → `WHERE rowid` 0.007 ms/save（162×）
 * 关键是**增长形状**：note_id 那个随行数线性涨（全表扫），rowid 是常数（树的定值查找，
 * EQP 从 `INDEX 0:` 变成 `INDEX 0:=`）。
 *
 * 所以本表的写入契约是：**fts 行的 rowid 恒等于 notes.id**（notes.id 是全局主键，
 * 天然唯一，多账号也不会撞）。写入一律
 *   `INSERT INTO notes_fts (rowid, note_id, user_id, title, body) VALUES (?, ?, ?, ?, ?)`
 *   `DELETE FROM notes_fts WHERE rowid = ?`
 * `note_id` 这一列**保留**：搜索那条 `notes_fts JOIN notes` 仍按它关联，语义更直白；
 * 它只是不再承担「定位单行」的职责。老库的 rowid 是 fts5 自动分配的（与 notes.id 无关），
 * 由迁移步骤 `notes-fts-rowid` 按新契约整表重建。
 *
 * ⚠️ 建表失败不能让站点起不来（D1 某些版本/配置下可能没有 FTS5 模块），
 * 所以这张表走独立的 try/catch（见 migrateNotesFtsTable），
 * 建不出来就降级成 LIKE 搜索。
 */
export const NOTES_FTS_TABLE_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    note_id UNINDEXED,
    user_id UNINDEXED,
    title,
    body,
    tokenize = "unicode61 remove_diacritics 2"
);`;

/**
 * 把 notes_fts 整表重建成「rowid 等于 notes.id」的形态（迁移步骤 `notes-fts-rowid`）。
 *
 * 老库的 rowid 是 fts5 自动分配的（1,2,3…），与新写入路径约定（rowid = notes.id）不一致；
 * 不重建的话，`DELETE FROM notes_fts WHERE rowid = <notes.id>` 会**删不到旧行**，
 * 紧接着的 INSERT 又插一条新的 —— 索引里同一篇笔记攒出多行，搜索会重复返回。
 *
 * 两个刻意的写法：
 *   1. **内容从 notes_fts 自己搬**（`f.title` / `f.body`），不从 notes 取。
 *      索引里存的是已 segmentCJK 的文本（汉字两侧带空格），而 notes 里是原始中文；
 *      SQL 里调不到 segmentCJK，直接搬原文会让**全部老笔记的中文两字词搜索失效**，
 *      而且一声不响（只是 MATCH 返回 0 行）。
 *   2. `JOIN notes` 顺手丢掉孤儿行（笔记已删、索引行还在 —— 点进去 404）。
 *      user_id 也从 notes 取，纠正任何历史错配。
 *   3. `INSERT OR REPLACE`：万一老索引里已经有同 note_id 的重复行，这里是「最后一条赢」
 *      而不是撞 rowid 唯一约束把整步弄挂。
 *
 * ⚠️ 写成**一条多语句 exec** 而不是 batch([prepare…])：batch 是先全部 prepare 再执行，
 * 而 node:sqlite / 自托管适配器的 prepare 会立刻编译 SQL —— 「同批里先建表再写新表」
 * 会在 prepare 阶段就报 `no such table`。exec 按文本顺序执行，没有这个陷阱。
 *
 * ⚠️ 中转表用**普通表**（不是 TEMP）：D1 的每批语句可能是不同连接，TEMP 表活不过去。
 *
 * ⚠️ 顺序必须是「先建新、再删旧」（D-14，2026-10-29）：
 * 上一版是 `DELETE FROM notes_fts` 之后才 INSERT，而 exec 中途失败（D1 抖动、磁盘满、
 * 单行超限）会留下**行数对不上、内容却是空的**索引 —— 它比「没有索引」更危险：
 * `notes_fts` 存在、`MATCH` 也不报错，只是永远 0 行，搜索于是返回空结果。
 * 现在先把重建结果 `INSERT OR REPLACE` 回 notes_fts（旧行此时还在，最坏情况是短暂
 * 有几行 rowid 漂移的旧行，绝不会是空的），成功之后才按「这次没被覆盖到的 rowid」
 * 删掉旧行与孤儿行。任一步失败，索引都停在**非空**的状态。
 */
export const NOTES_FTS_ROWID_REBUILD_SQL = `
CREATE TABLE IF NOT EXISTS notes_fts_rebuild (
    rowid_ INTEGER, note_id INTEGER, user_id INTEGER, title, body
);
DELETE FROM notes_fts_rebuild;
INSERT INTO notes_fts_rebuild (rowid_, note_id, user_id, title, body)
    SELECT f.note_id, f.note_id, n.user_id, f.title, f.body
      FROM notes_fts f JOIN notes n ON n.id = f.note_id;
INSERT OR REPLACE INTO notes_fts (rowid, note_id, user_id, title, body)
    SELECT rowid_, note_id, user_id, title, body FROM notes_fts_rebuild;
DELETE FROM notes_fts
 WHERE rowid NOT IN (SELECT rowid_ FROM notes_fts_rebuild WHERE rowid_ IS NOT NULL);
DROP TABLE notes_fts_rebuild;
`;

/** 迁移里逐条执行的「新表」DDL（见 runMigrations 第 6.5 步） */
export const FOLDER_TAG_TABLE_STATEMENTS = [
    NOTE_FOLDER_TABLE_SQL,
    NOTE_TAG_TABLE_SQL,
    NOTE_TAG_LINK_TABLE_SQL,
    NOTE_REVISION_TABLE_SQL,
    NOTE_REVISION_INDEX_SQL,
    `CREATE TABLE IF NOT EXISTS note_share (
        note_id INTEGER PRIMARY KEY,
        note_uuid TEXT NOT NULL,
        user_id INTEGER,
        token TEXT NOT NULL UNIQUE,
        expires_at INTEGER,
        password TEXT,
        views INTEGER NOT NULL DEFAULT 0
    );`,
    /**
     * 笔记删除墓碑（2026-10-11，跨设备变更轮询用，schema 17）。
     *
     * 软删除与彻底删除都会把行从 notes 表上**物理删掉**（数据搬进 recycle_bin），
     * 只看 notes.updated_at 的轮询永远看不见「少了哪条」—— 墓碑就是给「删」
     * 留的一个轻量信号：只记 uuid + 时间，不含正文。过期清理由
     * cleanupExpiredRows 按回收站保留期一并做（见 recycle.ts）。
     */
    `CREATE TABLE IF NOT EXISTS note_tombstone (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        note_uuid TEXT NOT NULL,
        deleted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );`,
    `CREATE INDEX IF NOT EXISTS idx_note_tombstone_time ON note_tombstone(user_id, deleted_at);`,
    /**
     * 站点删除墓碑（2026-10-13，卡片侧增量同步用）。
     *
     * 与笔记墓碑同一个理由：删除是**物理删行**（数据搬进 recycle_bin），
     * 只看 updated_at 的轮询看不见「少了哪张卡」。墓碑只记 site_id + 时间，
     * 让其它设备的 `/api/sites/changes` 能感知到这次删除。
     */
    `CREATE TABLE IF NOT EXISTS site_tombstone (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        site_id INTEGER NOT NULL,
        deleted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );`,
    `CREATE INDEX IF NOT EXISTS idx_site_tombstone_time ON site_tombstone(user_id, deleted_at);`,
];

/**
 * 限速桶表（C1，schema 29）：**一个桶一行**，取代 configs 里那十份
 * `auth.*Guard` 的大 JSON。
 *
 * 为什么换存储（不是洁癖，是热路径的代价）：旧格式把**所有来源**的计数塞在
 * 同一条 configs 记录里（`{version:2, buckets:{<ip>:{count,until,seen}}}`，
 * 上限 2000 桶 ≈ 220 KB）。每次「输错一次密码」都要
 * 「读 220 KB → 全量 JSON.parse → 改一个桶 → 排序裁剪 → serialize → compareAndSet 写回 220 KB」，
 * 并发时 CAS 失败还要把这一整套重跑（最多 3 次）。而这一切只为改一个整数。
 *
 * 改成一桶一行之后：一次失败尝试 = 一条 upsert（`count = count + 1`）+ 需要锁定时
 * 一条 UPDATE。读写量从「与桶数成正比」变成「与桶数无关」，JSON 序列化整条消失，
 * 并发递增交给 SQL 自己（`count = count + 1` 是原子的）。
 *
 * ⚠️ **三件被明确否决的事**（别改回去）：
 *   1. **双写**（新表 + 旧 JSON 各写一份）：限速器就有了两个真源，两份计数各自漂移，
 *      最终谁都锁不住人。安全模块不容忍双真源。
 *   2. **惰性读**（新表里没有就回查旧 JSON）：「表里没这个 IP」正是新 IP 的**常态**，
 *      回查等于把收益吃掉一半，还多了一次必然落空的读。
 *   3. **迁移时顺手删旧键**：那就没有回滚退路了。旧键一律**保留不动**（见
 *      迁移步骤 `rate-limit-bucket-rows`），要回退到旧版本直接就能用。
 *
 * 也不进导出 / 备份 / 分享产物：它不在 configs 里，transfer.ts 根本看不到它
 * （`grep -n "rate_limit_bucket" src/API/methods/transfer.ts` 必须 0 命中）。
 */
export const RATE_LIMIT_BUCKET_TABLE_SQL = `CREATE TABLE IF NOT EXISTS rate_limit_bucket (
    bucket_key TEXT    NOT NULL,
    bucket     TEXT    NOT NULL,
    count      INTEGER NOT NULL DEFAULT 0,
    until      INTEGER NOT NULL DEFAULT 0,
    seen       INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket_key, bucket)
);`;

/**
 * 限速桶的两条索引。
 *
 *  · `(bucket_key, seen)`：主键之外的唯一大范围操作是「裁掉太久没动静的桶」，
 *    以及「桶太多时丢掉最久没动静的那批」，两者都按 `(本次是哪把锁, seen)` 排序；
 *  · `(until)`：`until > now` 是「这个桶还在锁定期」的唯一判据，裁剪必须能
 *    便宜地跳过它 —— **锁定中的桶永远不许被裁掉**（否则等着解锁的人被裁了就等于解锁）。
 */
export const RATE_LIMIT_BUCKET_INDEX_STATEMENTS = [
    `CREATE INDEX IF NOT EXISTS idx_rate_limit_bucket_seen ON rate_limit_bucket(bucket_key, seen);`,
    `CREATE INDEX IF NOT EXISTS idx_rate_limit_bucket_locked ON rate_limit_bucket(until);`,
];

// 建表 SQL（幂等）
export const CREATE_STATEMENTS = [
    // 分享表也进基础迁移batch，避免部署中的分步迁移漏建但版本已更新。
    `CREATE TABLE IF NOT EXISTS note_share (note_id INTEGER PRIMARY KEY, note_uuid TEXT NOT NULL, user_id INTEGER, token TEXT NOT NULL UNIQUE, expires_at INTEGER, password TEXT, views INTEGER NOT NULL DEFAULT 0);`,
    // 保证表结构存在（新建的 D1 库即使没访问过 /api/init 也能直接用）
    `CREATE TABLE IF NOT EXISTS groups (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, order_num INTEGER NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`,
    `CREATE TABLE IF NOT EXISTS sites (id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, icon TEXT, description TEXT, notes TEXT, username TEXT, password TEXT, order_num INTEGER NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE);`,
    `CREATE TABLE IF NOT EXISTS configs (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`,
    // 审计日志：登录、改密、重置、删除站点、改备份配置等关键动作留痕，事后能溯源。
    // 不返回给前端、不进备份（不属于 configs 表）。
    `CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, actor TEXT, ip TEXT, detail TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`,
    // 账号表：从「单管理员」升级为「多账号」。
    // 首个账号（owner）就是升级前那套 configs 里的管理员，历史数据全部挂在它名下，
    // 老部署升上来不会「数据凭空消失」。
    // recovery_public_key 在新库里直接建出来：老库由 migrateOwnerColumns / migrateRecoveryKeyToOwner 补，
    // 但「全新库 + 首次登录才建 owner」这条路径上，owner 不存在时补列步骤会整段跳过，
    // 结果 users 表永远缺这一列（2026-12-08 结构自检实测抓到）。
    `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', recovery_public_key TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`,
    // 邀请码：已登录用户生成，新用户注册时用掉。时间戳一律存秒，避免 SQLite 时区歧义。
    `CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, created_by INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_by INTEGER, used_at INTEGER);`,
    // 每账号一份的配置（WebDAV 备份凭据等）。与 configs 分开存：
    // configs 是全站共享的（标题、背景），塞进去就会被别的账号看到。
    `CREATE TABLE IF NOT EXISTS user_configs (user_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (user_id, key));`,
    // 令牌黑名单（退出登录 = 服务端可吊销）。
    // 以前是 configs 里一个 JSON 字符串：两个请求并发登出会互相覆盖（后写的把前一个
    // jti 抹掉，那张令牌就又活了），而且每次校验都要把整份 JSON 读出来解析。
    // 改成一行一条之后插入到 key 冲突时覆盖是幂等的，查也是走主键的单行查询。
    `CREATE TABLE IF NOT EXISTS token_blacklist (jti TEXT PRIMARY KEY, exp INTEGER NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`,
    // 记事本：全局的笔记列表，跟账号走（user_id + scopeSql 复用 sites 那套隔离）。
    //
    // 与 sites.notes（每个站点一条、跟着卡片生灭）是两回事，两者并存。
    //   - uuid：跨设备/跨导入识别同一条笔记。**合并导入靠它去重** ——
    //     没有它就只能按「标题+内容」硬比，用户改过一次的笔记会被当成两条。
    //   - site_id：可选，只是个可空引用，**故意不建外键** —— 卡片删了，笔记要留下来
    //     （这正是笔记独立于卡片的意义）。UI 上显示成「站点已删除」而已。
    //   - content 存 **Markdown 源码**，不是 HTML。
    //   - folder_id 可空：NULL = 未归类（阶段三的「未归类」视图就是靠它筛出来的）。
    //     刻意不建外键 —— 文件夹删了，笔记要留下来而不是连带消失，
    //     删文件夹时只把笔记的 folder_id 置空即可。
    `CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        uuid TEXT,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0,
        order_num INTEGER NOT NULL DEFAULT 0,
        site_id INTEGER,
        archived INTEGER NOT NULL DEFAULT 0,
        folder_id INTEGER,
        -- 收藏（与置顶 pinned 分离：置顶管排序、收藏管筛选）
        starred INTEGER NOT NULL DEFAULT 0,
        -- 乐观并发版本号：每次写入 +1，客户端保存时带上「我改的是哪一版」
        rev INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );`,
    // 笔记文件夹：与分组/站点那套同一套路 —— 按账号隔离（user_id + scopeSql）。
    // 与 groups 的区别是它只装笔记，不装书签卡片，两边刻意不复用同一张表。
    NOTE_FOLDER_TABLE_SQL,
    // 笔记标签：多对多。所以只有标签本体一张表，关联关系在下面那张。
    // 存 color 只是给 UI 上色用（存色值而不是枚举 —— 以后想换调色板不用改数据）。
    NOTE_TAG_TABLE_SQL,
    // 笔记 ↔ 标签的关联表。
    // 主键选 (note_id, tag_id) 而不是 id：插入时天然幂等，同一条笔记重复打同一个标签
    // 不会插出两行（离线队列重放时这个特性特别省事，不用先查再判）。
    NOTE_TAG_LINK_TABLE_SQL,
    // 回收站：站点 / 分组删除不再硬删，先原样搬到这里，给「删错了」留后悔药。
    // data 存原始行（站点含密文密码，不解密，避免落回明文）；owner_user_id 做按账号隔离。
    `CREATE TABLE IF NOT EXISTS recycle_bin (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        owner_user_id INTEGER,
        data TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        expires_at INTEGER
    );`,
    // 登录会话：一台设备一行（jti = 那张令牌的编号），用来做「只踢某一台设备」。
    // 没启用鉴权的部署（guest 令牌）uid 为 NULL —— 那种场景下整站就一个人，
    // 也就没有「踢别人」的需求，记下来只为界面上能看到自己登过哪几台。
    `CREATE TABLE IF NOT EXISTS user_sessions (
        jti TEXT PRIMARY KEY,
        user_id INTEGER,
        user_agent TEXT,
        ip TEXT,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        -- 客户端持久设备 ID（utils/deviceId.ts）。判「是不是同一台设备」只认它，
        -- 归一化 UA 会把另一台 Windows+Chrome 误判成同一台 → 互踢下线（2026-10-22 修）。
        -- 老库这一列由 migrateSessionDeviceColumn 补，允许 NULL。
        device_id TEXT
    );`,
    // 幂等键：离线队列重放 / 网络超时重试时，客户端给每次「意图」发一个不重复的 ID，
    // 服务端据此认出「这一条其实已经执行过了」，直接把上次的响应回放回去，
    // 而不是再建一个重复站点。
    //
    // 为什么单独建表而不是塞 configs：
    //   - configs 会进备份文件，这些临时回放记录混进去只会让备份变脏；
    //   - configs 的写入要过所有者门控，普通账号记不了自己的幂等状态；
    //   - 主键 (scope, op_id) 天然是「抢占位」的语义 —— 两个并发请求同时 INSERT，
    //     只有一个成功，另一个立刻知道自己来晚了，不用读改写。
    // scope 里带账号 id 与操作类型，所以不同账号、不同端点之间不会互相撞。
    `CREATE TABLE IF NOT EXISTS idempotency_keys (
        scope TEXT NOT NULL,
        op_id TEXT NOT NULL,
        user_id INTEGER,
        state TEXT NOT NULL,
        status INTEGER,
        body TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (scope, op_id)
    );`,
    // 站点语义向量：AI 语义搜索用（「搜描述里没写的东西」）。
    //
    // 为什么不用 Vectorize：现在这个站的量级是几十条，把向量存 D1、查询时在 Worker 内存里
    // 算余弦相似度就够了，不引新绑定（绑定要在 wrangler.jsonc 里声明，账号没开通会直接
    // 让部署失败），也不给冷启动加一次远程查询。上千条再迁到向量库不迟 —— 那时换掉
    // 读写这两处即可，接口不变。
    //
    // vec 存 JSON 数组（不是 BLOB）：D1 里 BLOB 读写要转成 Uint8Array 再回来，
    // 而这里的数据量是几十条、每行几 KB，JSON 更好调试也更好迁移。
    // model 记下来是为了「换了嵌入模型就把旧向量作废」——不同模型的向量不能互相比较。
    `CREATE TABLE IF NOT EXISTS site_embeddings (
        site_id INTEGER PRIMARY KEY,
        model TEXT NOT NULL,
        dim INTEGER NOT NULL,
        vec TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );`,
    // 限速桶（schema 29）：一桶一行，见上面 RATE_LIMIT_BUCKET_TABLE_SQL 的说明。
    // ⚠️ 放在这个 batch 里只对**全新库**有效 —— 已部署实例的 `core-tables` 步骤
    // 早就在 schema.steps 里了，不会再跑，所以迁移步骤 `rate-limit-bucket-rows`
    // 里必须**再显式建一次**（与 vault / attachments 那几个新表同一个坑）。
    RATE_LIMIT_BUCKET_TABLE_SQL,
];

/**
 * 索引（幂等）。
 *
 * 建这几条是因为：groups / sites 的每个查询都会被 scopeSql() 追加 `user_id = ?` 做账号隔离，
 * 而 D1 里这两列没有索引，于是任何一次列表查询都是全表扫；定时清理同理 —— audit_log /
 * recycle_bin / token_blacklist / invites 都是按时间范围 DELETE，没有索引就整表扫一遍。
 * 审计日志是唯一会持续膨胀的表（每次写操作都留痕），扫的代价随使用时间线性增长。
 *
 * 注意：必须等所有「补列」迁移跑完才能建索引 —— groups / sites 的 user_id 是
 * migrateOwnerColumns() 用 ALTER 加出来的，在它之前建会因列不存在直接报错。
 * 所以这里单独成一个步骤，排在 runMigrations 的最后。
 */
export const INDEX_STATEMENTS = [
    // 按分组取站点（最频繁的查询路径）
    `CREATE INDEX IF NOT EXISTS idx_sites_group_id ON sites(group_id);`,
    // 账号隔离：SELECT ... FROM sites WHERE user_id = ?
    `CREATE INDEX IF NOT EXISTS idx_sites_user_id ON sites(user_id);`,
    // 带账号的按分组取站点（getSites(groupId) 在多账号下是 user_id + group_id
    // 双条件；两个单列索引要回表二次过滤，复合索引一步到位）
    `CREATE INDEX IF NOT EXISTS idx_sites_user_group ON sites(user_id, group_id);`,
    `CREATE INDEX IF NOT EXISTS idx_groups_user_id ON groups(user_id);`,
    // 回收站：按账号列清单（ORDER BY id DESC）+ 定时清理按时间删
    `CREATE INDEX IF NOT EXISTS idx_recycle_bin_owner ON recycle_bin(owner_user_id);`,
    `CREATE INDEX IF NOT EXISTS idx_recycle_bin_deleted_at ON recycle_bin(deleted_at);`,
    // 记事本：列清单（pinned DESC, order_num）+ 合并导入按 uuid 找
    // 不写 `pinned DESC`：SQLite 的索引本来就能反向扫描满足 DESC 排序，
    // 写上去只会让「按列名解析索引」的校验工具误判（把 "pinned DESC" 当成一个列名）。
    `CREATE INDEX IF NOT EXISTS idx_notes_user ON notes(user_id, pinned, order_num);`,
    // 列表排序全覆盖（2026-10-17 性能排查）：listNotes 的真实排序是
    // `ORDER BY pinned DESC, order_num, id`，旧索引差 id 一列 —— 万条级每次列表
    // 都要 `USE TEMP B-TREE FOR LAST 2 TERMS OF ORDER BY`（EXPLAIN 实测）。
    // 补上 id 尾列后整个排序都能走索引序，免去临时 B 树。旧索引保留不删（保守）。
    `CREATE INDEX IF NOT EXISTS idx_notes_user_order ON notes(user_id, pinned, order_num, id);`,
    // 笔记变更轮询（2026-10-26，性能）：notes/changes 每 2 分钟一次
    // `SELECT COUNT(*) FROM notes WHERE updated_at >= ?1 AND user_id IS ?2`
    // （见 notesBackup.ts）。上面那两条都带前导的等值/排序列（pinned、archived、folder_id），
    // 顶不上「按 updated_at 做范围扫」这个形状 —— 于是那个 COUNT 每次都把该用户
    // 的**全部**笔记扫一遍。补一条纯 (user_id, updated_at) 让它走索引范围。
    `CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes(user_id, updated_at);`,
    `CREATE INDEX IF NOT EXISTS idx_notes_archived ON notes(user_id, archived, updated_at);`,
    `CREATE INDEX IF NOT EXISTS idx_notes_uuid ON notes(user_id, uuid);`,
    // 文件夹视图：WHERE folder_id = ? ORDER BY updated_at，两个条件都得能走索引
    `CREATE INDEX IF NOT EXISTS idx_notes_folder ON notes(user_id, folder_id, updated_at);`,
    // 站点↔笔记绑定（#477）：站点侧取「绑定的那篇笔记」是按 site_id 反查
    // （见 data.ts 的 SITE_SELECT_WITH_NOTE）。没有这条索引时那两个相关子查询
    // 会退化成「每张卡片一次笔记全表扫」—— 卡片一多，首页就跟着慢。
    `CREATE INDEX IF NOT EXISTS idx_notes_site ON notes(site_id);`,
    // 站点↔笔记的「最近更新」探测（2026-10-26，性能）：data.ts 的站点列表要按
    // `WHERE site_id = ? ... ORDER BY updated_at DESC, id DESC LIMIT 1` 取绑定的那篇笔记。
    // 只有 (site_id) 的话，每条命中都要再排序一次（200 张卡 = 200 次排序）。
    // 补上后两列就能直接按索引序取第一条，排序全省。
    // ⚠️ 旧的 idx_notes_site 保留不删：还有别处只按 site_id 反查、不需要排序，
    //   留着那条单列索引对它们更省（索引越窄，一次探测读的页越少）。
    `CREATE INDEX IF NOT EXISTS idx_notes_site_recent ON notes(site_id, updated_at DESC, id DESC);`,
    // 文件夹 / 标签清单：列表查询都带 user_id 过滤
    `CREATE INDEX IF NOT EXISTS idx_note_folder_user ON note_folder(user_id, order_num);`,
    `CREATE INDEX IF NOT EXISTS idx_note_tag_user ON note_tag(user_id, name);`,
    // 标签视图：按标签筛笔记时，从关联表按 tag_id 出发找 note_id
    `CREATE INDEX IF NOT EXISTS idx_note_note_tag_tag ON note_note_tag(tag_id, note_id);`,
    `CREATE INDEX IF NOT EXISTS idx_note_note_tag_note ON note_note_tag(note_id, tag_id);`,
    // 定时清理：审计日志 / 令牌黑名单 / 邀请码都按过期时间整批删
    `CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at);`,
    `CREATE INDEX IF NOT EXISTS idx_token_blacklist_exp ON token_blacklist(exp);`,
    `CREATE INDEX IF NOT EXISTS idx_invites_expires_at ON invites(expires_at);`,
    // 登录会话：按账号列清单 + 按过期时间清理
    `CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);`,
    `CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at);`,
    // 幂等记录按过期时间整批清（跟其它临时表一个套路）
    `CREATE INDEX IF NOT EXISTS idx_idempotency_expires_at ON idempotency_keys(expires_at);`,
    // 限速桶（schema 29）：裁桶按 (哪把锁, seen) 排序；锁定判断按 until。
    // 同样只对全新库有效，老库由迁移步骤 `rate-limit-bucket-rows` 显式建。
    ...RATE_LIMIT_BUCKET_INDEX_STATEMENTS,
];

// 还原时的兜底字段：只在读不到表结构（pragma 不可用）时才用，
// 正常情况下按回收站里那份原始行的列来插，避免写死清单跟表结构脱节。
export const SITE_RESTORE_COLUMNS = [
    "id", "group_id", "name", "url", "icon", "description", "notes",
    "username", "password", "order_num", "created_at", "updated_at", "user_id",
];

export const GROUP_RESTORE_COLUMNS = [
    "id", "name", "order_num", "created_at", "updated_at", "user_id",
];

// 数据库迁移只需在每个 Worker isolate 中执行一次。
// 注意：NavigationAPI 是每个请求 new 出来的，实例字段无法跨请求复用，
// 之前迁移挂在实例上导致「每个请求都跑一遍 DDL」，这是接口变慢的主因，所以缓存放在模块作用域。
// 包一层对象是为了让别的文件也能读写（模块级的 let 没法从外部赋值）。
export const migrationState: {
    promise: Promise<void> | null;
    /**
     * 「这套库结构是否已经确认迁移过一遍」—— 迁移的**结论**，模块级。
     *
     * ⚠️ 为什么必须是模块级（2026-11-04，审查报告 R07）：迁移每个 isolate 只跑一次
     * （promise 缓存），而 NavigationAPI 是**每个请求 new 一个**。结论原先存在实例
     * 字段 `dbReady` 上，于是冷启动后的**第二个请求起恒为 false** ——
     * accounts.ts 里「还没就绪才 fail-open」那条豁免在稳态下**永远成立**，
     * 等于任何一次账号状态查询异常都被当成「首次建表」放行，
     * 「停用 / 清除的账号靠旧令牌继续过审」那道闸门从来没关上过。
     * 与 ftsReady 同级放，才是「这套库探测过一次，之后所有请求都照这个结论来」。
     *
     * 写入点只有两个：migrateIfNeeded 的快路径与 runMigrations 的收尾
     * （都同时写实例标记，见 navigationApi.ts 的 dbReady）。
     */
    ready: boolean;
    /**
     * 全文检索（FTS5 虚拟表 notes_fts）是否可用。
     *
     * ⚠️ 为什么是**模块级**而不是实例级：迁移只在每个 isolate 的**第一个**请求里
     * 真正跑一次（promise 缓存），而 NavigationAPI 是**每个请求 new 一个**。
     * 放在实例上（2026-10-15 之前就是）的结果是：只有冷启动后第一个请求知道
     * FTS 可用，之后所有请求的 notesFtsReady 都是初始值 false ——
     * 搜索静默退化成 LIKE 全表扫（没有 bm25 相关度排序，笔记多了还慢），
     * 而控制台一声不响，只能从响应里的 mode 字段看出来。
     * 与 promise 同级放，才是「这套库结构探测过一次，大家都照这个结果来」。
     */
    ftsReady: boolean;
} = { promise: null, ready: false, ftsReady: false };

/**
 * 「这次查询失败是不是因为结构还没建好」——缺表 / 缺列 / 缺函数这类**可自愈**错误的判据。
 *
 * 为什么需要它（2026-11-04，R07）：`getAccountSessionState` 的异常分支原来只按
 * 「迁移跑没跑过」二选一，把「超时 / 连接抖动 / SQL 写错」也当成了「首次建表」。
 * 现在那道豁免只认缺表类错误 —— 别的错误重跑迁移也没用，重试只会白打两次库。
 *
 * 覆盖的文案（按引擎）：
 *   · SQLite / D1 / node:sqlite：`no such table: users`、`no such column: status`、
 *     `no such function: json_extract`、`no such index: idx_x`
 *   · Postgres 系（自托管换库时的形状）：`relation "users" does not exist`
 * 只做大小写无关的子串匹配，不解析错误码：D1 把这些都包在 `D1_ERROR: …: SQLITE_ERROR`
 * 里，没有稳定的 code 可认。
 */
const MISSING_SCHEMA_PATTERNS: readonly RegExp[] = [
    /no such table/i,
    /no such column/i,
    /no such function/i,
    /no such index/i,
    /does not exist/i,
];

/** 错误消息取原文（非 Error 的抛出物也兜住） */
export function errorMessageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * 是否是「结构还没建好」类错误。只用于**是否值得补跑一次迁移**的判定，
 * 不做安全判定 —— 判错了方向也只是多打两次库（结论仍由重试结果决定）。
 */
export function isMissingSchemaError(error: unknown): boolean {
    const message = errorMessageOf(error);
    return MISSING_SCHEMA_PATTERNS.some(pattern => pattern.test(message));
}

/**
 * 仅供测试：清掉迁移缓存。
 * 生产环境每个 isolate 只应迁移一次（缓存是有意为之），但测试里每个用例都要换一套
 * 全新的内存数据库，不重置的话第二个用例起就永远跑不到建表 / 迁移逻辑。
 *
 * ⚠️ ftsReady / ready **也要一起清**：它们是模块级的，否则上一个用例探到「可用」
 * 会把结果带给下一个用例，断言变成看运气（ready 更甚：它决定鉴权的 fail-open /
 * fail-closed 取向，漏清等于让「未就绪」的用例拿到「已就绪」）。
 */
export function resetMigrationCacheForTests(): void {
    migrationState.promise = null;
    migrationState.ready = false;
    migrationState.ftsReady = false;
}

// 邀请码取自「去掉易混字符」的字母表：没有 0/O、1/I，口头转述也不容易错。
const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomInviteCode(length = 8): string {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    return Array.from(bytes)
        .map(byte => INVITE_ALPHABET[byte % INVITE_ALPHABET.length])
        .join("");
}

/** 去掉每个站点的账号密码，其它字段原样保留 */
export function stripSiteCredentials(sites: Site[]): Site[] {
    return sites.map(site => ({ ...site, username: "", password: "" }));
}

/** 备份文件里的本机偏好做一次清洗：只保留数字 id 和字符串标签，脏数据直接丢掉 */
export function sanitizeLocalPrefs(input: LocalPrefsBackup): LocalPrefsBackup {
    const starred = Array.isArray(input.starred)
        ? Array.from(new Set(input.starred.filter(id => typeof id === "number" && Number.isFinite(id))))
        : [];

    const tags: Record<string, string[]> = {};
    if (input.tags && typeof input.tags === "object") {
        for (const [siteId, list] of Object.entries(input.tags)) {
            if (!Array.isArray(list)) continue;
            const clean = Array.from(
                new Set(list.filter(t => typeof t === "string" && t.trim().length > 0).map(t => t.trim()))
            );
            if (clean.length > 0) tags[String(siteId)] = clean;
        }
    }

    return { starred, tags };
}

/**
 * 清洗导入备份里的图标 URL：只放行 http(s) / data:image / 相对路径。
 *
 * ⚠️ 判定方式必须是**白名单**，不能是「列几个坏协议」。原来这里写的是
 * `/^(javascript|vbscript|file|data:text\/html)/i` —— 前缀黑名单，两个毛病：
 *   1. 不剥控制字符，`"java\nscript:alert(1)"` 匹配不上前缀，原样放过；
 *   2. 与 `utils/url.ts` 的 `normalizeUrl`（`ALLOWED_PROTOCOLS = {http:, https:}`）
 *      是**两套口径**：同一个仓库里「什么算危险协议」有两个答案，以后往放行面里
 *      加东西时没人会想起另一处还有一份。
 * 现在统一成：剥控制字符 → data: 走图片正向白名单 → 有协议的交给 normalizeUrl
 * → 没协议的（相对路径 / 裸域名）原样保留。
 *
 * 风险说明（别把这条当成高危漏洞）：图标只作 `<img src>` 渲染，`javascript:`
 * 在 img 上不执行、svg 在 img 里也是非脚本上下文。这条修的是**口径分裂**，
 * 不是可执行注入。
 */
export function sanitizeIconUrl(icon: string): string {
    // 控制字符先剥掉（与 normalizeUrl 的第一步同源）：浏览器解析 URL 时会吃掉它们，
    // 而按前缀匹配的黑名单不会。
    // eslint-disable-next-line no-control-regex -- 这里的控制字符就是要被清掉的目标，不是误写
    const v = (icon || "").replace(/[\u0000-\u0020\u007f]/g, "").trim();
    if (!v) return "";

    // data: 只放行**图片**形态（正向白名单）。`data:text/html`、`data:application/*`
    // 一律丢弃 —— 以前是「除了 text/html 都放行」，等于把整类 data URL 当安全。
    if (/^data:/i.test(v)) {
        return /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon)[;,]/.test(v)
            ? v
            : "";
    }

    // 没有协议的（`/api/icon?…`、`icons/a.png`、裸域名）原样保留：
    // 这里刻意**不做**「补 https://」的规范化 —— 那会把手写的 `icons/a.png`
    // 变成 `https://icons/a.png`，把老的相对路径图标全部弄坏。
    if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) return v;

    // 有协议的，交给与站点链接同一套白名单（只认 http / https）
    return normalizeUrl(v).ok ? v : "";
}

/**
 * 墓碑时间戳：**必须带毫秒**。
 *
 * CURRENT_TIMESTAMP 只到秒，同一秒里连删两张卡时游标分不出先后 ——
 * 表现为「第二次删除的墓碑被上一次的游标挡住」。
 *
 * 放在这里是因为删除卡片的地方不止一处（单张删除、批量删除、覆盖导入的清理），
 * 三处必须用同一把尺子，否则墓碑的先后就对不上了。
 */
export function tombstoneStamp(): string {
    // 3.3 同源化（2026-10-22）：格式定义搬到 utils/sqlTime，别处不再手写
    return sqlNowMs();
}
