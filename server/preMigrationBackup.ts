// server/preMigrationBackup.ts
//
// 自托管升级前的最后一道数据保护：**先快照，再迁移**。
//
// 为什么必须有：
//   - `src/API/methods/migration.ts` 的步骤里有多处「DDL 已存在就忽略」的兜底；
//     真错误（磁盘满 / 只读库 / 语法错）如果被吞掉，`runMigrations` 仍可能把步骤
//     记成完成并写入新的 schema.version。迁移后的 `verifySchema()` 能挡住版本推进，
//     但如果结构已经被改了一半，用户还是需要一份迁移前的完整库来恢复。
//   - 现有 `scripts/backup-sqlite.mjs` 是 cron/手工工具，不参与启动流程；
//     不能假设用户一定配了定时任务。
//
// 做法：
//   1. 用 `VACUUM INTO` 生成一致快照（WAL 下直接 cp 主文件会丢未 checkpoint 的数据）；
//   2. 对快照跑 `PRAGMA integrity_check`，不是 `ok` 就拒绝启动；
//   3. 只保留最近 N 份 `pre-migrate-*.db`，不碰用户自己的备份文件。
//
// 失败语义：**默认拒绝启动**。迁移前没有可用快照时继续迁移，等于把用户数据
// 押在一次 DDL 上；需要强行跳过时显式设 `NAVIHIVE_MIGRATION_SNAPSHOT=0`。

import { DatabaseSync } from "node:sqlite";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

export interface SnapshotResult {
    created: boolean;
    /** 快照文件路径（created=false 时为空） */
    path?: string;
    /** 没建快照的原因（库不存在 / 全新空库 / 版本已是最新） */
    reason?: string;
    /** 快照里的表数量，用于日志确认不是空文件 */
    tables?: number;
    /** 清理掉的旧快照数量 */
    pruned?: number;
}

export interface SnapshotOptions {
    dbFile: string;
    /** 当前库里的 schema.version；null = 读不到 / 全新库 */
    fromVersion: string | null;
    /** 即将迁移到的目标版本，只用于日志与文件名 */
    toVersion: string;
    /** 快照目录；默认与数据库同目录（与 scripts/backup-sqlite.mjs 一致） */
    backupDir?: string;
    /** 保留份数，默认 3 */
    keep?: number;
    now?: Date;
}

/** 只允许删自己建的快照，绝不碰用户手工备份 */
const PRE_MIGRATE_RE = /^navihive-pre-migrate-.+\.db$/;

/** SQLite 字符串字面量转义：单引号翻倍 */
function sqlLiteral(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

function safeStamp(date: Date): string {
    return date.toISOString().replace(/[:.]/g, "-");
}

function safeVersion(version: string | null): string {
    const raw = (version || "unknown").trim();
    return raw.replace(/[^0-9A-Za-z._+-]/g, "_").slice(0, 80) || "unknown";
}

/**
 * 读当前库的 schema.version。
 * 库不存在 / 还没有 configs 表 / 读失败 → null（调用方据此决定是否快照）。
 */
export function readSchemaVersionFromFile(dbFile: string): string | null {
    if (!existsSync(dbFile)) return null;
    let db: DatabaseSync | null = null;
    try {
        db = new DatabaseSync(dbFile, { readOnly: true });
        const hasConfigs = db
            .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'configs'")
            .get() as { ok?: number } | undefined;
        if (!hasConfigs?.ok) return null;
        const row = db
            .prepare("SELECT value FROM configs WHERE key = 'schema.version'")
            .get() as { value?: string } | undefined;
        return typeof row?.value === "string" && row.value ? row.value : null;
    } catch {
        return null;
    } finally {
        db?.close();
    }
}

/** 清理旧的 pre-migrate 快照，只保留最近 keep 份 */
export async function prunePreMigrationSnapshots(dir: string, keep = 3): Promise<number> {
    let entries: string[];
    try {
        entries = await readdir(dir);
    } catch {
        return 0;
    }
    const candidates: { file: string; at: number }[] = [];
    for (const file of entries) {
        if (!PRE_MIGRATE_RE.test(file)) continue;
        try {
            const info = await stat(path.join(dir, file));
            if (info.isFile()) candidates.push({ file, at: info.mtimeMs });
        } catch {
            // 单个文件 stat 失败不影响其它文件
        }
    }
    if (candidates.length <= keep) return 0;
    candidates.sort((a, b) => b.at - a.at);
    let pruned = 0;
    for (const { file } of candidates.slice(keep)) {
        try {
            await unlink(path.join(dir, file));
            pruned += 1;
        } catch {
            // 清理失败不阻断启动；下次再试
        }
    }
    return pruned;
}

/**
 * 迁移前快照。调用方应在版本不一致时调用；版本一致时跳过（避免每次启动都备份）。
 */
export async function snapshotBeforeMigration(options: SnapshotOptions): Promise<SnapshotResult> {
    const { dbFile, fromVersion, toVersion } = options;
    const keep = Math.max(1, Math.floor(options.keep ?? 3));
    const now = options.now ?? new Date();
    const dir = options.backupDir || path.dirname(path.resolve(dbFile));

    if (!existsSync(dbFile)) {
        return { created: false, reason: "数据库文件不存在（全新部署）" };
    }

    await mkdir(dir, { recursive: true });
    const target = path.join(
        dir,
        `navihive-pre-migrate-${safeVersion(fromVersion)}-${safeStamp(now)}.db`
    );

    // VACUUM INTO 要求目标不存在；时间戳到毫秒，正常不会撞，但防御一下
    if (existsSync(target)) {
        return { created: false, reason: `同名快照已存在：${path.basename(target)}` };
    }

    // 源连接用读写模式：VACUUM INTO 需要在源库上拿读事务并写目标文件；
    // readOnly 在部分 SQLite 版本上会拒绝 VACUUM。
    const source = new DatabaseSync(dbFile);
    try {
        // 全新空库（还没建任何表）不需要快照，迁移会从零建起
        const tableCount = source
            .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'")
            .get() as { n?: number } | undefined;
        if (Number(tableCount?.n ?? 0) === 0) {
            return { created: false, reason: "空库，无需迁移快照" };
        }
        source.exec(`VACUUM INTO ${sqlLiteral(target)}`);
    } catch (error) {
        throw new Error(
            `迁移前快照失败（${path.basename(target)}）：${error instanceof Error ? error.message : String(error)}`,
            { cause: error }
        );
    } finally {
        try {
            source.close();
        } catch {
            // 已关闭
        }
    }

    // 校验快照：integrity_check + 表数量，避免「备到一个空文件/半截文件」
    let tables: number;
    const check = new DatabaseSync(target, { readOnly: true });
    try {
        const integrity = check.prepare("PRAGMA integrity_check").get() as
            | { integrity_check?: string }
            | undefined;
        if (integrity?.integrity_check !== "ok") {
            throw new Error(
                `迁移前快照完整性校验失败：${integrity?.integrity_check || "unknown"}`
            );
        }
        const count = check
            .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'")
            .get() as { n?: number } | undefined;
        tables = Number(count?.n ?? 0);
        if (tables <= 0) throw new Error("迁移前快照里没有任何表（疑似空库）");
    } finally {
        check.close();
    }

    const pruned = await prunePreMigrationSnapshots(dir, keep);
    console.log(
        `[migration] 已创建迁移前快照：${target}（${fromVersion ?? "unknown"} → ${toVersion}，${tables} 张表，清理旧快照 ${pruned} 份）`
    );
    return { created: true, path: target, tables, pruned };
}
