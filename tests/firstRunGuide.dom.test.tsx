// 首运行向导：三步文案 + 两个主路径按钮必须真的回调。
import { test } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import FirstRunGuide from "../src/components/FirstRunGuide";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function mount(node: React.ReactElement) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(node));
}

function cleanup() {
    if (root) act(() => root!.unmount());
    host?.remove();
    root = null;
    host = null;
}

const byText = (text: string) =>
    [...document.querySelectorAll<HTMLElement>("button, h2, p, span")].find(el => el.textContent?.trim() === text);

test("首运行向导：三步都在，导入/新建分组/稍后各自回调", () => {
    let imported = 0;
    let added = 0;
    let dismissed = 0;
    mount(
        <FirstRunGuide
            open
            onImport={() => { imported += 1; }}
            onAddGroup={() => { added += 1; }}
            onDismiss={() => { dismissed += 1; }}
        />
    );

    assert.ok(byText("三步搭好你的导航页"), "标题缺失");
    assert.ok(byText("导入浏览器书签"));
    assert.ok(byText("建一个自己的分组"));
    assert.ok(byText("设置备份"));

    act(() => byText("导入书签")!.click());
    act(() => byText("新建分组")!.click());
    act(() => byText("稍后再说")!.click());
    assert.equal(imported, 1);
    assert.equal(added, 1);
    assert.equal(dismissed, 1);

    cleanup();
});

test("首运行向导：关闭态不渲染内容", () => {
    mount(<FirstRunGuide open={false} onImport={() => {}} onAddGroup={() => {}} onDismiss={() => {}} />);
    assert.equal(document.querySelector("#first-run-title"), null);
    cleanup();
});
