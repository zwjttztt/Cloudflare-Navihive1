// tests/hygienePanel.dom.test.tsx
// 站点整理面板（2026-12-16）：失效链接检测从「数据与维护 → 检测」迁到失效页签后，
// 扫描动作、全部重测确认、死链巡检失败提示与页签记忆都在这里钉住。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SiteHygienePanel, type SiteHygienePanelProps } from "../src/components/SiteHygieneDialog";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function setup(over: Partial<SiteHygienePanelProps> = {}) {
    const checks: Array<boolean | undefined> = [];
    const props: SiteHygienePanelProps = {
        groups: [],
        deadLinks: {},
        tags: {},
        starred: [],
        visits: {},
        onOpenSite: () => {},
        onSetDeadLinks: () => {},
        onDeleteSites: () => {},
        onStarSite: () => {},
        onTagSite: () => {},
        onForgetSites: () => {},
        onNotify: () => {},
        onRunLinkCheck: (force?: boolean) => {
            checks.push(force);
        },
        ...over,
    };
    return { props, checks };
}

function mount(props: SiteHygienePanelProps) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(<SiteHygienePanel {...props} />);
    });
}

function cleanup() {
    if (root) {
        act(() => {
            root!.unmount();
        });
    }
    host?.remove();
    root = null;
    host = null;
    document.body.innerHTML = "";
    sessionStorage.clear();
}

afterEach(cleanup);

const button = (text: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(b =>
        (b.textContent || "").includes(text)
    );

const click = (el: Element) => {
    act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
};

async function flush(ms = 40) {
    await act(async () => {
        await new Promise(r => setTimeout(r, ms));
    });
}

test("失效页签内提供检测入口：点击「检测失效链接」调用 onRunLinkCheck(false)", async () => {
    const { props, checks } = setup();
    mount(props);
    const btn = button("检测失效链接");
    assert.ok(btn, "失效页签应有「检测失效链接」按钮");
    click(btn!);
    await flush(0);
    assert.deepEqual(checks, [false], "普通检测应传 force=false");
});

test("「全部重新检测」先过确认弹窗再以 force=true 执行", async () => {
    const { props, checks } = setup();
    mount(props);
    const forceBtn = button("全部重新检测");
    assert.ok(forceBtn, "应有「全部重新检测」按钮");
    click(forceBtn!);
    await flush(40); // ConfirmDialogGate 懒加载
    assert.ok((document.body.textContent || "").includes("全部重新检测？"), "应先弹确认");
    assert.deepEqual(checks, [], "确认前不许直接跑");
    const confirm = button("开始重测");
    assert.ok(confirm, "缺少确认按钮");
    click(confirm!);
    await flush(80);
    assert.deepEqual(checks, [true], "确认后以 force=true 跑一次");
});

test("死链巡检失败留痕显示在失效页签；切到重复站点页后不再显示", () => {
    const { props } = setup({
        linkSweepError: {
            task: "linkSweep",
            message: "巡检超时",
            at: "2026-12-15T02:00:00.000Z",
        },
    });
    mount(props);
    assert.ok((document.body.textContent || "").includes("死链巡检未成功"), "失效页显示巡检失败提示");
    assert.ok((document.body.textContent || "").includes("巡检超时"), "原因原样显示");
    const dupTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(el =>
        (el.textContent || "").includes("重复站点")
    );
    assert.ok(dupTab, "应有重复站点页签");
    click(dupTab!);
    assert.equal(
        (document.body.textContent || "").includes("死链巡检未成功"),
        false,
        "切到重复站点页后检测提示不显示"
    );
});

test("页签选择写入 sessionStorage 并在重挂载后恢复（搜索直达页签同一组键）", () => {
    const { props } = setup();
    mount(props);
    const dupTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(el =>
        (el.textContent || "").includes("重复站点")
    );
    assert.ok(dupTab);
    click(dupTab!);
    assert.equal(sessionStorage.getItem("navihive:tab:hygiene"), "1", "选页签要落 sessionStorage");
    // 模拟切走再回来（保留存储）
    act(() => {
        root!.unmount();
    });
    host?.remove();
    document.body.innerHTML = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(<SiteHygienePanel {...props} />);
    });
    const active = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
        el => el.getAttribute("aria-selected") === "true"
    );
    assert.ok(active?.textContent?.includes("重复站点"), "重挂载后应回到上次的重复站点页签");
});
