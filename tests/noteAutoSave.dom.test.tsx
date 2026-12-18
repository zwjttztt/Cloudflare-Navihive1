// tests/noteAutoSave.dom.test.tsx
// useNoteAutoSave 的竞态回归（2026-12-18 生产受控登录验收发现）。
//
// 线上现象：记事本编辑后服务端已 200 落库，但头部保存点（data-save-dot）永远停在
// `saving`/`pending`，绿勾「已保存」不出现。
//
// 根因：真正的保存（useNotes.runUpdate）是**乐观更新** —— 请求返回前就 setNotes 把
// active 同步成草稿，于是 `dirty` 在保存还没返回时就由 true 变 false →
// useNoteAutoSave 的 effect 重跑，旧闭包的 `live = false`；等保存成功返回时
// `if (!live) return` 把 markSaved() 整个吞掉，而新 effect 的 `!dirty` 分支只复位
// pending，saving 就永久卡住。
//
// 这里直接驱动 hook（不走整页），因为整页用例在 async act 里 React 会把乐观更新
// 的提交攒到最后统一刷，反而复现不出真实浏览器里的 interleaving。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useNoteAutoSave } from "../src/components/notes/useNoteAutoSave";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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
});

function Probe(props: {
    dirty: boolean;
    draft: unknown;
    noteId: number;
    save: () => Promise<boolean>;
    autosaveMs: number;
}) {
    const { saveState } = useNoteAutoSave({
        dirty: props.dirty,
        draft: props.draft,
        noteId: props.noteId,
        autosaveMs: props.autosaveMs,
        save: props.save,
    });
    return <span data-probe={saveState} />;
}

function probeState(): string {
    return document.querySelector("[data-probe]")?.getAttribute("data-probe") ?? "";
}

test("在飞保存期间外层乐观更新先把 dirty 变 false：成功后仍要落到 saved（不能卡在 saving）", async () => {
    const draft = { title: "甲", content: "改过的" };
    let resolveSave: ((ok: boolean) => void) | null = null;
    const save = () =>
        new Promise<boolean>(resolve => {
            resolveSave = resolve;
        });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const render = (dirty: boolean) => {
        act(() => {
            root!.render(
                <Probe dirty={dirty} draft={draft} noteId={1} save={save} autosaveMs={60} />
            );
        });
    };

    render(true);
    await act(async () => {
        await sleep(150);
    });
    assert.equal(probeState(), "saving", "防抖到点应进入 saving");
    assert.ok(resolveSave, "save 应已发起");

    // 乐观更新：active 同步成草稿 → dirty 变 false（同一条笔记、同一份 draft）
    render(false);
    assert.equal(probeState(), "saving", "在飞期间不能提前抹成 idle 或绿色已保存");

    // 网络返回成功
    await act(async () => {
        resolveSave!(true);
        await sleep(20);
    });
    assert.equal(probeState(), "saved", "保存成功后必须落到 saved，不能永远卡在 saving");
});

test("在飞期间草稿又改了：旧保存成功不能把它标成已保存（交给新的一轮）", async () => {
    const draft1 = { title: "甲", content: "第一版" };
    const draft2 = { title: "甲", content: "第二版" };
    const resolvers: Array<(ok: boolean) => void> = [];
    const save = () =>
        new Promise<boolean>(resolve => {
            resolvers.push(resolve);
        });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(<Probe dirty draft={draft1} noteId={1} save={save} autosaveMs={60} />);
    });
    await act(async () => {
        await sleep(150);
    });
    assert.equal(resolvers.length, 1, "第一版应已发起保存");
    // 用户又敲了字：新草稿、仍 dirty
    act(() => {
        root!.render(<Probe dirty draft={draft2} noteId={1} save={save} autosaveMs={60} />);
    });
    assert.equal(probeState(), "pending", "新的一版应回到 pending 等待防抖");
    await act(async () => {
        resolvers[0]!(true);
        await sleep(20);
    });
    assert.notEqual(probeState(), "saved", "旧版保存成功不能替新版盖章「已保存」");
});

test("切到另一条干净笔记：上一条在飞的 saving 要复位成 idle（不能把转圈带过去）", async () => {
    const draft1 = { title: "甲", content: "改过的" };
    const draft2 = { title: "乙", content: "原文" };
    const save = () => new Promise<boolean>(() => {});
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(<Probe dirty draft={draft1} noteId={1} save={save} autosaveMs={60} />);
    });
    await act(async () => {
        await sleep(150);
    });
    assert.equal(probeState(), "saving");
    act(() => {
        root!.render(<Probe dirty={false} draft={draft2} noteId={2} save={save} autosaveMs={60} />);
    });
    assert.equal(probeState(), "idle", "换了笔记且新笔记不脏 → idle");
});
