// tests/groupVirtualRows.dom.test.tsx
// 站点卡片长列表（GroupCard 普通模式）的行窗口虚拟化回归（2026-12-20）。
//
// 真实浏览器里行高/滚动位置来自布局；jsdom 没有布局引擎（getBoundingClientRect 全是 0），
// 所以这里**桩掉测量 API**（同 syncScrollLine / viewportUi 的做法）：
//   · [data-vrow] 元素固定回报 120px 高；
//   · [data-virtual-list] 容器回报 top = -simScrollTop（模拟页面已滚动进列表多远）。
// 另一条用例**不桩**（真 jsdom 全 0）验证「量不到高度就回退全量渲染」，不会停在种子两行。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import GroupCard from "../src/components/GroupCard";
import { UIPrefsProvider } from "../src/context/UIPrefsContext";
import { readSrcFile } from "./helpers/source";
import type { Site } from "../src/API/http";
import type { GroupWithSites } from "../src/types";

if (typeof globalThis.localStorage === "undefined") {
    Object.defineProperty(globalThis, "localStorage", {
        value: window.localStorage,
        configurable: true,
        writable: true,
    });
}

// ── IntersectionObserver：一 observe 就触发（分组懒挂载直接放行） ──
const originalIO = globalThis.IntersectionObserver;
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

const originalGBCR = HTMLElement.prototype.getBoundingClientRect;
let simScrollTop = 0;
let simRowHeight = 120;
/** 布局桩是否启用（关闭 = 真 jsdom 全 0 场景） */
let layoutStubbed = true;

function rect(top: number, height: number, width = 1000): DOMRect {
    return {
        top,
        bottom: top + height,
        left: 0,
        right: width,
        width,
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
        if (this.hasAttribute("data-vrow")) return rect(0, simRowHeight, 1000);
        if (this.hasAttribute("data-virtual-list")) return rect(-simScrollTop, 4000, 1000);
        return rect(0, 0, 0);
    };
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
    simRowHeight = 120;
    localStorage.clear();
});

function makeSites(count: number): Site[] {
    return Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        group_id: 1,
        name: `站点${i + 1}`,
        url: `https://example.com/${i + 1}`,
        icon: "",
        description: "",
        notes: "",
        order_num: i,
    }));
}

function makeGroup(count: number): GroupWithSites {
    return { id: 1, name: "大分组", order_num: 0, sites: makeSites(count) };
}

interface MountOpts {
    count?: number;
    sortMode?: "None" | "GroupSort" | "SiteSort";
    currentSortingGroupId?: number | null;
    filterActive?: boolean;
    selectMode?: boolean;
    searchQuery?: string;
}

async function mountGroup(opts: MountOpts = {}) {
    const group = makeGroup(opts.count ?? 205);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(
            <UIPrefsProvider>
                <GroupCard
                    group={group}
                    sortMode={opts.sortMode ?? "None"}
                    currentSortingGroupId={opts.currentSortingGroupId ?? null}
                    onUpdate={() => {}}
                    onDelete={() => {}}
                    onSaveSiteOrder={() => {}}
                    onStartSiteSort={() => {}}
                    onUpdateGroup={() => {}}
                    onDeleteGroup={() => {}}
                    searchQuery={opts.searchQuery ?? ""}
                    filterActive={opts.filterActive ?? false}
                    selectMode={opts.selectMode ?? false}
                    selectedIds={[]}
                    onToggleSelect={() => {}}
                />
            </UIPrefsProvider>
        );
    });
}

/** 等若干帧：分组懒挂载 / 种子量高 / 滚动 rAF 都是分帧的 */
async function settle(ms = 80) {
    await act(async () => {
        await new Promise(r => setTimeout(r, ms));
    });
}

async function scrollTo(top: number) {
    simScrollTop = top;
    await act(async () => {
        window.dispatchEvent(new Event("scroll"));
        await new Promise(r => setTimeout(r, 40));
    });
}

