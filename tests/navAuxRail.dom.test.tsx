// 方案 D 右栏：概览数字、标签筛选、最近访问点击。
// 这里只测组件契约；「≥1920 才挂载」由 App 的 useMediaQuery 控制，视觉审计覆盖布局。
import { test } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import NavAuxRail, { type NavAuxRailProps } from "../src/components/NavAuxRail";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(props: NavAuxRailProps): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<NavAuxRail {...props} />));
    return host;
}

function cleanup() {
    if (root) act(() => root!.unmount());
    host?.remove();
    root = null;
    host = null;
}

const baseProps = (): NavAuxRailProps => ({
    groupCount: 3,
    siteCount: 12,
    deadCount: 2,
    tags: ["工作", "资料"],
    tagCounts: { 工作: 5, 资料: 7 },
    activeTags: ["工作"],
    onToggleTag: () => {},
    recentSites: [{ id: 1, name: "示例站点", url: "https://example.com", icon: "" }],
    iconApi: "",
    iconPrivacy: false,
    notesCount: 0,
    onOpenNotes: () => {},
    onOpenSite: () => {},
});

test("概览 / 标签 / 最近访问都渲染出来", () => {
    const el = render(baseProps());
    try {
        const text = el.textContent ?? "";
        assert.match(text, /概览/);
        assert.match(text, /分组/);
        assert.match(text, /12/);
        assert.match(text, /失效/);
        assert.match(text, /工作 5/);
        assert.match(text, /资料 7/);
        assert.match(text, /示例站点/);
        assert.equal(el.querySelectorAll(".MuiChip-root").length, 2);
        assert.ok(el.querySelector('a[href="https://example.com"]'));
    } finally {
        cleanup();
    }
});

test("点标签走 onToggleTag，点最近访问走 onOpenSite", () => {
    const toggled: string[] = [];
    const opened: string[] = [];
    const props = baseProps();
    props.onToggleTag = tag => toggled.push(tag);
    props.onOpenSite = site => opened.push(site.url);
    const el = render(props);
    try {
        const chips = [...el.querySelectorAll<HTMLElement>(".MuiChip-root")];
        act(() => chips[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
        assert.deepEqual(toggled, ["资料"]);

        const link = el.querySelector<HTMLAnchorElement>('a[href="https://example.com"]')!;
        act(() => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
        assert.deepEqual(opened, ["https://example.com"]);
    } finally {
        cleanup();
    }
});

test("最近访问带 icon 时渲染图片而不是首字母块", async () => {
    const props = baseProps();
    props.recentSites = [
        { id: 2, name: "带图标站点", url: "https://icon.example.com", icon: "https://icon.example.com/favicon.ico" },
    ];
    const el = render(props);
    try {
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 20));
        });
        const img = el.querySelector("img");
        assert.ok(img, "有 icon 时应渲染 <img>");
        assert.match(img?.getAttribute("src") ?? "", /icon\.example\.com/);
    } finally {
        cleanup();
    }
});

test("最近访问超过 5 条时可以展开全部 / 收起", () => {
    const props = baseProps();
    props.recentSites = Array.from({ length: 7 }, (_, i) => ({
        id: i + 1,
        name: `站点${i + 1}`,
        url: `https://site${i + 1}.example.com`,
        icon: "",
    }));
    const el = render(props);
    try {
        const rows = () => el.querySelectorAll('a[target="_blank"]').length;
        assert.equal(rows(), 5, "默认只显示 5 条");
        const all = [...el.querySelectorAll<HTMLElement>("button")].find(
            b => (b.textContent || "").trim() === "全部"
        );
        assert.ok(all, "超过 5 条时应有「全部」");
        act(() => all!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
        assert.equal(rows(), 7, "展开后应显示全部");
        const collapse = [...el.querySelectorAll<HTMLElement>("button")].find(
            b => (b.textContent || "").trim() === "收起"
        );
        assert.ok(collapse, "展开后应有「收起」");
    } finally {
        cleanup();
    }
});

test("没有标签 / 没有最近访问时显示空态", () => {
    const props = baseProps();
    props.tags = [];
    props.recentSites = [];
    const el = render(props);
    try {
        assert.doesNotMatch(el.textContent ?? "", /暂无标签/, "标签为空时整段不渲染，不留空占位");
        assert.match(el.textContent ?? "", /暂无访问记录/);
    } finally {
        cleanup();
    }
});
