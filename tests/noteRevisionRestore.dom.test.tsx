// tests/noteRevisionRestore.dom.test.tsx
// 版本历史恢复后继续编辑的回归（2026-12-18 真实浏览器回归抓到）：
// 恢复版本本身也是一次写入（服务端 rev 递增），但 useNotes 只把笔记状态替换成返回的 note，
// 没有同步 revById 底账 —— 下一次保存仍带着恢复前的旧 rev → 服务端判定乐观并发冲突（409），
// 编辑器弹「这条笔记在别处被改过了」，用户必须点覆盖才能继续写。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useNotes, clearNotesSwrCache, type NotesApiLike } from "../src/hooks/useNotes";
import { UIPrefsProvider } from "../src/context/UIPrefsContext";
import type { Note } from "../src/API/types";

let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
    if (root) {
        act(() => root!.unmount());
        root = null;
    }
    if (host) {
        host.remove();
        host = null;
    }
    document.body.innerHTML = "";
    clearNotesSwrCache();
});

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("恢复历史版本后立刻保存：下一笔写入必须带恢复后的新 rev（不能沿用旧 rev 触发 409）", async () => {
    let serverNote: Note = {
        id: 1,
        uuid: "u1",
        title: "T",
        content: "v2",
        pinned: false,
        rev: 3,
        order_num: 0,
        site_id: null,
    };
    const updatePatches: Array<Partial<Note>> = [];
    const api = {
        listNotes: async () => [serverNote],
        getNote: async () => serverNote,
        restoreNoteRevision: async () => {
            serverNote = { ...serverNote, title: "T", content: "v1", rev: 4 };
            return serverNote;
        },
        updateNote: async (_id: number, patch: Partial<Note>) => {
            updatePatches.push(patch);
            if (patch.rev !== serverNote.rev) {
                throw Object.assign(new Error("conflict"), { code: "note_conflict" });
            }
            serverNote = {
                ...serverNote,
                ...patch,
                rev: (serverNote.rev ?? 0) + 1,
            };
            return serverNote;
        },
        listTags: async () => [],
        listNoteTags: async () => [],
    } as unknown as NotesApiLike;

    const seen: ReturnType<typeof useNotes>[] = [];
    // ⚠️ 回调必须定义在 Probe 外：每次渲染新建身份会推动 reload 无限循环 OOM
    // （同 useNotesSwr / noteWriteQueue 的教训）
    const onError = () => {};
    const onNotify = () => {};
    function Probe() {
        seen.push(
            useNotes({
                api,
                onError,
                onNotify,
            })
        );
        return null;
    }
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(
            <UIPrefsProvider>
                <Probe />
            </UIPrefsProvider>
        );
    });
    await act(async () => {
        await sleep(30);
    });
    const hook = () => seen.at(-1)!;

    await act(async () => {
        const restored = await hook().restoreRevision(1, 10);
        assert.equal(restored?.content, "v1");
    });
    await act(async () => {
        const ok = await hook().updateNote(1, { content: "v3" });
        assert.equal(ok, true, "恢复版本后的保存不应因旧 rev 冲突而失败");
    });
    assert.equal(updatePatches.length, 1);
    assert.equal(updatePatches[0]?.rev, 4, "保存必须带恢复后服务端返回的新 rev（4），不是恢复前的 3");
    assert.equal(serverNote.content, "v3");
    assert.equal(serverNote.rev, 5);
});
