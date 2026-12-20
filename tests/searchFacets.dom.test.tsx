// tests/searchFacets.dom.test.tsx
// 搜索分面（2026-12-20）的 DOM 用例：
//   A. SearchFacets 组件直测：role=group + aria-label、chip 文案与计数、点击分派、
//      选中态（aria-pressed / data-active）、键盘可达、清空入口、空态不渲染；
//   B. 真实 App 交互路径：输入搜索词 → 分面栏出现 → 点分组 chip 只看该组 → 再点取消 →
//      点标签 chip 收窄 → 「清除分面」恢复全部 → 清空搜索后分面栏消失且不残留分组过滤。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import SearchFacets from "../src/components/SearchFacets";
import { UIPrefsProvider } from "../src/context/UIPrefsContext";
import type { SearchFacets as Facets } from "../src/utils/searchFacets";
import { normalizeKey } from "../src/utils/linkHealth";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
    if (root) act(() => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    document.body.innerHTML = "";
    // 清掉 sniffer 的 cookie 与本地偏好，避免污染下一条（App 用例会自己写回来）
    document.cookie = "navihive_session=; Max-Age=0";
    try {
        localStorage.clear();
        sessionStorage.clear();
    } catch {
        /* 隐私模式 */
    }
});

const sampleFacets = (): Facets => ({
    total: 5,
    groups: [
        { id: 1, name: "开发工具", count: 2 },
        { id: 2, name: "设计", count: 2 },
        { id: 3, name: "阅读", count: 1 },
    ],
    tags: [
        { tag: "工作", label: "工作", depth: 1, count: 2 },
        { tag: "工作/项目A", label: "项目A", depth: 2, count: 2 },
        { tag: "学习", label: "学习", depth: 1, count: 1 },
    ],
    starred: 2,
    dead: 1,
});

interface Handlers {
    group: number[];
    tag: string[];
    star: number;
    dead: number;
    clear: number;
}

function mountFacets(over: Partial<Parameters<typeof SearchFacets>[0]> = {}) {
    const calls: Handlers = { group: [], tag: [], star: 0, dead: 0, clear: 0 };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const render = (props: Partial<Parameters<typeof SearchFacets>[0]>) => {
        act(() => {
            root!.render(
                <SearchFacets
                    facets={sampleFacets()}
                    groupFilter={null}
                    onToggleGroup={id => calls.group.push(id)}
                    activeTags={[]}
                    onToggleTag={tag => calls.tag.push(tag)}
                    starFilter={false}
                    onToggleStar={() => {
                        calls.star += 1;
                    }}
                    deadOnly={false}
                    onToggleDead={() => {
                        calls.dead += 1;
                    }}
                    onClearAll={() => {
                        calls.clear += 1;
                    }}
                    {...props}
                    {...over}
                />
            );
        });
    };
    render({});
    return { calls, render };
}

const chip = (selector: string) =>
    document.querySelector<HTMLElement>(`[data-search-facets] ${selector}`);

