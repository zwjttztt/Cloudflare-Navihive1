// src/utils/noteHtmlExport.ts
// 「导出 HTML / 导出 PDF」（inkstone 笔记右键菜单里的两项）。
//
// 安全边界（务必看清楚再改）：
//   - 这里用 markdown-it 的 **renderer** 产出 HTML **字符串**，只写进 Blob 文件 /
//     打印 iframe，**从不**把它赋给本页面的任何 DOM sink（innerHTML / srcdoc…）。
//     本项目的 CSP 是 enforce 的 `require-trusted-types-for 'script'`，页面内
//     innerHTML 一律被封死 —— 但「生成一个文件让浏览器下载/打印」不经过那些
//     sink，Trusted Types 管不到（它只保护页面内的注入点）。
//   - markdown-it 默认开启 html:false，原始 HTML 会被转义，不会把用户笔记里的
//     `<script>` 带进导出文件。
//
// markdown-it 必须动态 import：它只进懒加载 chunk（与预览层同一个模块缓存，
// 首次导出才真正下载）。插件集合要和 markdownToReact 那边**尽量**对齐，
// 但 renderer 侧很多规则由那边自绘（任务列表/高亮/标注块…），导出允许退化 ——
// 这是「文件里少一点样式」与「页面白屏」之间的取舍，选前者。

import { buildNoteMarkdown, downloadTextFile, safeFileName } from "./noteExport";
import type { MarkdownIt } from "markdown-it";

/** 延迟加载一个配好插件的 markdown-it 实例（导出专用） */
let exporterPromise: Promise<MarkdownIt> | null = null;
function loadExporter(): Promise<MarkdownIt> {
    if (!exporterPromise) {
        exporterPromise = Promise.all([
            import("markdown-it"),
            // 脚注与预览层对齐（markdown-it-footnote 是纯 renderer 插件，导出完整可用）。
            // 类型走 src/vite-env.d.ts 里的本地声明（插件不带 .d.ts，旧的
            // @types/markdown-it-footnote 依赖的是 markdown-it 15 之前的旧类型包）。
            import("markdown-it-footnote"),
        ]).then(([{ default: MarkdownItCtor }, { default: footnote }]) => {
            // breaks: true —— 与编辑器所见一致：用户在笔记里逐行记账号/链接（单换行），
            // CommonMark 默认会把单换行折叠成空格，导出后就揉成一行，与屏幕上的多行不符
            // （2026-12-09 用户截图反馈）。预览层 markdownToReact 已同步为 true
            // （v40.3.1），三处（编辑器 / 预览 / 导出）现在是同一套换行观感。
            const md = new MarkdownItCtor({ html: false, linkify: true, breaks: true });
            // 与预览层同步：markdown-it 15 起 linkify-it 6 默认不再识别裸域名
            // （fuzzyLink 默认 false），显式开启以保持 v14 的行为（见 markdownToReact.tsx）。
            md.linkify.set({ fuzzyLink: true });
            return md.use(footnote);
        });
    }
    return exporterPromise;
}

/** 把正文渲染成 HTML 片段（<body> 里那部分） */
export async function renderNoteHtmlBody(content: string): Promise<string> {
    const md = await loadExporter();
    // 标题并进正文：导出的 .md 也这么干（buildNoteMarkdown），两边口径一致
    const tokens = md.parse(buildNoteMarkdown("", content), {});
    const cache = new Map<string, Promise<string>>();
    const pending: Promise<void>[] = [];
    const visit = (items: typeof tokens) => {
        for (const token of items) {
            if (token.type === "image") {
                const src = String(token.attrGet("src") ?? "");
                if (/^\/api\/notes\/attachments\/[0-9a-z-]+$/.test(src)) {
                    let result = cache.get(src);
                    if (!result) {
                        result = fetch(src, { credentials: "same-origin", cache: "no-store" }).then(async response => {
                            if (!response.ok) throw new Error("导出图片失败，请检查附件是否仍存在");
                            const blob = await response.blob();
                            if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(blob.type)) throw new Error("附件不是可导出的图片");
                            return await new Promise<string>((resolve, reject) => {
                                const reader = new FileReader();
                                reader.onload = () => resolve(String(reader.result));
                                reader.onerror = () => reject(new Error("读取导出图片失败"));
                                reader.readAsDataURL(blob);
                            });
                        });
                        cache.set(src, result);
                    }
                    pending.push(result.then(url => { token.attrSet("src", url); }));
                }
            }
            if (token.children) visit(token.children);
        }
    };
    visit(tokens);
    await Promise.all(pending);
    return md.renderer.render(tokens, md.options, {});
}

