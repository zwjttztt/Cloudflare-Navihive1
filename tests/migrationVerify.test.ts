// tests/migrationVerify.test.ts
// 迁移后结构自检：真 SQLite 上验证「版本号一致 ≠ 结构完整」这条路径。
import { test } from "node:test";
import assert from "node:assert/strict";

import { resetMigrationCacheForTests } from "../src/API/http";
import { NavigationAPI } from "../src/API/navigationApi";
import { MigrationIncompleteError } from "../src/API/methods/migration";
import { makeRealApi, makeRealD1 } from "./helpers/realSqliteD1";

test("全量迁移后 verifySchema 通过，关键表/列都在", async () => {
    resetMigrationCacheForTests();
    const db = makeRealD1();
    const api = makeRealApi(db);
    await api.migrate();

    const check = await api.verifySchema(true);
    assert.equal(check.ok, true, check.problems.join("; "));
    assert.ok(check.checkedTables >= 10, `检查表数量偏少: ${check.checkedTables}`);
    assert.ok(check.checkedIndexes >= 10, `检查索引数量偏少: ${check.checkedIndexes}`);
    assert.ok(check.checkedColumns >= 10, `检查列数量偏少: ${check.checkedColumns}`);
});

test("全新库 + 没有 owner 也能通过结构自检（recovery_public_key 不依赖 owner）", async () => {
    resetMigrationCacheForTests();
    const db = makeRealD1();
    // 不配种子账号：ensureOwnerUser() 会返回 null，走「首次登录才建 owner」的真实路径
    const api = new NavigationAPI({
        // @ts-expect-error 测试替身
        DB: db,
        AUTH_ENABLED: "false",
        AUTH_SECRET: "test-secret",
    });
    await api.migrate();

    const check = await api.verifySchema(true);
    assert.equal(check.ok, true, check.problems.join("; "));
});

test("版本号一致但表被删：快路径强制重跑并修复", async () => {
    resetMigrationCacheForTests();
    const db = makeRealD1();
    const api = makeRealApi(db);
    await api.migrate();

    await db.exec("DROP TABLE note_revision");
    const broken = await api.verifySchema(true);
    assert.equal(broken.ok, false);
    assert.ok(
        broken.problems.some(problem => problem.includes("note_revision")),
        broken.problems.join("; ")
    );

    // 模拟下一个请求：迁移缓存已清空，版本号仍是当前版本
    resetMigrationCacheForTests();
    await api.migrate();

    const repaired = await api.verifySchema(true);
    assert.equal(repaired.ok, true, repaired.problems.join("; "));
});

test("结构修不好时抛 MigrationIncompleteError，而不是静默写版本号", async () => {
    resetMigrationCacheForTests();
    const db = makeRealD1();
    const api = makeRealApi(db);
    await api.migrate();

    // 删掉 notes_fts 不影响硬校验（FTS 是设计内降级），但删 notes 会。
    // 这里用一张迁移步骤不会重建的表：user_configs 由 core-tables 的 CREATE IF NOT EXISTS 建，
    // 下次强制重跑会回来 —— 所以改用「把表名改掉」让 CREATE IF NOT EXISTS 以为它不存在，
    // 同时保留一个同名对象挡住重建。
    await db.exec("ALTER TABLE notes RENAME TO notes_legacy");
    await db.exec("CREATE VIEW notes AS SELECT * FROM notes_legacy");

    resetMigrationCacheForTests();
    await assert.rejects(
        () => api.migrateIfNeeded(),
        (error: unknown) => {
            assert.ok(error instanceof MigrationIncompleteError, String(error));
            assert.ok(
                error.failed.some(item => item.includes("notes")),
                error.failed.join("; ")
            );
            return true;
        }
    );
});
