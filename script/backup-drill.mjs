// script/backup-drill.mjs
// 备份恢复演练：把一份备份**复制到临时目录**再打开，验证它真的能读、结构真的完整。
//
// 为什么不能只信 `backup-sqlite.mjs` 的「备完时 integrity_check」：
//   - 备份文件可能在传输/落盘/加密环节损坏；
//   - schema 升级后旧备份可能读不出来；
//   - 只有「另开一份副本、按只读方式查关键表」才接近真实恢复。
//
// 用法：
//   node script/backup-drill.mjs                 # 自动找数据库同目录下最新的 navihive-*.db
//   node script/backup-drill.mjs --dir /backup   # 指定备份目录
//   node script/backup-drill.mjs --file /backup/navihive-2026-12-08.db
//   node script/backup-drill.mjs --expect-notes 42
//
// 退出码：0 = 通过；1 = 找不到备份 / 完整性失败 / 关键表缺失。

import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

function arg(name, fallback = "") {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] || fallback : fallback;
}

const DB_FILE = process.env.NAVIHIVE_DB || "./data/navihive.db";
const FILE = arg("file");
const DIR = arg("dir") || path.dirname(path.resolve(DB_FILE));
const EXPECT_NOTES = Number(arg("expect-notes", "-1"));

function findLatestBackup(dir) {
    if (!existsSync(dir)) return null;
    const live = path.basename(path.resolve(DB_FILE));
    const candidates = readdirSync(dir)
        .filter(name => name.endsWith(".db") && name !== live)
        .map(name => path.join(dir, name))
        .filter(file => {
            try {
                return statSync(file).isFile();
            } catch {
                return false;
            }
        });
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    return candidates[0];
}

const backup = FILE ? path.resolve(FILE) : findLatestBackup(DIR);
if (!backup || !existsSync(backup)) {
    console.error(`找不到备份文件。目录：${DIR}（可用 --file 指定）`);
    process.exit(1);
}

const tempDir = mkdtempSync(path.join(tmpdir(), "navihive-drill-"));
const restored = path.join(tempDir, "restored.db");

try {
    copyFileSync(backup, restored);
    const db = new DatabaseSync(restored, { readOnly: true });
    try {
        const integrity = db.prepare("PRAGMA integrity_check").get();
        const integrityValue = integrity?.integrity_check ?? "unknown";
        if (integrityValue !== "ok") {
            throw new Error(`integrity_check 不是 ok：${integrityValue}`);
        }

        const foreignKeys = db.prepare("PRAGMA foreign_key_check").all();
        if (foreignKeys.length > 0) {
            throw new Error(`外键检查失败：${foreignKeys.length} 条`);
        }

        const tables = new Set(
            db
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
                .all()
                .map(row => row.name)
        );
        const required = ["groups", "sites", "notes", "users", "configs"];
        const missing = required.filter(table => !tables.has(table));
        if (missing.length > 0) throw new Error(`关键表缺失：${missing.join(", ")}`);

        const counts = {};
        for (const table of required) {
            const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get();
            counts[table] = Number(row?.n ?? 0);
        }

        if (EXPECT_NOTES >= 0 && counts.notes !== EXPECT_NOTES) {
            throw new Error(`notes 行数不符：期望 ${EXPECT_NOTES}，实际 ${counts.notes}`);
        }

        console.log(
            JSON.stringify(
                {
                    ok: true,
                    backup,
                    copiedTo: restored,
                    integrity: integrityValue,
                    foreignKeys: 0,
                    tables: counts,
                },
                null,
                2
            )
        );
    } finally {
        db.close();
    }
} catch (error) {
    console.error(`备份演练失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
} finally {
    // 临时副本用完就删；失败时也删，避免把坏备份留在系统临时目录
    try {
        rmSync(tempDir, { recursive: true, force: true });
    } catch {
        // 忽略
    }
}
