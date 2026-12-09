// tests/noteSoftBreak.dom.test.tsx
// 「预览 == 导出 == 编辑器」的换行一致性（2026-12-09）：
// 用户在笔记里逐行记账号/链接（单换行），预览必须保留换行（<br>），
// 不能像 CommonMark 默认那样把单换行折叠成空格。
// 导出侧已在 v40.2.3 改成 breaks: true；这里守预览侧，防止两边再漂。
import { test } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderMarkdownToReact } from "../src/utils/markdownToReact";
import { UIPrefsProvider } from "../src/context/UIPrefsContext";

async function renderToDom(md: string): Promise<HTMLElement> {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const node = await renderMarkdownToReact(md);
    const root = createRoot(host);
    act(() => {
        root.render(<UIPrefsProvider>{node}</UIPrefsProvider>);
    });
    return host;
}

test("预览：单换行保留为 <br>，两行不并成一段", async () => {
    const host = await renderToDom("webdav阿里云导入.json\n百度网盘导入.json");
    assert.ok(host.querySelector("br"), "单换行必须渲染成 <br>（breaks: true）");
    const paragraphs = host.querySelectorAll("p");
    assert.equal(paragraphs.length, 1, "仍是一段，但段内有换行");
    assert.ok(
        (paragraphs[0].textContent || "").includes("webdav阿里云导入.json"),
        "第一行文字要在"
    );
    assert.ok(
        (paragraphs[0].textContent || "").includes("百度网盘导入.json"),
        "第二行文字要在"
    );
});

test("预览：空行仍然是分段（不能被 breaks 揉成一段）", async () => {
    const host = await renderToDom("第一段\n\n第二段");
    assert.equal(host.querySelectorAll("p").length, 2, "空行要分段");
});
