// tests/fullImportFtsRealSql.test.ts
//
// F1 回归钉子：全站导入（importData）必须和笔记导入（importNotesData）一样，
// 同步维护 link_count 与 notes_fts。之前 transfer.ts 把这条当成「故意留空」的
// 第五阶段，用户恢复备份后双链数少算、搜索漏结果，而界面上没有任何提示。
//
// 必须用真 SQLite：FakeD1 不执行 SQL，FTS 虚拟表的 rowid 契约与 link_count
// 是否为 NULL 都测不出来。这里直接查库，不信任导入返回的计数。

import test from "node:test";
import assert from "node:assert/strict";
import { resetMigrationCacheForTests } from "../src/API/http";
import { EXPORT_VERSION, type ExportData } from "../src/API/http";
import { makeRealD1, makeRealApi } from "./helpers/realSqliteD1";

async function fresh() {
    resetMigrationCacheForTests();
    const db = makeRealD1();
    const api = makeRealApi(db);
    await api.migrate();
    api.setCurrentUser(null); // 单账号：scopeSql 返回空串，IS/=/ 语义在真引擎上说清
    assert.equal(api.notesFtsReady, true, "底座要建出 FTS5 表，否则本组用例失去意义");
    return { db, api };
}

function backupWithNotes(contents: string[]): ExportData {
    return {
        groups: [{ id: 1, name: "分组", order_num: 0 }],
        sites: [],
        configs: {},
        notes: contents.map((content, i) => ({
            id: 100 + i,
            uuid: `fts-${i}`,
            title: `笔记 ${i}`,
            content,
            updated_at: "2020-01-01T00:00:00.000Z",
            folder_id: null,
        })),
        version: EXPORT_VERSION,
        exportDate: new Date().toISOString(),
    };
}

test("全站导入：link_count 按 [[双链]] 写对，不是 NULL", async () => {
    const { db, api } = await fresh();
    await api.importData(backupWithNotes([
        "开头 [[链接一]] 和 [[链接二]]",
        "没有双链的正文",
        "忽略图片 ![[]] 但算 [[真链接]]",
    ]));

    const rows = (await db.prepare("SELECT uuid, link_count FROM notes ORDER BY uuid")
        .all<{ uuid: string; link_count: number | null }>()).results;
    assert.equal(rows.length, 3);
    const byUuid = Object.fromEntries(rows.map(r => [r.uuid, r.link_count]));
    assert.equal(byUuid["fts-0"], 2, "两条双链要算 2");
    assert.equal(byUuid["fts-1"], 0, "没有双链的应为 0，不是 NULL");
    assert.equal(byUuid["fts-2"], 1, "![[]] 是图片不是双链，只算 [[真链接]]");
});

test("全站导入：notes_fts 行数与 notes 一致，且 rowid 恒等于 notes.id", async () => {
    const { db, api } = await fresh();
    await api.importData(backupWithNotes([
        "含独特词甲醚酮的正文 [[双链]]",
        "另一条独特词壬癸辛",
    ]));

    const noteRows = (await db.prepare("SELECT id, title FROM notes ORDER BY id")
        .all<{ id: number; title: string }>()).results;
    const ftsRows = (await db.prepare("SELECT rowid, note_id, title FROM notes_fts ORDER BY rowid")
        .all<{ rowid: number; note_id: number; title: string }>()).results;
    assert.equal(ftsRows.length, noteRows.length, "FTS 行数必须与笔记数一致");
    for (let i = 0; i < noteRows.length; i++) {
        assert.equal(ftsRows[i].rowid, noteRows[i].id, "rowid 必须恒等于 notes.id");
        assert.equal(ftsRows[i].note_id, noteRows[i].id);
    }
});

test("全站导入后 FTS 真能搜到新导入的笔记（不只是表里有行）", async () => {
    const { api } = await fresh();
    await api.importData(backupWithNotes(["白桦林里的独特词戊己庚"]));

    const found = await api.searchNotes("戊己庚");
    assert.equal(found.mode, "fts", "FTS 可用时就该走 FTS，别退回全表扫");
    assert.ok(
        found.results.some(n => (n.snippet || "").includes("戊己庚") || n.title.includes("戊己庚")),
        "导入的笔记必须能被全文检索命中，否则恢复备份后搜索静默漏结果"
    );
});

test("覆盖式导入删除旧笔记后，FTS 孤儿行被清掉", async () => {
    const { db, api } = await fresh();
    await api.importData(backupWithNotes(["第一条", "第二条"]));
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM notes_fts").first<{ n: number }>())!.n, 2);

    // 覆盖式导入只保留一条：旧的两条笔记被删，FTS 不能留下孤儿行
    await api.importData(backupWithNotes(["保留的一条"]), { mode: "overwrite" });
    const ftsCount = (await db.prepare("SELECT COUNT(*) AS n FROM notes_fts").first<{ n: number }>())!.n;
    const noteCount = (await db.prepare("SELECT COUNT(*) AS n FROM notes").first<{ n: number }>())!.n;
    assert.equal(noteCount, 1);
    assert.equal(ftsCount, noteCount, "FTS 行数要跟着实际笔记数收敛，不留孤儿");
});
