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
import { NoteConflictError } from "../src/utils/noteConflict";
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

test("在飞保存未返回时恢复版本：恢复必须排队，不得误弹「别处改过」，更不能把恢复内容回滚掉", async () => {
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
    /** 每笔 updateNote 实际发出的 rev（回归断言用） */
    const sentRevs: Array<number | undefined> = [];
    let settleSave: (() => void) | null = null;
    /** 只让第一笔 updateNote 挂起（在飞）；放行后其余写入直接落库 */
    let hangFirst = true;
    let conflicts = 0;
    const api = {
        listNotes: async () => [serverNote],
        getNote: async () => serverNote,
        restoreNoteRevision: async () => {
            serverNote = { ...serverNote, title: "T", content: "v1", rev: (serverNote.rev ?? 0) + 1 };
            return serverNote;
        },
        updateNote: async (_id: number, patch: Partial<Note>) => {
            sentRevs.push(patch.rev);
            // 只有第一笔挂起（模拟网络在途）；后续写入直接按判定口径走，否则测试自己会挂住
            if (hangFirst) {
                hangFirst = false;
                await new Promise<void>(resolve => {
                    settleSave = resolve;
                });
            }
            if ((patch.rev ?? 0) !== serverNote.rev) {
                throw new NoteConflictError("这条笔记在别处被改过了", serverNote);
            }
            serverNote = { ...serverNote, ...patch, rev: (serverNote.rev ?? 0) + 1 };
            return serverNote;
        },
        listTags: async () => [],
        listNoteTags: async () => [],
    } as unknown as NotesApiLike;

    const seen: ReturnType<typeof useNotes>[] = [];
    const onError = () => {};
    const onNotify = () => {};
    // onNoteConflict 记次数：P2 的现象就是「恢复后被误弹一次冲突框」
    const onNoteConflict = async () => {
        conflicts += 1;
    };
    function Probe() {
        seen.push(useNotes({ api, onError, onNotify, onNoteConflict }));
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

    // 1) 发起一笔保存：带上 rev 3，请求挂起（模拟网络在途）
    let savePromise: Promise<boolean> | null = null;
    await act(async () => {
        savePromise = hook().updateNote(1, { content: "正在打的字" });
        await sleep(10);
    });
    assert.ok(settleSave, "前提：保存请求已在途");
    assert.equal(sentRevs[0], 3, "前提：在飞那笔带的是恢复前的 rev 3");

    // 2) 在飞未返回时点「恢复此版本」。修复后恢复排进同一条写队列：
    //    它必须等在飞保存落定才开始 —— 不会先一步把服务端 rev 顶上去。
    let restorePromise: Promise<Note | null> | null = null;
    await act(async () => {
        restorePromise = hook().restoreRevision(1, 10);
    });
    assert.ok(conflicts === 0, "排队等待期间不该有任何冲突");

    // 3) 放行在飞保存：此时服务端 rev 仍是 3（恢复还没发出去）→ 那笔照常成功（rev 4）。
    //    修复前的行为是恢复不排队、先一步把服务端 rev 顶到 4，于是这笔 409 →
    //    误弹「有人在别处改过」+ 本地状态回滚成恢复前的内容。
    let restored: Note | null | undefined;
    await act(async () => {
        settleSave!();
        await savePromise;
        restored = await restorePromise;
    });

    assert.equal(conflicts, 0, "恢复与在飞保存同队列串行后，不应出现任何 409 冲突弹窗");
    assert.equal(restored?.content, "v1", "恢复要真正落地，不能被在飞保存的冲突回滚盖掉");
    assert.equal(serverNote.content, "v1", "服务端最终是恢复后的内容");
    assert.equal(serverNote.rev, 5, "rev 底账：在飞保存 +1（→4）、恢复再 +1（→5）");

    // 4) 恢复之后的下一笔写入必须带恢复后的 rev 5，不能再撞 409
    await act(async () => {
        const ok = await hook().updateNote(1, { content: "v4" });
        assert.equal(ok, true, "恢复后的保存不应因旧 rev 冲突而失败");
    });
    assert.equal(sentRevs.at(-1), 5, "下一笔要带恢复后的新 rev");
    assert.equal(conflicts, 0);
});