async function pollUntil(pred: () => boolean, what: string, rounds = 80) {
    for (let i = 0; i < rounds; i++) {
        if (pred()) return;
        await act(async () => {
            await new Promise(r => setTimeout(r, 25));
        });
    }
    assert.fail(
        `等待超时：${what}；cards=${document.querySelectorAll("[data-nav-card='true']").length}；` +
            `hasMoreText=${(document.body.textContent ?? "").includes("继续滚动加载")}；` +
            `tail=${(document.body.textContent ?? "").slice(-120)}；` +
            `vlist=${Array.from(document.querySelectorAll("[data-virtual-list]")).map(e => e.getAttribute("data-virtual-list")).join(",")}`
    );
}

const cards = () => [...document.querySelectorAll<HTMLElement>("[data-nav-card='true']")];
const cardNames = () =>
    cards().map(el => el.textContent ?? "").map(t => /站点\d+/.exec(t)?.[0] ?? "");
const vrows = () => [...document.querySelectorAll<HTMLElement>("[data-vrow]")];
const vlist = () => document.querySelector<HTMLElement>("[data-virtual-list]");
const pad = (which: "top" | "bottom") =>
    document.querySelector<HTMLElement>(`[data-vpad="${which}"]`);

test("205 张卡只挂可见窗口：远少于全量、行结构正确、上下占位撑出总高度", async () => {
    installLayoutStub();
    globalThis.IntersectionObserver =
        InstantIntersectionObserver as unknown as typeof globalThis.IntersectionObserver;
    setViewport(1300, 800); // ≥1200 → card 视图 5 列
    await mountGroup({ count: 205 });
    await pollUntil(() => vlist()?.getAttribute("data-virtual-list") === "window", "进入虚拟窗口模式");
    await settle();

    // 205 张、5 列 → 41 行；视口 800 / 行高 120 → 可见 7 行 + overscan 4 → 11 行 × 5 = 55 张
    assert.equal(vrows().length, 11, "只挂可见行 + overscan");
    assert.equal(cards().length, 55, "DOM 里只有 55 张卡（不是 205）");
    assert.equal(vrows()[0]?.getAttribute("data-vrow-start"), "0");
    assert.equal(vrows()[0]?.querySelectorAll("[data-nav-card='true']").length, 5, "首行 5 列");
    assert.equal(pad("top")?.style.height, "0px");
    assert.equal(pad("bottom")?.style.height, `${(41 - 11) * 120}px`, "下方 30 行由占位撑出");
    // 上下占位 + 可见行 = 整表高度（滚动条长度正确）
    assert.equal(0 + 11 * 120 + 30 * 120, 41 * 120);
    assert.ok(cardNames().includes("站点1"));
    assert.ok(!cardNames().includes("站点205"), "第 205 张此刻不应挂载");
});

test("滚动后渲染区间变化；滚到底能看到最后一项、下占位归零", async () => {
    installLayoutStub();
    globalThis.IntersectionObserver =
        InstantIntersectionObserver as unknown as typeof globalThis.IntersectionObserver;
    setViewport(1300, 800);
    await mountGroup({ count: 205 });
    await pollUntil(() => vlist()?.getAttribute("data-virtual-list") === "window", "进入虚拟窗口模式");

    // 滚到 2400px = 第 20 行：start = 16（-overscan）→ 首行起点索引 80
    await scrollTo(2400);
    assert.equal(vrows()[0]?.getAttribute("data-vrow-start"), "80", "窗口随滚动前移");
    assert.equal(pad("top")?.style.height, `${16 * 120}px`);
    assert.ok(cardNames().includes("站点81"), "第 81 张（索引 80）在窗口里");
    assert.ok(!cardNames().includes("站点1"), "顶部卡片已被窗口卸掉");
    // 上界 = (可见行 ceil(800/120)=7 + 2×overscan 4) 行 × 5 列 = 75 张，与滚动位置无关
    assert.ok(cards().length <= 75, `渲染条数仍有上界（实际 ${cards().length}）`);

    // 滚到底：41 行 × 120 = 4920px
    await scrollTo(41 * 120);
    await pollUntil(() => cardNames().includes("站点205"), "滚到底后最后一张卡进入窗口");
    assert.equal(pad("bottom")?.style.height, "0px", "到底了不该再有下方占位");
    assert.equal(vrows().at(-1)?.getAttribute("data-vrow"), "40", "最后一行是第 40 行（0 基）");
    // 末行只有 205 - 200 = 5 张，且都在
    assert.equal(vrows().at(-1)?.querySelectorAll("[data-nav-card='true']").length, 5);
});

