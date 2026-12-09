// tests/notePdfExport.dom.test.tsx
// 「导出 PDF 没反应」的回归：printNoteAsPdf 必须**先挂 load 监听、再赋 src**，
// 且打印调用要真的发生。blob: iframe 的 load 可能在 src 赋值后的同一拍触发，
// 先赋 src 再 addEventListener 会漏掉 load —— 表现就是点了导出毫无反应。
import { test } from "node:test";
import assert from "node:assert/strict";

import { printNoteAsPdf, addCanvasToPdf, buildNoteSvg } from "../src/utils/noteHtmlExport";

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

// ---------------------------------------------------------------------------
// addCanvasToPdf 分页回归：jsPDF 只被「导出 PDF」动态 import，真实 new jsPDF()
// 在测试环境里跑不动，这里用形状一致的假 pdf 验证分页几何 —— A4 pt 口径
// （595×842，margin 24）下切片数量与每页负 y 偏移必须与公式一致。
// ---------------------------------------------------------------------------
type AddImageCall = {
    format: string;
    x: number;
    y: number;
    width: number;
    height: number;
};

function makeFakePdf() {
    const addImageCalls: AddImageCall[] = [];
    let pages = 1;
    const pdf = {
        internal: { pageSize: { getWidth: () => 595, getHeight: () => 842 } },
        addPage() {
            pages += 1;
        },
        addImage(_data: string, format: string, x: number, y: number, width: number, height: number) {
            addImageCalls.push({ format, x, y, width, height });
        },
    };
    return { pdf: pdf as unknown as import("jspdf").jsPDF, calls: addImageCalls, pageOf: () => pages };
}

function makeFakeCanvas(height: number) {
    return {
        width: 820,
        height,
        toDataURL: () => "data:image/jpeg;base64,ZmFrZQ==",
    } as unknown as HTMLCanvasElement;
}

test("分页：短内容一页放得下，不追加新页", () => {
    const { pdf, calls, pageOf } = makeFakePdf();
    // imageHeight = 1000 × 547 / 820 ≈ 667 < contentHeight 794
    addCanvasToPdf(pdf, makeFakeCanvas(1000));
    assert.equal(calls.length, 1, "单页内容只画一次");
    assert.equal(pageOf(), 1, "不追加新页");
    assert.equal(calls[0].format, "JPEG");
    assert.equal(calls[0].x, 24);
    assert.equal(calls[0].y, 24);
    // 宽度按内容宽铺满：595 - 24×2 = 547
    assert.ok(Math.abs(calls[0].width - 547) < 0.01, `内容宽应为 547，实际 ${calls[0].width}`);
});

test("分页：长内容按 A4 高度切片，第二页用负 y 偏移续接", () => {
    const { pdf, calls, pageOf } = makeFakePdf();
    // imageHeight = 2000 × 547 / 820 ≈ 1334 > 794 → 两页
    addCanvasToPdf(pdf, makeFakeCanvas(2000));
    assert.equal(calls.length, 2, "超出 A4 高度必须切片");
    assert.equal(pageOf(), 2, "追加一个新页");
    const imageHeight = (2000 * 547) / 820;
    // 第一页：y = margin - 0
    assert.ok(Math.abs(calls[0].y - 24) < 0.01, `第一页 y 应为 24，实际 ${calls[0].y}`);
    // 第二页：y = margin - contentHeight（负偏移把画布往上顶）
    assert.ok(Math.abs(calls[1].y - (24 - 794)) < 0.01, `第二页 y 应为 ${24 - 794}，实际 ${calls[1].y}`);
    // 两页画的是同一张图（同一 data URL），高度都是整张图映射后的高度
    assert.ok(Math.abs(calls[0].height - imageHeight) < 0.01);
    assert.ok(Math.abs(calls[1].height - imageHeight) < 0.01);
});

test("分页：恰好略超一页高度时只多一页，不多出空白页", () => {
    const { pdf, calls, pageOf } = makeFakePdf();
    // imageHeight 略超 contentHeight 794（浮点上取 794.5）→ 恰好 2 页：
    // 第 1 页画 0~794、第 2 页只画 0.5 的尾巴；实现是 while (rendered < imageHeight)，
    // 此时 rendered=1588 ≥ imageHeight 退出，不得产生只有空白的第三页。
    const height = (794.5 * 820) / 547;
    addCanvasToPdf(pdf, makeFakeCanvas(height));
    assert.equal(calls.length, 2);
    assert.equal(pageOf(), 2, "略超一页只得两页，不得出现空白第三页");
});

// ---------------------------------------------------------------------------
// 「导出 PDF 弹打印框」根因回归（2026-12-09）：
// html2canvas 内部 document.write 被本站 CSP 的 require-trusted-types-for 拦下，
// 主路径必失败 → 回退打印。改用 SVG foreignObject 序列化，完全不碰 document.write。
// ---------------------------------------------------------------------------
test("渲染路径：body 序列化进 SVG foreignObject，绝不依赖 document.write", () => {
    const doc = document.implementation.createHTMLDocument("笔记");
    doc.head.appendChild(Object.assign(document.createElement("style"), {
        textContent: "body { color: #1f2328 } & <tag>",
    }));
    doc.body.innerHTML =
        '<h1>标题 &amp; 链接</h1>' +
        '<img src="data:image/png;base64,iVBORw0KGgo=" alt="私有附件">' +
        '<img src="https://example.com/external.png" alt="外链图">' +
        '<p>正文 https://home.zwjttzt.com</p>';

    const { svg } = buildNoteSvg(doc);
    assert.ok(svg.includes("<foreignObject"), "必须走 foreignObject，不用 html2canvas 的 document.write");
    assert.ok(svg.includes('xmlns="http://www.w3.org/1999/xhtml"'), "XHTML 命名空间必须在");
    assert.ok(svg.includes("私有附件") && svg.includes("data:image/png"), "私有附件 data URL 必须内联保留");
    assert.ok(svg.includes("[图片：外链图]"), "外链图必须换成文本占位，防止污染 canvas");
    assert.ok(!svg.includes("https://example.com/external.png"), "外链图 URL 不得留在 SVG 里");
    assert.ok(svg.includes("&amp; &lt;tag&gt;"), "CSS 必须做 XML 转义");
    assert.ok(svg.includes("标题 &amp; 链接"), "正文 XML 序列化保留转义");
});

test("导出渲染：单换行必须保留为 <br>（与编辑器逐行书写一致）", async () => {
    const { renderNoteHtmlBody } = await import("../src/utils/noteHtmlExport");
    const html = await renderNoteHtmlBody("webdav阿里云导入.json\n百度网盘导入.json\n\n第二段\n第三行");
    assert.ok(html.includes("<br"), `单换行必须转成 <br>，实际输出：${html}`);
    assert.ok(!html.includes("webdav阿里云导入.json\n百度网盘导入.json"), "不得把两行折叠成带换行的同一段");
});

test("导出渲染：SVG 容器带 #nh-pdf-root，body 样式才能作用到 foreignObject 里", () => {
    const doc = document.implementation.createHTMLDocument("笔记");
    doc.head.appendChild(Object.assign(document.createElement("style"), {
        textContent: "body, #nh-pdf-root { font: 16px/1.75 sans-serif; }",
    }));
    doc.body.textContent = "正文";
    const { svg } = buildNoteSvg(doc);
    assert.ok(svg.includes('id="nh-pdf-root"'), "容器必须带 id，否则 SVG 里样式全丢");
});