/** 导出文档的公共外壳（内联样式，离线打开也有基本排版） */
function wrapHtmlDocument(title: string, body: string): string {
    const safeTitle = (title || "未命名笔记")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${safeTitle}</title>
<style>
  /* 同时认 body（.html 文件）和 #nh-pdf-root（PDF 的 SVG foreignObject 容器）——
     SVG 里没有 body 元素，只写 body 会把字体/边距/颜色全丢掉，导出与预览长得不一样。 */
  body, #nh-pdf-root { max-width: 820px; margin: 40px auto; padding: 0 24px;
         font: 16px/1.75 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
         color: #1f2328; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.35; font-weight: 600; margin: 1.2em 0 0.4em; }
  h1 { font-size: 1.75em; }
  h2 { font-size: 1.42em; }
  h3 { font-size: 1.2em; }
  h4 { font-size: 1.06em; }
  h5 { font-size: 1em; }
  h6 { font-size: 0.95em; }
  p, ul, ol, pre, blockquote, table { margin: 0 0 12px; }
  pre { background: #f6f8fa; padding: 14px; border-radius: 10px; overflow: auto; }
  code { font-family: ui-monospace, Consolas, monospace; font-size: 0.92em; }
  blockquote { border-left: 3px solid #d0d7de; margin: 0 0 12px; padding: 2px 0 2px 14px; color: #57606a; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #d0d7de; padding: 6px 10px; }
  img { max-width: 100%; }
  a { color: #0969da; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

/**
 * 导出 .html 文件。返回文件名（调用方拿去弹提示）。
 * ⚠️ 等待解析完成是异步的：markdown-it 是动态 import 的。
 */
export async function exportNoteAsHtml(title: string, content: string): Promise<string> {
    const body = await renderNoteHtmlBody(content);
    const name = `${safeFileName(title)}.html`;
    downloadTextFile(name, wrapHtmlDocument(title, body), "text/html");
    return name;
}

/**
 * 把渲染好的 HTML 装进一个**离屏 iframe**（blob: URL），等样式/图片都就绪后
 * 把 body 交给调用方。导出 PDF 与打印回退共用这一套，避免两份加载逻辑漂移。
 *
 * 为什么用 iframe 而不是直接 innerHTML：本站 CSP 开了
 * `require-trusted-types-for 'script'`，innerHTML 是被封死的 sink；iframe.src 走
 * blob URL 是导航而不是注入。iframe 还让导出样式与页面样式天然隔离。
 *
 * ⚠️ iframe 必须带 sandbox：blob URL 继承创建者的源，于是这个 iframe
 * **与本站同源** —— 笔记内容里的 <script> / 自动提交的表单 / 指向外站的 img
 * 都能以本站身份跑起来（读同源数据、带着本站 cookie 出网）。
 * 取值是**最小可用组合**而不是 `sandbox=""`：
 *   - `allow-same-origin`：必须留。没有它 iframe 是透明源，父页面访问
 *     contentDocument / contentWindow 会被当成跨域直接抛 SecurityError；
 *   - `allow-modals`：打印回退要用 contentWindow.print()；
 *   - 刻意**不给** `allow-scripts`：笔记里就算夹了 <script>，在沙箱里也是死的；
 *   - 刻意**不给** `allow-forms` / `allow-popups` / `allow-top-navigation`。
 */
async function mountRenderedFrame(
    html: string,
    width = 820
): Promise<{ frame: HTMLIFrameElement; cleanup: () => void }> {
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const frame = document.createElement("iframe");
    frame.style.position = "fixed";
    // 不能 visibility:hidden —— html2canvas 会按计算样式把内容画成空白。
    // 移到视口外 + opacity:0 既看不见，也保留完整布局。
    frame.style.left = "-10000px";
    frame.style.top = "0";
    frame.style.width = `${width}px`;
    frame.style.height = "600px";
    frame.style.border = "0";
    frame.style.opacity = "0";
    frame.style.pointerEvents = "none";
    frame.setAttribute("aria-hidden", "true");
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");

    let cleaned = false;
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        frame.remove();
        URL.revokeObjectURL(url);
    };

    try {
        await new Promise<void>((resolve, reject) => {
            // ⚠️ 监听必须先于 src：blob: iframe 的 load 可能在 src 赋值后的同一拍触发，
            // 先赋 src 再 addEventListener 会漏掉这一次 load —— 表现就是「点导出 PDF 没反应」。
            const timer = window.setTimeout(() => {
                reject(new Error("导出页面加载超时，请重试"));
            }, 10_000);
            frame.addEventListener(
                "load",
                () => {
                    void (async () => {
                        try {
                            const doc = frame.contentDocument;
                            if (!doc) throw new Error("无法读取导出页面（浏览器拦截了 iframe）");
                            const images = Array.from(doc.images ?? []);
                            await Promise.all(images.map(image => image.decode?.().catch(() => undefined)));
                            // html2canvas 需要真实高度；先把 iframe 撑到内容高度再交出去
                            const height = Math.max(
                                doc.documentElement?.scrollHeight ?? 0,
                                doc.body?.scrollHeight ?? 0,
                                1
                            );
                            frame.style.height = `${height}px`;
                            // 给布局一帧时间稳定（图片 decode 后高度可能刚变）
                            await new Promise(resolveLayout => window.setTimeout(resolveLayout, 30));
                            window.clearTimeout(timer);
                            resolve();
                        } catch (error) {
                            window.clearTimeout(timer);
                            reject(error);
                        }
                    })();
                },
                { once: true }
            );
            frame.addEventListener(
                "error",
                () => {
                    window.clearTimeout(timer);
                    reject(new Error("导出页面加载失败，请重试"));
                },
                { once: true }
            );
            frame.src = url;
            document.body.appendChild(frame);
        });
    } catch (error) {
        cleanup();
        throw error;
    }

    return { frame, cleanup };
}

/** 把一张长画布按 A4 高度切片写进 PDF（同一张图用负 y 偏移续页）。
 *  导出是为了 tests/notePdfExport.dom.test.tsx 的分页回归——纯几何计算，不碰 DOM。 */
export function addCanvasToPdf(
    pdf: import("jspdf").jsPDF,
    canvas: HTMLCanvasElement,
    margin = 24
): void {
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentWidth = pageWidth - margin * 2;
    const contentHeight = pageHeight - margin * 2;
    const imageHeight = (canvas.height * contentWidth) / canvas.width;
    const data = canvas.toDataURL("image/jpeg", 0.92);

    let rendered = 0;
    while (rendered < imageHeight) {
        if (rendered > 0) pdf.addPage();
        pdf.addImage(data, "JPEG", margin, margin - rendered, contentWidth, imageHeight);
        rendered += contentHeight;
    }
}

/**
 * 把离屏 iframe 的 body 序列化成 SVG foreignObject → data URL 图片 → canvas。
 *
 * ⚠️ 为什么**不用 html2canvas**（2026-12-09 实测根因）：
 * html2canvas 内部 `toIFrame()` 会调 `iframe.contentDocument.write(html)` 复制 DOM；
 * 本站 CSP 的 `require-trusted-types-for 'script'` 禁止裸字符串写 Document，
 * 在真实浏览器里稳定抛 `This document requires 'TrustedHTML' assignment`，
 * 于是 PDF 主路径必然失败、只能回退打印对话框 —— 用户看到的就是「导出 PDF 弹出打印框」。
 * 之前离线探针（无 CSP）跑通是假象；本次用真实 CSP + 真实产物在 Chrome 复现才抓到。
 *
 * foreignObject 路线完全不碰 document.write / innerHTML：
 *   - XMLSerializer 序列化 body（XHTML 命名空间）；
 *   - 包进 SVG `<foreignObject>`，转 data URL 交给 Image.decode()；
 *   - drawImage 到 canvas，jsPDF 只管分页。
 * 浏览器用系统字体渲染中文，零字体配置；CSP 的 img-src 已放行 data:。
 *
 * 外链图片替换成 `[图片]` 文本占位：SVG 以 data URL 加载时跨域图片既可能渲染失败，
 * 也可能污染 canvas 让 toDataURL 抛 SecurityError。私有附件在 renderNoteHtmlBody
 * 里已转成 data:image/... 内联，不受影响。
 */
function escapeXml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 供测试断言：body → SVG 文档（不含 data URL 前缀） */
export function buildNoteSvg(doc: Document, width = 820): { svg: string; height: number } {
    const body = doc.body.cloneNode(true) as HTMLElement;
    body.querySelectorAll("img").forEach(image => {
        const src = image.getAttribute("src") ?? "";
        if (!/^data:image\//i.test(src)) {
            // 外链图：SVG data URL 里不可靠，同时可能污染 canvas
            const placeholder = doc.createTextNode(`[图片：${image.getAttribute("alt") || "外链"}]`);
            image.replaceWith(placeholder);
        }
    });
    const markup = new XMLSerializer().serializeToString(body);
    const css = Array.from(doc.querySelectorAll("style"))
        .map(style => style.textContent ?? "")
        .join("\n");
    // 高度用 documentElement 兜底：body 有 40px 上下 margin，body.scrollHeight 不含
    // 自身 margin，只取它会把顶部/底部裁掉（长笔记尤其明显）。
    const height = Math.max(
        doc.documentElement?.scrollHeight ?? 0,
        doc.body.scrollHeight,
        1
    );
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<foreignObject width="100%" height="100%">` +
        `<div id="nh-pdf-root" xmlns="http://www.w3.org/1999/xhtml">` +
        `<style>${escapeXml(css)}</style>${markup}</div></foreignObject></svg>`;
    return { svg, height };
}

async function renderBodyToCanvas(doc: Document, width = 820): Promise<HTMLCanvasElement> {
    const { svg, height } = buildNoteSvg(doc, width);
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("导出页面渲染为空");

    // Chrome canvas 单边上限 32767px；超长笔记按比例缩小，保住导出可用性
    const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1), 32767 / Math.max(height, width));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器不支持 canvas，无法生成 PDF");
    ctx.scale(scale, scale);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    return canvas;
}

/**
 * 直接下载 PDF 文件（不是打开打印对话框）。
 *
 * 位图方案而非 jsPDF.text()：笔记是中文，jsPDF 内置字体不含 CJK，
 * 要嵌字体得额外带几 MB 字体文件；浏览器自己渲染系统字体，零字体配置。
 * jsPDF **动态 import**：只在用户点「导出 PDF」时下载，不进首屏包。
 *
 * 生成失败时**不再回退打印对话框**（用户明确要求「导出 PDF 就是下载文件」）：
 * 错误原样抛出，由菜单提示「导出失败：<原因>」，不静默失败也不弹打印框。
 */
export interface PdfExportResult {
    fileName: string;
    method: "download" | "print";
}

export async function exportNoteAsPdf(title: string, content: string): Promise<PdfExportResult> {
    const body = await renderNoteHtmlBody(content);
    const html = wrapHtmlDocument(title, body);
    const fileName = `${safeFileName(title)}.pdf`;
    const { frame, cleanup } = await mountRenderedFrame(html);

    try {
        const doc = frame.contentDocument;
        if (!doc?.body) throw new Error("导出页面没有可渲染的内容");
        const canvas = await renderBodyToCanvas(doc);
        if (!canvas.width || !canvas.height) throw new Error("导出的页面是空的");
        const { jsPDF } = await import("jspdf");
        const pdf = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4", compress: true });
        addCanvasToPdf(pdf, canvas);
        pdf.save(fileName);
        return { fileName, method: "download" };
    } finally {
        cleanup();
    }
}

/**
 * 打印：把 HTML 装进离屏 iframe 后调 contentWindow.print()。
 *
 * 仅保留给「显式要求打印」的入口/回归测试；`exportNoteAsPdf` 不再回退到这里
 * —— 用户要的是「点导出 PDF 就下载文件」，不是弹打印对话框。
 */
export async function printNoteAsPdf(title: string, content: string): Promise<void> {
    const body = await renderNoteHtmlBody(content);
    const html = wrapHtmlDocument(title, body);
    const { frame, cleanup } = await mountRenderedFrame(html);
    try {
        const win = frame.contentWindow;
        if (!win || typeof win.print !== "function") {
            throw new Error("当前浏览器不支持打印");
        }
        win.focus();
        // Chrome 会同步阻塞到打印对话框关闭；Safari 可能异步。
        win.print();
    } catch (error) {
        cleanup();
        throw error;
    }
    // 多留一拍再清理：Safari 的 print 返回时对话框可能还没关。
    const cleanupTimer = window.setTimeout(cleanup, 60_000);
    (cleanupTimer as unknown as { unref?: () => void }).unref?.();
}
