// tests/noteExportSource.test.ts
// 「导出内容不匹配」回归（2026-12-09）：摘要态必须补全文，补不到要报错，
// 不许静默导出前 200 字（屏幕上（草稿）是全的，导出却是残的）。
import test from "node:test";
import assert from "node:assert/strict";

import { resolveExportNote } from "../src/components/notes/useNotesRowMenuActions";
import { NOTE_SUMMARY_CHARS } from "../src/utils/noteLimits";
import type { Note } from "../src/API/http";

const makeNote = (patch: Partial<Note>): Note =>
    ({ id: 1, title: "t", content: "c", ...patch }) as Note;

test("导出内容：未截断的笔记原样返回", async () => {
    const note = makeNote({ content: "短正文" });
    const result = await resolveExportNote(note);
    assert.equal(result, note);
});

test("导出内容：编辑器草稿比摘要长时直接用草稿（不再发请求）", async () => {
    const draftContent = "全".repeat(NOTE_SUMMARY_CHARS + 50);
    const note = makeNote({ content: draftContent, content_truncated: true });
    let called = 0;
    const result = await resolveExportNote(note, async () => {
        called += 1;
        return null;
    });
    assert.equal(called, 0, "草稿已带全文，不该再请求");
    assert.equal(result.content, draftContent);
    assert.equal(result.content_truncated, false);
});

test("导出内容：摘要态补全文成功时返回全文", async () => {
    const note = makeNote({ id: 7, content: "摘".repeat(NOTE_SUMMARY_CHARS), content_truncated: true });
    const full = makeNote({ id: 7, content: "全".repeat(NOTE_SUMMARY_CHARS * 3) });
    const result = await resolveExportNote(note, async id => {
        assert.equal(id, 7);
        return full;
    });
    assert.equal(result.content.length, NOTE_SUMMARY_CHARS * 3);
});

test("导出内容：补全文失败必须报错，不能导出残篇", async () => {
    const note = makeNote({ id: 8, content: "摘".repeat(NOTE_SUMMARY_CHARS), content_truncated: true });
    await assert.rejects(
        () => resolveExportNote(note, async () => null),
        /未加载完整/
    );
    await assert.rejects(
        () => resolveExportNote(note, async () => note),
        /未加载完整/,
        "补回来的仍是摘要态，也必须报错"
    );
    await assert.rejects(
        () => resolveExportNote(makeNote({ id: undefined as unknown as number, content: "摘", content_truncated: true })),
        /未加载完整|无法导出/
    );
});
