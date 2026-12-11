// src/API/methods/migrationSchema.ts
// 迁移后结构自检的**清单**（R-04 拆巨型文件：从 migration.ts 抽出）。
//
// 只放「必须存在哪些表 / 索引 / 列」与从 CREATE 语句抽名字的纯函数：
// 清单由 schema 语句本身派生，新增表/索引会自动进入检查；执行逻辑仍在 migration.ts。
// 与执行分离后，测试可以直接 import 清单做静态核对，不用把整个 migrationImpl 拖进来。
import {
    ATTACHMENTS_TABLE_STATEMENTS,
    CREATE_STATEMENTS,
    FOLDER_TAG_TABLE_STATEMENTS,
    INDEX_STATEMENTS,
    RATE_LIMIT_BUCKET_TABLE_SQL,
    VAULT_TABLE_STATEMENTS,
} from "./internals";

/**
 * 迁移后结构自检的结果。
 *
 * `problems` = 会阻断版本推进的硬缺失（表 / 列）；
 * `warnings` = 只影响性能、不应阻断启动的缺失（索引）。
 */
export interface SchemaVerification {
    ok: boolean;
    problems: string[];
    warnings: string[];
    checkedTables: number;
    checkedIndexes: number;
    checkedColumns: number;
}

/**
 * 从 CREATE 语句里抽对象名。只用于**自检清单**，不参与执行：
 * 语句本身仍是唯一事实来源，新增表/索引会自动进入检查。
 */
export function sqlObjectNames(statements: readonly string[], kind: "TABLE" | "INDEX"): string[] {
    const re =
        kind === "TABLE"
            ? /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([A-Za-z_][\w]*)["'`]?/gi
            : /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([A-Za-z_][\w]*)["'`]?/gi;
    const names = new Set<string>();
    for (const sql of statements) {
        for (const match of sql.matchAll(re)) {
            if (match[1]) names.add(match[1]);
        }
    }
    return [...names];
}

/**
 * 必须存在的表。
 *
 * 刻意**不包含** `notes_fts` / `notes_fts_rebuild`：FTS5 在个别环境建不出来时
 * 搜索会退回 LIKE，这是设计内的降级；把它算硬缺失会让可用的库永远卡在迁移失败。
 */
export const REQUIRED_TABLES = [
    ...sqlObjectNames(CREATE_STATEMENTS, "TABLE"),
    ...sqlObjectNames(FOLDER_TAG_TABLE_STATEMENTS, "TABLE"),
    ...sqlObjectNames(ATTACHMENTS_TABLE_STATEMENTS, "TABLE"),
    ...sqlObjectNames(VAULT_TABLE_STATEMENTS, "TABLE"),
    ...sqlObjectNames([RATE_LIMIT_BUCKET_TABLE_SQL], "TABLE"),
].filter(name => name !== "notes_fts" && name !== "notes_fts_rebuild");

/** 必须存在的索引；缺失只影响性能，进入 warnings，不阻断版本推进。 */
export const REQUIRED_INDEXES = sqlObjectNames(INDEX_STATEMENTS, "INDEX");

/**
 * 关键列。
 *
 * 只列「补列迁移 / 多账号 / 加密 / 分享 / 并发控制」这些**缺了就会 500 或串数据**的列，
 * 不追求覆盖全部业务列 —— 列清单越长，越容易因为一次无害的字段调整误报。
 */
export const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
    users: ["token_version", "last_active_at", "status", "disabled_at", "recovery_public_key"],
    user_sessions: ["device_id"],
    groups: ["user_id"],
    sites: ["user_id", "username", "password"],
    notes: ["uuid", "archived", "folder_id", "starred", "rev", "link_count"],
    note_folder: ["parent_id", "icon", "color"],
    note_share: ["password", "views"],
};