test("resize 改列数：5 列 → 3 列重新量行、重算行数（总高变大），窗口仍从顶开始", async () => {
    installLayoutStub();
    globalThis.IntersectionObserver =
        InstantIntersectionObserver as unknown as typeof globalThis.IntersectionObserver;
    setViewport(1300, 800);
    await mountGroup({ count: 205 });
    await pollUntil(() => vlist()?.getAttribute("data-virtual-list") === "window", "先进入窗口模式");
    await scrollTo(0);

    // 缩到 700px：sm 档 → card 视图 3 列 → ceil(205/3) = 69 行
    await act(async () => {
        setViewport(700, 800);
        window.dispatchEvent(new Event("resize"));
        await new Promise(r => setTimeout(r, 60));
    });
    await pollUntil(() => {
        const rows = vrows();
        return (
            vlist()?.getAttribute("data-virtual-list") === "window" &&
            rows.length === 11 &&
            rows[0]?.querySelectorAll("[data-nav-card='true']").length === 3
        );
    }, "按 3 列重排并回到窗口模式");

    assert.equal(vrows()[0]?.getAttribute("data-vrow-start"), "0");
    assert.equal(pad("bottom")?.style.height, `${(69 - 11) * 120}px`, "69 行比 41 行总高更大");
    assert.equal(cards().length, 33, "11 行 × 3 列");
});

test("焦点行钉住：焦点卡所在行只小距离滚出窗口时保持挂载；滚远后才释放", async () => {
    installLayoutStub();
    globalThis.IntersectionObserver =
        InstantIntersectionObserver as unknown as typeof globalThis.IntersectionObserver;
    setViewport(1300, 800);
    await mountGroup({ count: 205 });
    await pollUntil(() => vlist()?.getAttribute("data-virtual-list") === "window", "进入窗口模式");

    // 聚焦第 25 张（索引 25 = 第 5 行第 1 列）
    const target = document.querySelector<HTMLElement>('[data-vindex="25"] [data-nav-card="true"]');
    assert.ok(target, "索引 25 的卡片应在初始窗口内");
    act(() => {
        target!.focus();
    });
    assert.ok(document.querySelector('[data-vindex="25"]'), "聚焦后仍挂载");

    // 滚到第 10 行起（scrollTop=1200）：无钉住时 start=6，会把第 5 行卸掉；
    // 焦点行只差 1 行（≤ overscan 4）→ 钉住 start=5
    await scrollTo(10 * 120);
    assert.equal(pad("top")?.style.height, `${5 * 120}px`, "焦点行被钉住：start 收到 5");
    assert.ok(document.querySelector('[data-vindex="25"]'), "聚焦的卡片不能因小滚动被卸载（静默失焦）");

    // 滚到第 30 行起（scrollTop=3600）：基线 start=26，离焦点行差 21 行 → 不再钉（避免拖长 DOM）
    await scrollTo(30 * 120);
    assert.equal(pad("top")?.style.height, `${26 * 120}px`);
    assert.equal(document.querySelector('[data-vindex="25"]'), null, "滚远了才允许释放焦点行");
});

