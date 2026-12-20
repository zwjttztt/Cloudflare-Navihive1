// tests/siteListSkeleton.dom.test.tsx
// 列表加载骨架（src/components/SiteListSkeleton.tsx）的回归。
//
// 钉住三组东西：
//   1. 布局同构：分组块（标题行 + 卡片网格）且卡片占位多块；不是孤零零一个转圈；
//   2. 可访问性：外层 role="status" + aria-label="正在加载站点"；装饰占位 aria-hidden；
//   3. 低开销与降级：不用 MUI <Skeleton>（不拉那个模块进首屏）；源码里有
//      prefers-reduced-motion: reduce 关掉脉冲，且渲染后样式表里确实注入了这条规则。
//
// 「数据到位后骨架退场」由 tests/appLoadingState.dom.test.tsx 在真 App 上验。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import SiteListSkeleton from "../src/components/SiteListSkeleton";
import { readSrcFile, stripComments } from "./helpers/source";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
    if (root) act(() => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    document.body.innerHTML = "";
    // ⚠️ 不要删 head 里的 emotion <style>：emotion 有「这条规则已经插过」的缓存，
    // 删掉 DOM 节点后它不会再插一遍，后面要查样式表的用例就只能看到空（踩过一次）。
});

function mountSkeleton(density?: string) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(<SiteListSkeleton density={density} />);
    });
}

test("骨架是布局同构的：role=status + aria-label + 分组块 + 多张卡片占位，装饰节点 aria-hidden", () => {
    mountSkeleton("comfortable");

    const status = document.querySelector('[role="status"][aria-label="正在加载站点"]');
    assert.ok(status, "外层要有 role=status 且可访问名是「正在加载站点」");
    assert.equal(
        status!.getAttribute("data-skeleton"),
        "site-list",
        "骨架根要带 data-skeleton=site-list（守卫与真 App 用例都按这个找）"
    );

    const groups = status!.querySelectorAll("[data-skeleton-group]");
    assert.ok(groups.length >= 2, `要画出多个分组块（真实列表是多组），实际 ${groups.length}`);
    for (const group of groups) {
        assert.equal(group.getAttribute("aria-hidden"), "true", "装饰性分组块必须 aria-hidden");
    }
    const cards = status!.querySelectorAll("[data-skeleton-card]");
    assert.ok(cards.length >= 5, `要有卡片占位（分组标题 + 卡片网格），实际 ${cards.length}`);
    // 骨架里不该有任何文字：读屏只应听到 role=status 的那一句
    assert.equal((status!.textContent ?? "").trim(), "", "骨架里不许塞假文字");
    // 不引 MUI Skeleton（首屏字节）
    assert.equal(
        document.querySelectorAll(".MuiSkeleton-root").length,
        0,
        "不许用 MUI <Skeleton>：骨架块是自带小样式"
    );
});

test("密度只影响网格内边距，骨架列宽断点与真实列表一致（桌面 5 列 / 移动 2 列）", () => {
    const src = stripComments(readSrcFile("src/components/SiteListSkeleton.tsx"));
    // 列宽比例与 GroupCard 的 CARD_VIEW_WIDTH 同一组值
    assert.match(src, /xs:\s*"50%"/u, "移动端 2 列（50%）");
    assert.match(src, /sm:\s*"33\.33%"/u, "小屏 3 列");
    assert.match(src, /md:\s*"20%"/u, "≥900 五列（20%）");
    // 内边距必须来自 densityMetrics（与真实列表同源），不能在组件里写死
    assert.match(src, /densityMetrics\(density\)/u, "内边距要读 densityMetrics，与真实列表同源");
    // 换密度照常渲染（只有 padding 变，断点不变 —— jsdom 不解析媒体查询，
    // 所以「列宽实际多少」靠上面的源码断言，这里只钉「两种密度都出卡片」）
    for (const density of ["comfortable", "compact"]) {
        if (root) act(() => root!.unmount());
        root = null;
        document.body.innerHTML = "";
        mountSkeleton(density);
        assert.ok(
            document.querySelectorAll("[data-skeleton-card]").length >= 5,
            `${density} 密度下也要有卡片占位`
        );
    }
});

test("prefers-reduced-motion：源码里有 reduce 规则，渲染后样式表里也确实注入了这条媒体查询", () => {
    const src = stripComments(readSrcFile("src/components/SiteListSkeleton.tsx"));
    assert.match(
        src,
        /"@media \(prefers-reduced-motion: reduce\)":\s*\{\s*animation:\s*"none"\s*\}/u,
        "源码要在同一 sx 对象里给出 reduce 停动画的规则"
    );
    assert.match(src, /@keyframes navSkelPulse/u, "脉冲动画要有一个固定名字的 keyframes");

    mountSkeleton();
    // emotion 把 sx 写成 <style data-emotion>（speedy 模式下走 CSSOM insertRule，
    // 所以既要看 textContent 也要把 sheet.cssRules 串起来）
    const css = [...document.querySelectorAll("style")]
        .map(el => {
            const styleEl = el as HTMLStyleElement;
            const fromSheet = styleEl.sheet
                ? [...styleEl.sheet.cssRules].map(r => r.cssText).join("\n")
                : "";
            return `${el.textContent ?? ""}\n${fromSheet}`;
        })
        .join("\n");
    assert.match(
        css,
        /@media \(prefers-reduced-motion:\s*reduce\)/u,
        `样式里要有 reduced-motion 媒体查询（styles=${document.querySelectorAll("style").length}，片段：${css.slice(0, 400)}）`
    );
    assert.match(css, /navSkelPulse/u, "脉冲 keyframes 应已注入");
});