test("组件：role=group + aria-label，chip 文案带计数，点击分派到对应回调", () => {
    const { calls } = mountFacets();
    const group = document.querySelector('[role="group"][aria-label="搜索分面"]');
    assert.ok(group, "根节点要有 role=group 与 aria-label=搜索分面");
    assert.ok(group!.hasAttribute("data-search-facets"), "带 data-search-facets 便于守卫定位");

    const groupChips = [...document.querySelectorAll<HTMLElement>('[data-facet="group"]')];
    assert.deepEqual(
        groupChips.map(el => el.textContent),
        ["开发工具 2", "设计 2", "阅读 1"],
        "分组 chip：名称 + 命中计数"
    );
    const tagChips = [...document.querySelectorAll<HTMLElement>('[data-facet="tag"]')];
    assert.deepEqual(
        tagChips.map(el => el.textContent),
        ["工作 2", "工作/项目A 2", "学习 1"],
        "标签 chip：一级标签显示原名、深层级显示**完整路径** + 计数（只给末段会撞名）"
    );
    assert.equal(tagChips[1]!.getAttribute("title"), "工作/项目A", "悬停仍可读完整路径");
    assert.equal(chip('[data-facet="starred"]')!.textContent, "星标 2");
    assert.equal(chip('[data-facet="dead"]')!.textContent, "失效 1");
    assert.equal(chip('[data-facet="clear"]'), null, "没有选中任何分面时不显示清除");

    // 未选中时都是 outlined + aria-pressed=false
    assert.ok(groupChips.every(el => el.getAttribute("aria-pressed") === "false"));
    assert.ok(groupChips.every(el => el.getAttribute("data-active") === "false"));

    // 点击分派
    act(() => {
        groupChips[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(calls.group, [2], "点分组 chip 传出该分组 id");
    act(() => {
        tagChips[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(calls.tag, ["工作"], "点标签 chip 调 toggleActiveTag 的语义（传完整路径）");
    act(() => {
        chip('[data-facet="starred"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        chip('[data-facet="dead"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    assert.equal(calls.star, 1, "星标 chip 走现有 starFilter 开关");
    assert.equal(calls.dead, 1, "失效 chip 走现有 deadOnly 开关");
});

test("组件：选中态可见（aria-pressed / data-active / filled），清除 chip 出现并回调 onClearAll", () => {
    const { calls, render } = mountFacets();
    render({ groupFilter: 2, activeTags: ["工作"], starFilter: true, deadOnly: true });

    const g2 = chip('[data-facet="group"][data-facet-id="2"]')!;
    assert.equal(g2.getAttribute("data-active"), "true");
    assert.equal(g2.getAttribute("aria-pressed"), "true");
    assert.equal(
        chip('[data-facet="group"][data-facet-id="1"]')!.getAttribute("aria-pressed"),
        "false"
    );
    // 层级语义：选中父标签「工作」，子标签 chip 也亮（与 TagBar 同源 tagMatches）
    assert.equal(chip('[data-facet="tag"][data-facet-id="工作"]')!.getAttribute("data-active"), "true");
    assert.equal(
        chip('[data-facet="tag"][data-facet-id="工作/项目A"]')!.getAttribute("data-active"),
        "true"
    );
    assert.equal(chip('[data-facet="tag"][data-facet-id="学习"]')!.getAttribute("data-active"), "false");
    assert.equal(chip('[data-facet="starred"]')!.getAttribute("aria-pressed"), "true");
    assert.equal(chip('[data-facet="dead"]')!.getAttribute("aria-pressed"), "true");

    const clear = chip('[data-facet="clear"]');
    assert.ok(clear, "有分面被选中时要给清除入口");
    act(() => {
        clear!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    assert.equal(calls.clear, 1, "清除分面 → clearAllFilters");
});

test("组件：没有分面且没选中任何筛选时不渲染；计数为 0 的星标/失效 chip 禁用但不是隐藏", () => {
    const { render } = mountFacets();
    render({ facets: { total: 0, groups: [], tags: [], starred: 0, dead: 0 } });
    assert.equal(document.querySelector("[data-search-facets]"), null, "空态整栏不渲染");

    // 有选中但计数为 0：栏还在（要让用户清得掉），计数为 0 且未选中的开关禁用
    render({ facets: { total: 1, groups: [], tags: [], starred: 0, dead: 0 }, groupFilter: 9 });
    assert.ok(document.querySelector("[data-search-facets]"), "有选中项时栏必须留着");
    assert.equal(chip('[data-facet="starred"]')!.getAttribute("aria-disabled"), "true");
    assert.equal(chip('[data-facet="dead"]')!.getAttribute("aria-disabled"), "true");
});

test("组件：chip 键盘可达（Enter 触发点击）", () => {
    const { calls } = mountFacets();
    const chipEl = chip('[data-facet="group"][data-facet-id="2"]')!;
    // MUI ButtonBase：Enter 走 keydown → click
    act(() => {
        chipEl.focus();
        chipEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    assert.deepEqual(calls.group, [2], "键盘 Enter 应和点击一样触发分组回调");
});

// ---------------- B. 真实 App 交互路径 ----------------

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

function json(obj: unknown, status = 200): Response {
    return new Response(JSON.stringify(obj), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

async function pollUntil(pred: () => boolean, what: string) {
    for (let i = 0; i < 120; i++) {
        if (pred()) return;
        await act(async () => {
            await new Promise(r => setTimeout(r, 25));
        });
    }
    assert.fail(`等待超时：${what}；页面文本=${(document.body.textContent ?? "").slice(0, 200)}`);
}

test("真实 App：搜索 → 分面出现 → 点分组只看该组 → 点标签收窄 → 清除 → 清空搜索不残留", async () => {
    const originalFetch = globalThis.fetch;
    const originalIO = globalThis.IntersectionObserver;
    try {
        document.cookie = "navihive_session=1";
        // 分面的标签 / 星标 / 失效来自本机偏好（按账号分桶：:u1）。
        // activeAccount 也先落上：linkHealth 的 deadLinks 是按 activeAccount 分桶的，
        // 它在 UIPrefsProvider 挂载时就读一次（那时还没走登录切换）。
        localStorage.setItem("navihive:activeAccount", "1");
        localStorage.setItem("navihive:starred:u1", JSON.stringify([10]));
        localStorage.setItem(
            "navihive:tags:u1",
            JSON.stringify({ "10": ["工作", "工作/项目A"], "20": ["工作/项目A"] })
        );
        // ⚠️ 失效记录要晚于「迁移基线」：启动时 demoteLegacyDeadMarks 会把早于基线的 dead
        //    降级成「疑似」（那是给 2026-11 之前旧判据留的数据）。没写过基线的页面首次启动
        //    会把基线设成「此刻」，于是任何预先写死的时间戳都会被降级掉 —— 这里把基线
        //    写到 1 分钟前、dead 写「现在」，模拟「这台机器上早就迁过一次、之后判定的失效」。
        localStorage.setItem(
            "navihive:linkHealthEvidenceDemotedAt:u1",
            JSON.stringify(Date.now() - 60_000)
        );
        localStorage.setItem(
            "navihive:deadLinks:u1",
            JSON.stringify({ [normalizeKey("https://canva.example.com")]: Date.now() })
        );

        const backup = {
            groups: [
                { id: 1, name: "开发工具", order_num: 0 },
                { id: 2, name: "设计", order_num: 1 },
            ],
            sites: [
                { id: 10, group_id: 1, name: "GitHub", url: "https://github.example.com", order_num: 0 },
                { id: 11, group_id: 1, name: "GitLab", url: "https://gitlab.example.com", order_num: 1 },
                { id: 20, group_id: 2, name: "Figma", url: "https://figma.example.com", order_num: 0 },
                { id: 21, group_id: 2, name: "Canva", url: "https://canva.example.com", order_num: 1 },
            ],
            configs: {},
            me: { id: 1, username: "root", role: "owner" },
            recovery: { configured: false },
        };
        globalThis.IntersectionObserver =
            InstantIntersectionObserver as unknown as typeof globalThis.IntersectionObserver;
        globalThis.fetch = ((input: string | URL | Request) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url.includes("bootstrap")) return Promise.resolve(json(backup));
            return Promise.resolve(json({ success: true }));
        }) as typeof globalThis.fetch;

        const App = (await import("../src/App")).default;
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            // 真 App 是 main.tsx 里 <UIPrefsProvider><App /></UIPrefsProvider>；裸 <App /> 只能拿到
            // context 默认值（tags/starred/deadLinks 全空）—— 测分面必须照真树包一层。
            root!.render(
                <UIPrefsProvider>
                    <App />
                </UIPrefsProvider>
            );
        });

        // 1) 数据渲染出来（四张卡）
        await pollUntil(
            () =>
                (document.body.textContent ?? "").includes("GitHub") &&
                (document.body.textContent ?? "").includes("Canva"),
            "主界面渲染出 GitHub 与 Canva"
        );
        assert.equal(document.querySelector("[data-search-facets]"), null, "没搜索词时不显示分面栏");

        // 2) 在搜索框输入 "example"（四个 url 都含它 → 命中全部四张卡）
        const input = document.querySelector<HTMLInputElement>("input[placeholder^='搜索网站']");
        assert.ok(input, "要能找到顶部搜索框");
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
            setter.call(input!, "example");
            input!.dispatchEvent(new Event("input", { bubbles: true }));
            await new Promise(r => setTimeout(r, 30)); // useDeferredValue 要一轮宏任务
        });
        await pollUntil(() => document.querySelector("[data-search-facets]") !== null, "分面栏出现");

        const facetsBar = document.querySelector('[role="group"][aria-label="搜索分面"]')!;
        const groupLabel = (id: string) =>
            facetsBar.querySelector<HTMLElement>(`[data-facet="group"][data-facet-id="${id}"]`)!
                .textContent;
        assert.equal(groupLabel("1"), "开发工具 2");
        assert.equal(groupLabel("2"), "设计 2");
        assert.equal(
            facetsBar.querySelector('[data-facet="tag"][data-facet-id="工作"]')!.textContent,
            "工作 2",
            "标签 facet：GitHub / Figma 都带「工作」层级"
        );
        assert.equal(facetsBar.querySelector('[data-facet="starred"]')!.textContent, "星标 1");
        assert.equal(facetsBar.querySelector('[data-facet="dead"]')!.textContent, "失效 1");

        // 3) 点分组 chip「设计」→ 列表只剩设计组（Figma / Canva），chip 亮起
        await act(async () => {
            facetsBar
                .querySelector('[data-facet="group"][data-facet-id="2"]')!
                .dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await new Promise(r => setTimeout(r, 20));
        });
        assert.ok((document.body.textContent ?? "").includes("Figma"), "设计组仍在");
        assert.ok(!(document.body.textContent ?? "").includes("GitHub"), "开发工具组被收窄掉");
        assert.equal(
            document.querySelector('[data-facet="group"][data-facet-id="2"]')!.getAttribute("data-active"),
            "true",
            "选中态要可见"
        );
        // 计数稳定：分组 chip 的数字不因自己点选而变（口径：只算查询命中集合）
        assert.equal(
            document.querySelector('[data-facet="group"][data-facet-id="1"]')!.textContent,
            "开发工具 2"
        );

        // 4) 再点一次同一分组 chip → 取消
        await act(async () => {
            document
                .querySelector('[data-facet="group"][data-facet-id="2"]')!
                .dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await new Promise(r => setTimeout(r, 20));
        });
        assert.ok((document.body.textContent ?? "").includes("GitHub"), "取消后两个分组都回来");

        // 5) 点标签 chip「工作」→ 命中 GitHub / Figma（带「工作/项目A」子标签的两张）
        await act(async () => {
            document
                .querySelector('[data-facet="tag"][data-facet-id="工作"]')!
                .dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await new Promise(r => setTimeout(r, 20));
        });
        assert.ok((document.body.textContent ?? "").includes("GitHub"));
        assert.ok((document.body.textContent ?? "").includes("Figma"));
        assert.ok(!(document.body.textContent ?? "").includes("GitLab"), "没标签的被收窄");
        assert.ok(!(document.body.textContent ?? "").includes("Canva"));

        // 6) 清除分面 → 四张卡都回来
        await act(async () => {
            document
                .querySelector('[data-facet="clear"]')!
                .dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await new Promise(r => setTimeout(r, 20));
        });
        assert.ok((document.body.textContent ?? "").includes("GitLab"), "清除后全部恢复");

        // 7) 先选分组分面，再清空搜索：分面栏消失，分组过滤也必须一起复位
        await act(async () => {
            document
                .querySelector('[data-facet="group"][data-facet-id="2"]')!
                .dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await new Promise(r => setTimeout(r, 20));
        });
        assert.ok(!(document.body.textContent ?? "").includes("GitHub"), "前提：分组分面生效");
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
            setter.call(input!, "");
            input!.dispatchEvent(new Event("input", { bubbles: true }));
            await new Promise(r => setTimeout(r, 30));
        });
        await pollUntil(() => document.querySelector("[data-search-facets]") === null, "清空搜索后分面栏消失");
        // 分组面板在「筛选退出」后是 IntersectionObserver + 分帧挂载的（GroupCard 的懒挂载），
        // 所以要等它自己挂上来，不是点完立刻就在 DOM 里。
        await pollUntil(
            () => (document.body.textContent ?? "").includes("GitHub"),
            "分组 facet 不能残留成看不见的过滤：清空搜索后开发工具组要回来"
        );
        assert.ok(
            (document.body.textContent ?? "").includes("GitHub"),
            "分组 facet 不能残留成看不见的过滤：清空搜索后开发工具组要回来"
        );
    } finally {
        globalThis.fetch = originalFetch;
        globalThis.IntersectionObserver = originalIO;
    }
});

test("组件：深层级标签只显示末段会撞名 —— 同末段不同父路径必须渲染成不同的可见文本", () => {
    // 构造两支同名末段：工作/项目A 与 家庭/项目A。修复前两者可见文本都是「项目A N」，
    // 用户分不清点的是哪一支；现在深层级显示完整路径，一级标签照旧只显示原名。
    const facets: Facets = {
        total: 4,
        groups: [],
        tags: [
            { tag: "工作/项目A", label: "项目A", depth: 2, count: 2 },
            { tag: "家庭/项目A", label: "项目A", depth: 2, count: 1 },
            { tag: "工作", label: "工作", depth: 1, count: 2 },
            { tag: "工作/项目A/后端", label: "后端", depth: 3, count: 1 },
        ],
        starred: 0,
        dead: 0,
    };
    const { calls } = mountFacets({ facets });
    const chips = [...document.querySelectorAll<HTMLElement>('[data-facet="tag"]')];
    const texts = chips.map(el => el.textContent);
    assert.equal(new Set(texts).size, texts.length, `四枚标签 chip 的可见文本不能重名，实际：${texts.join(" | ")}`);
    assert.deepEqual(texts, [
        "工作/项目A 2",
        "家庭/项目A 1",
        "工作 2",
        "工作/项目A/后端 1",
    ]);
    // 去歧义只改可见文本：title 仍是完整路径，aria-pressed 与点击语义不变
    assert.deepEqual(
        chips.map(el => el.getAttribute("title")),
        ["工作/项目A", "家庭/项目A", "工作", "工作/项目A/后端"]
    );
    assert.ok(chips.every(el => el.getAttribute("aria-pressed") === "false"));
    act(() => {
        chips[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(calls.tag, ["家庭/项目A"], "点第二枚 chip 仍传出它自己的完整路径");
});