test("排序 / 筛选 / 多选 / 搜索时退出虚拟化；编辑分组模式也全量渲染", async () => {
    const cases: MountOpts[] = [
        { filterActive: true },
        { selectMode: true },
        { searchQuery: "站点" },
        { sortMode: "SiteSort", currentSortingGroupId: 1 },
    ];
    for (const opts of cases) {
        installLayoutStub();
        globalThis.IntersectionObserver =
            InstantIntersectionObserver as unknown as typeof globalThis.IntersectionObserver;
        setViewport(1300, 800);
        await mountGroup({ count: 205, ...opts });
        // 前几种走的是老的分批路径（40 一批 + 哨兵），会等 IO 逐批补齐；这里给足轮询。
        // 编辑分组那例的卡片是 isEditMode（不带 data-nav-card，按设计），所以统一用
        // 「正文里能看到最后一张 站点205」作为「全量都在 DOM 里」的证据。
        await pollUntil(
            () => (document.body.textContent ?? "").includes("站点205"),
            `退出虚拟化后应全量渲染：${JSON.stringify(opts)}`,
            160
        );
        assert.equal(vlist(), null, `这些模式不该出现虚拟窗口：${JSON.stringify(opts)}`);
        assert.equal(document.querySelectorAll("[data-vrow]").length, 0);
        assert.equal(document.querySelectorAll("[data-vpad]").length, 0, "不该有虚拟占位块");
        if (!(opts.sortMode === "SiteSort" && opts.currentSortingGroupId)) {
            assert.equal(cards().length, 205, `${JSON.stringify(opts)} 应把 205 张卡全挂上`);
        }
        // 卸载再进下一例
        act(() => root!.unmount());
        host?.remove();
        root = null;
        host = null;
        document.body.innerHTML = "";
        localStorage.clear();
        simScrollTop = 0;
    }
});

test("量不到行高（jsdom 全 0）→ 回退全量渲染，不会停在种子两行或空白", async () => {
    // 不桩布局：真 jsdom 的 getBoundingClientRect 全 0
    globalThis.IntersectionObserver =
        InstantIntersectionObserver as unknown as typeof globalThis.IntersectionObserver;
    setViewport(1300, 800);
    await mountGroup({ count: 205 });
    await pollUntil(() => cards().length === 205, "量不到高度时回退全量渲染（205 张全挂）");
    assert.equal(vlist(), null, "回退后不再有虚拟容器 / 占位");
    assert.equal(
        document.body.textContent?.includes("继续滚动加载"),
        false,
        "回退的是「全量」而不是老的分批提示"
    );
});

test("按需加载：GroupCard 只动态 import VirtualSiteRows，量高/滚动逻辑不进首屏；fallback 是小批而非全量", () => {
    const groupSrc = readSrcFile("src/components/GroupCard.tsx");
    assert.match(
        groupSrc,
        /lazy\(\(\) => import\("\.\/VirtualSiteRows"\)\)/u,
        "行窗口组件必须 dynamic import（静态 import 会把 useVirtualRows 拉进首屏 index 块）"
    );
    assert.doesNotMatch(
        groupSrc,
        /import\s*\{\s*useVirtualRows\s*\}/u,
        "GroupCard 不该静态引用 useVirtualRows（它的量高/滚动逻辑必须留在懒块）"
    );
    // Suspense fallback 只能画当前小批（PAGE_SIZE 张），不能闪出 200+ 张全量卡，也不能空白
    assert.match(
        groupSrc,
        /sitesToRender\.slice\(0, PAGE_SIZE\)/u,
        "chunk 未到位时应当只画当前小批，不要闪全量 200+ 张"
    );
    assert.match(groupSrc, /<Suspense\s/u, "需要用 Suspense 兜住懒块加载期");
    const rowsSrc = readSrcFile("src/components/VirtualSiteRows.tsx");
    assert.match(rowsSrc, /useVirtualRows\(/u, "窗口状态/量高/滚动逻辑应在懒组件里");
});
