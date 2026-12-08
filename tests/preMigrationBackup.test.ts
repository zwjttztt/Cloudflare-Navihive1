// tests/preMigrationBackup.test.ts
// 迁移前快照的判据：真的生成、真的完整、只清理自己的旧文件。
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
    prunePreMigrationSnapshots,
    readSchemaVersionFromFile,
    snapshotBeforeMigration,
} from "../server/preMigrationBackup";

function tempDb(): { dir: string; file: string } {
    const dir = mkdtempSync(path.join(tmpdir(), "navihive-premigrate-"));
    const file = path.join(dir, "navihive.db");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE groups (id INTEGER PRIMARY KEY, name TEXT)");
    db.exec("CREATE TABLE configs (key TEXT PRIMARY KEY, value TEXT)");
    db.prepare("INSERT INTO configs (key, value) VALUES (?, ?)").run("schema.version", "29");
    db.prepare("INSERT INTO groups (name) VALUES (?)").run("测试分组");
    db.close();
    return { dir, file };
}

test("读得到 schema.version；空库返回 null", () => {
    const { dir, file } = tempDb();
    try {
        assert.equal(readSchemaVersionFromFile(file), "29");
        const empty = path.join(dir, "empty.db");
        new DatabaseSync(empty).close();
        assert.equal(readSchemaVersionFromFile(empty), null);
        assert.equal(readSchemaVersionFromFile(path.join(dir, "missing.db")), null);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("迁移前快照真的生成、完整性可读、表数量正确", async () => {
    const { dir, file } = tempDb();
    try {
        const result = await snapshotBeforeMigration({
            dbFile: file,
            fromVersion: "29",
            toVersion: "30",
            backupDir: dir,
            keep: 3,
        });
        assert.equal(result.created, true);
        assert.ok(result.path && result.path.endsWith(".db"));
        assert.equal(result.tables, 2);

        const snapshot = new DatabaseSync(result.path!, { readOnly: true });
        try {
            const integrity = snapshot.prepare("PRAGMA integrity_check").get() as {
                integrity_check?: string;
            };
            assert.equal(integrity.integrity_check, "ok");
            const row = snapshot
                .prepare("SELECT value FROM configs WHERE key = 'schema.version'")
                .get() as { value?: string };
            assert.equal(row.value, "29");
            const group = snapshot.prepare("SELECT name FROM groups").get() as { name?: string };
            assert.equal(group.name, "测试分组");
        } finally {
            snapshot.close();
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("空库不生成快照（迁移会从零建起）", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "navihive-premigrate-empty-"));
    const file = path.join(dir, "empty.db");
    new DatabaseSync(file).close();
    try {
        const result = await snapshotBeforeMigration({
            dbFile: file,
            fromVersion: null,
            toVersion: "30",
            backupDir: dir,
        });
        assert.equal(result.created, false);
        assert.match(result.reason || "", /空库/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("只清理 pre-migrate 旧快照，保留最近 keep 份，不碰用户备份", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "navihive-premigrate-prune-"));
    try {
        const names = [
            "navihive-pre-migrate-27-2026-01-01T00-00-00-000Z.db",
            "navihive-pre-migrate-28-2026-01-02T00-00-00-000Z.db",
            "navihive-pre-migrate-29-2026-01-03T00-00-00-000Z.db",
            "navihive-pre-migrate-29-2026-01-04T00-00-00-000Z.db",
            "navihive-2026-01-01.db",
        ];
        for (const name of names) {
            new DatabaseSync(path.join(dir, name)).close();
        }
        const pruned = await prunePreMigrationSnapshots(dir, 2);
        assert.equal(pruned, 2);
        const left = new Set(readdirSync(dir));
        assert.equal(left.has("navihive-2026-01-01.db"), true, "用户备份不能被清理");
        assert.equal(
            [...left].filter(name => name.startsWith("navihive-pre-migrate-")).length,
            2
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
