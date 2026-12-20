// tests/noteVirtualRows.dom.test.tsx
// 第 9 批：笔记列表**逐行**窗口虚拟化（src/components/notes/VirtualNoteRows.tsx）。
//
// 复用站点那套 useVirtualRows / virtualWindow：这里只验证「1 列、56/96 行高、笔记行交互
// 原样保留、组标题仍在、闸门退出」。jsdom 没有布局，量高相关用例和站点版一样桩
// getBoundingClientRect（[data-vrow] 固定高；容器 top = -simScrollTop）。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import VirtualNoteRows from "../src/components/notes/VirtualNoteRows";
import NotesListPane from "../src/components/notes/NotesListPane";
import type { Note } from "../src/API/http";
import { readSrcFile } from "./helpers/source";

const originalGBCR = HTMLElement.prototype.getBoundingClientRect;
const originalIO = globalThis.IntersectionObserver;
let simScrollTop = 0;
let simRowHeight = 96;
let layoutStubbed = true;

function rect(top: number, height: number): DOMRect {
    return {
        top,
        bottom: top + height,
        left: 0,
        right: 240,
        width: 240,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
    } as DOMRect;
}

function installLayoutStub() {
    layoutStubbed = true;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        if (!layoutStubbed) return originalGBCR.call(this);
        if (this.hasAttribute("data-vrow")) return rect(0, simRowHeight);
        if (this.hasAttribute("data-note-virtual-list")) return rect(-simScrollTop, 4000);
        return rect(0, 0);
    };
}

class InstantIntersectionObserver {
    constructor(private cb: IntersectionObserverCallback) { }
    observe(target: Element) {
        this.cb(
            [{ isIntersecting: true, target } as unknown as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
        );
    }
    unobserve() { }
    disconnect() { }
    takeRecords() {
        return [];
    }
}

function setViewport(width: number, height: number) {
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
    Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
    if (root) act(() => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    document.body.innerHTML = "";
    HTMLElement.prototype.getBoundingClientRect = originalGBCR;
    globalThis.IntersectionObserver = originalIO;
    layoutStubbed = false;
    simScrollTop = 0;
    simRowHeight = 96;
    setViewport(1024, 768);
});

function makeNotes(count: number): Note[] {
    return Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        uuid: `u${i + 1}`,
        title: `笔记${i + 1}`,
        content: "正文摘要",
        pinned: false,
        starred: false,
        updated_at: "2026-12-20T08:00:00Z",
        created_at: "2026-12-20T08:00:00Z",
        order_num: i,
    })) as Note[];
}

async function settle(ms = 60) {
    await act(async () => {
        await new Promise(r => setTimeout(r, ms));
    });
}

async function pollUntil(pred: () => boolean, what: string, rounds = 100) {
    for (let i = 0; i < rounds; i++) {
        if (pred()) return;
        await act(async () => {
            await new Promise(r => setTimeout(r, 25));
        });
    }
    assert.fail(`等待超时：${what}`);
}

async function scrollTo(top: number) {
    simScrollTop = top;
    await act(async () => {
        window.dispatchEvent(new Event("scroll"));
        await new Promise(r => setTimeout(r, 40));
    });
}

/** 组件级：直接挂 VirtualNoteRows，用最轻的 renderRow 证明窗口行为 */
function mountRows(notes: Note[], rowHeightHint = 96) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(
            <VirtualNoteRows
                items={notes}
                renderRow={(note, idx) => (
                    <Box data-note-id={note.id} data-note-index={idx}>
                        {note.title}
                    </Box>
                )}
                rowHeightHint={rowHeightHint}
                resetKey="g1|comfortable|all"
            />
        );
    });
}

// 用 MUI Box 不方便额外 import，这里直接用原生 div（测试桩只要 data 属性）
function Box(props: React.PropsWithChildren<{ "data-note-id"?: number; "data-note-index"?: number }>) {
    return (
        <div
            tabIndex={0}
            data-note-id={props["data-note-id"]}
            data-note-index={props["data-note-index"]}
        >
            {props.children}
        </div>
    );
}

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-note-id]")];
const vrows = () => [...document.querySelectorAll<HTMLElement>("[data-vrow]")];
const vlist = () => document.querySelector<HTMLElement>("[data-note-virtual-list]");
const pad = (which: "top" | "bottom") =>
    document.querySelector<HTMLElement>(`[data-note-virtual-list] [data-vpad="${which}"]`);

