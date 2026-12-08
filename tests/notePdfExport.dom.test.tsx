// tests/notePdfExport.dom.test.tsx
// 「导出 PDF 没反应」的回归：printNoteAsPdf 必须**先挂 load 监听、再赋 src**，
// 且打印调用要真的发生。blob: iframe 的 load 可能在 src 赋值后的同一拍触发，
// 先赋 src 再 addEventListener 会漏掉 load —— 表现就是点了导出毫无反应。
import { test } from "node:test";
import assert from "node:assert/strict";

import { printNoteAsPdf } from "../src/utils/noteHtmlExport";

const waitFor = async (check: () => boolean, timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("等待打印 iframe 超时");
};

test("导出 PDF：load 监听先于 src，且最终调用 print()", async () => {
    const order: string[] = [];
    let loadHandler: (() => void) | null = null;
    let printed = 0;

    const frame = {
        style: {} as CSSStyleDeclaration,
        setAttribute() {},
        remove() {},
        addEventListener(type: string, handler: () => void) {
            order.push(type);
            if (type === "load") loadHandler = handler;
        },
        contentDocument: { images: [] as HTMLImageElement[] },
        contentWindow: {
            focus() {},
            print() {
                printed += 1;
                order.push("print");
            },
        },
        set src(_value: string) {
            order.push("src");
        },
    };

    const realCreate = document.createElement.bind(document);
    const realAppend = document.body.appendChild.bind(document.body);
    const realCreateObjectURL = URL.createObjectURL;
    const realRevokeObjectURL = URL.revokeObjectURL;
    const realSetTimeout = window.setTimeout;

    document.createElement = ((tag: string) =>
        tag === "iframe" ? (frame as unknown as HTMLElement) : realCreate(tag)) as typeof document.createElement;
    document.body.appendChild = ((node: Node) => {
        order.push("append");
        return node;
    }) as typeof document.body.appendChild;
    URL.createObjectURL = () => "blob:note-pdf-test";
    URL.revokeObjectURL = () => {};
    // 60 秒清理定时器在测试里不要真的挂着
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
        if ((timeout ?? 0) >= 60_000) return 0;
        return realSetTimeout(handler, timeout, ...args);
    }) as typeof window.setTimeout;

    try {
        const pending = printNoteAsPdf("标题", "# 正文");
        await waitFor(() => loadHandler !== null && order.includes("src"));

        // 关键断言：监听必须先挂上，src 才赋值
        const loadIndex = order.indexOf("load");
        const srcIndex = order.indexOf("src");
        assert.ok(loadIndex >= 0, "必须挂 load 监听");
        assert.ok(srcIndex >= 0, "必须给 iframe 赋 src");
        assert.ok(loadIndex < srcIndex, `load 监听必须早于 src：${order.join(" → ")}`);

        loadHandler!();
        await pending;
        assert.equal(printed, 1, "load 后必须调用 contentWindow.print()");
    } finally {
        document.createElement = realCreate;
        document.body.appendChild = realAppend;
        URL.createObjectURL = realCreateObjectURL;
        URL.revokeObjectURL = realRevokeObjectURL;
        window.setTimeout = realSetTimeout;
    }
});