test("205 条笔记只挂可见行：1 列、56/96 行高起步、上下占位撑出总高", async () => {
    installLayoutStub();
    setViewport(1024, 800);
    const notes = makeNotes(205);
    mountRows(notes);
    await pollUntil(() => vlist()?.getAttribute("data-note-virtual-list") === "window", "进入虚拟窗口");
    await settle();

    // 800 / 96 = 9 行可见 + overscan 4 = 13 行（1 列）
    assert.equal(vrows().length, 13);
    assert.equal(rows().length, 13, "205 条只挂 13 行，不是全量");
    assert.equal(pad("top")?.style.height, "0px");
    assert.equal(pad("bottom")?.style.height, `${(205 - 13) * 96}px`);
    assert.ok(rows()[0]?.getAttribute("data-note-id") === "1");
    assert.ok(!rows().some(el => el.getAttribute("data-note-id") === "205"), "第 205 条此刻未挂载");
    assert.equal(
        document.querySelector<HTMLElement>("[data-vrow]")?.style.minHeight,
        "",
        "minHeight 走 sx（emotion class），不写 inline 死高度"
    );
});

test("滚动后区间前移，滚到底能看到最后一条、下占位归零", async () => {
    installLayoutStub();
    setViewport(1024, 800);
    mountRows(makeNotes(205));
    await pollUntil(() => vlist()?.getAttribute("data-note-virtual-list") === "window", "进入虚拟窗口");

    await scrollTo(100 * 96); // 第 100 行：start = 96（-overscan 4）
    assert.equal(vrows()[0]?.getAttribute("data-vrow-start"), "96");
    assert.equal(pad("top")?.style.height, `${96 * 96}px`);
    assert.ok(rows().some(el => el.getAttribute("data-note-id") === "97"));
    assert.ok(!rows().some(el => el.getAttribute("data-note-id") === "1"), "顶部行已卸掉");

    await scrollTo(205 * 96);
    await pollUntil(
        () => rows().some(el => el.getAttribute("data-note-id") === "205"),
        "滚到底最后一条进入窗口"
    );
    assert.equal(pad("bottom")?.style.height, "0px");
    assert.equal(vrows().at(-1)?.getAttribute("data-vrow"), "204", "最后一行是第 204 行（0 基）");
});

test("resize 改变视口高度：窗口行数跟着变（800→400，13→9 行）", async () => {
    installLayoutStub();
    setViewport(1024, 800);
    mountRows(makeNotes(205));
    await pollUntil(() => vlist()?.getAttribute("data-note-virtual-list") === "window", "进入虚拟窗口");
    assert.equal(vrows().length, 13);

    await act(async () => {
        setViewport(1024, 400); // ceil(400/96)=5 可见 + overscan 4 = 9 行
        window.dispatchEvent(new Event("resize"));
        await new Promise(r => setTimeout(r, 50));
    });
    await pollUntil(() => vrows().length === 9, "resize 后窗口收窄到 9 行");
    assert.equal(pad("bottom")?.style.height, `${(205 - 9) * 96}px`);
});

test("焦点行钉住：小滚动保住焦点笔记，滚远才释放", async () => {
    installLayoutStub();
    setViewport(1024, 800);
    mountRows(makeNotes(205));
    await pollUntil(() => vlist()?.getAttribute("data-note-virtual-list") === "window", "进入虚拟窗口");

    // 焦点在第 8 条（索引 7，第 7 行）
    const target = document.querySelector<HTMLElement>('[data-vindex="7"] [data-note-id]');
    assert.ok(target, "索引 7 在初始窗口里");
    act(() => {
        (target as HTMLElement).focus();
    });
    await scrollTo(12 * 96); // 基线 start=8，第 7 行差 1 → 钉住 start=7
    assert.equal(pad("top")?.style.height, `${7 * 96}px`);
    assert.ok(document.querySelector('[data-vindex="7"]'), "焦点笔记不能因小滚动被卸载");

    await scrollTo(60 * 96); // 基线 start=56，差 49 行 → 释放
    assert.equal(pad("top")?.style.height, `${56 * 96}px`);
    assert.equal(document.querySelector('[data-vindex="7"]'), null);
});

test("量不到行高（真 jsdom 全 0）→ 回退全量，不留空窗/虚拟占位", async () => {
    setViewport(1024, 800);
    mountRows(makeNotes(61));
    await pollUntil(() => rows().length === 61, "回退全量渲染 61 条");
    // 返工后回退也沿用同一容器（只是行集合扩展为全量），不再切换子树
    assert.equal(vlist()?.getAttribute("data-note-virtual-list"), "full", "回退态容器仍在，属性标 full");
    assert.equal(document.querySelectorAll("[data-vpad]").length, 0, "回退态不留虚拟占位");
});

test("NotesListPane 集成：组标题仍在；搜索/多选/拖拽闸门退出虚拟化；active 高亮与 rowMenu/拖拽可用", async () => {
    installLayoutStub();
    setViewport(1024, 800);
    globalThis.IntersectionObserver =
        InstantIntersectionObserver as unknown as typeof globalThis.IntersectionObserver;
    const notes = makeNotes(61); // 刚过 shouldVirtualize(60) 阈值
    const menus: number[] = [];
    const drags: number[] = [];
    let dragState: number | null = null;
    const baseProps = {
        keyword: "",
        multiSelect: false,
        draggingNoteId: null,
        listGroups: [{ key: "today", label: "今天", items: notes }],
        lazyListGroups: true,
        uiSettings: { density: "comfortable", listStyle: "card" },
        activeId: 1,
        checked: new Set<number>(),
        checkedNotes: [],
        noteTags: {},
        tags: {},
        highlightRanges: new Map(),
        searchSnippets: new Map(),
        rowMenu: null,
        menuClosing: false,
        rowActionsSuppressed: null,
        visibleIds: notes.map(n => n.id),
        setRowMenu: (v: { noteId: number } | null) => {
            if (v) menus.push(v.noteId);
        },
        setDraggingNoteId: (id: number | null) => {
            dragState = id; // 受控父级状态：下一次 render 会传给 NotesListPane
            if (id !== null) drags.push(id);
        },
        openNote: () => {},
        switchTo: () => {},
        toggleChecked: () => {},
        setChecked: () => {},
        setMultiSelect: () => {},
        selectAnchorRef: { current: null },
        onClose: () => {},
        emptyArt: null,
        emptyCopy: { title: "", desc: "" },
        notesCommands: [],
        openTemplatePicker: () => {},
        activeFolder: null,
        activeTag: null,
        view: "all",
        reset: () => {},
        filtered: notes,
        notes,
        trashedNotes: [],
        listCollapsed: false,
        listHidden: false,
        narrowLayout: false,
        startDrag: () => () => {},
        setListCollapsed: () => {},
        setMiddleHidden: () => {},
        setNavDrawerOpen: () => {},
        setSortAnchor: () => {},
        setBulkDeleteOpen: () => {},
        bp: "md",
        navInner: 200,
        navW: 220,
        listW: 240,
    } as unknown as ComponentProps<typeof NotesListPane>;

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const render = (over: Record<string, unknown>) => {
        act(() => {
            root!.render(<NotesListPane {...baseProps} {...over} />);
        });
    };
    render({});
    await settle(80); // LazyGroup IO → enqueueMountTask → 虚拟组件挂载

    assert.ok(document.querySelector('[data-month="今天"]'), "分组标题必须保留");
    await pollUntil(() => vlist() !== null, "组内进入逐行窗口");
    const windowed = rows().length;
    assert.ok(windowed > 0 && windowed < notes.length, `61 条只挂 ${windowed} 行`);
    assert.ok(document.querySelector('[data-note-id="1"]'), "activeId 那条在首窗口里（高亮原样）");

    // 已挂载行上的右键菜单 / 原生拖拽照常可用
    const row1 = document.querySelector<HTMLElement>('[data-note-id="1"]');
    act(() => {
        row1!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    assert.deepEqual(menus, [1], "rowMenu 在已挂载行可用");
    const source = row1!;
    act(() => {
        const drag = new Event("dragstart", { bubbles: true, cancelable: true });
        // jsdom 的普通 Event 没有 dataTransfer，补一份最小桩（行上 setData 要用）
        Object.defineProperty(drag, "dataTransfer", {
            value: { setData: () => {}, effectAllowed: "" },
        });
        source.dispatchEvent(drag);
    });
    assert.deepEqual(drags, [1], "原生 draggable 在已挂载行可用");

    // ★ QA 返工的核心回归：dragstart 同步置 draggingNoteId 后，源节点必须还在。
    // 父级若再按 draggingNoteId 切换「虚拟容器 vs 全量片段」，源 DOM 被卸载，
    // dragend 可能不派发、落点语义不稳 —— 这里用 isSameNode 逐节点核对。
    render({ draggingNoteId: dragState });
    const afterDragStart = document.querySelector<HTMLElement>('[data-note-id="1"]');
    assert.ok(afterDragStart, "dragstart 后源行不能消失");
    assert.ok(source.isSameNode(afterDragStart), "dragstart 触发全量扩展后，源节点身份必须不变");
    assert.equal(
        document.querySelectorAll("[data-note-id]").length,
        notes.length,
        "forceFull 只扩展行集合：同容器里挂全部 61 行"
    );
    assert.equal(
        vlist()?.getAttribute("data-note-virtual-list"),
        "window",
        "拖拽期间容器身份不变"
    );

    // dragover / drop 落点事件（源节点仍在树上）
    const target = document.querySelector<HTMLElement>('[data-note-id="5"]');
    assert.ok(target);
    for (const type of ["dragover", "drop"]) {
        await act(async () => {
            target!.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
            await new Promise(r => setTimeout(r, 10));
        });
    }
    // dragend 必须能被派发到同一个源节点
    await act(async () => {
        source.dispatchEvent(new Event("dragend", { bubbles: true }));
        await new Promise(r => setTimeout(r, 10));
    });
    assert.equal(dragState, null, "dragend 后 draggingNoteId 复位");
    render({ draggingNoteId: null });
    assert.ok(
        source.isSameNode(document.querySelector('[data-note-id="1"]')),
        "恢复窗口后源节点仍是同一个（key 不变，不被替换）"
    );
    await pollUntil(() => rows().length < notes.length, "拖拽结束恢复虚拟窗口");
    assert.equal(vlist()?.getAttribute("data-note-virtual-list"), "window");

    // 三个闸门任一命中 → 容器内扩展为全量（不再切换整棵子树）
    for (const over of [
        { keyword: "笔记" },
        { multiSelect: true },
        { draggingNoteId: 1 },
    ]) {
        render(over);
        await pollUntil(
            () => document.querySelectorAll("[data-note-id]").length === notes.length,
            `闸门 ${JSON.stringify(over)} 应退出虚拟化并全量渲染`
        );
        assert.equal(
            vlist()?.getAttribute("data-note-virtual-list"),
            "window",
            `闸门 ${JSON.stringify(over)} 下容器身份不变（forceFull 只扩展行集合）`
        );
        render({});
        await pollUntil(() => rows().length < notes.length, "退出闸门后恢复虚拟窗口");
    }
});

test("按需加载边界：虚拟化代码只在 notes lazy chunk，notes 组件静态引入 hook，不回首屏", () => {
    const pane = readSrcFile("src/components/notes/NotesListPane.tsx");
    assert.match(pane, /import VirtualNoteRows from "\.\/VirtualNoteRows"/u, "笔记组件静态引入行窗口组件（自身已是 lazy chunk）");
    assert.match(pane, /shouldVirtualize\(group\.items\.length\)/u, "条数阈值复用 shared 纯函数");
    assert.match(
        pane,
        /forceFull=\{[\s\S]{0,200}keyword\.trim\(\) !== "" \|\| multiSelect \|\| draggingNoteId != null/u,
        "搜索 / 多选 / 拖拽作为 forceFull 传入同一容器，不再切换子树"
    );
    assert.match(pane, /\{shouldVirtualize\(group\.items\.length\) \? \(/u, "父级只按阈值决定是否用容器");
    assert.match(pane, /resetKey=\{`\$\{group\.key\}\|\$\{uiSettings\.density\}/u, "resetKey 含分组与密度");
    const rowsSrc = readSrcFile("src/components/notes/VirtualNoteRows.tsx");
    assert.match(rowsSrc, /useVirtualRows\(/u, "行窗口状态来自共享 hook，不另写一套");
    const main = readSrcFile("src/App.tsx");
    assert.doesNotMatch(
        main,
        /VirtualNoteRows|useVirtualRows/u,
        "虚拟化代码不能被 App 静态带回首屏 index"
    );
});
