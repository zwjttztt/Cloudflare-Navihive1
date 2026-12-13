/**
 * 分享页社交预览（P0-1）。
 *
 * 分享路由 /s/<token>、/sg/<token> 都是 SPA 外壳，标题恒为「Navihive 导航站」，
 * 且 index.html 只有 twitter:*、没有 og:* / canonical —— 发到 IM 里只有一个裸链接。
 * 这里只做两件纯事：
 *   1. 识别分享路径并取出 token（严格 64 位小写 hex，与分享 API 的校验一致）；
 *   2. 把 OG / Twitter / canonical 标签插进 </head> 前。
 *
 * ⚠️ 隐私：设了口令的分享**不能**把标题写进 meta —— 那等于绕过口令泄露内容名。
 *    有 password 时统一降级成「受保护的分享」。
 * ⚠️ 仍保持 noindex：OG 只影响预览，不改变 robots.txt / X-Robots-Tag 的私密定位。
 */

export type ShareKind = "note" | "group";

export interface ShareMeta {
    kind: ShareKind;
    title: string;
    description?: string;
    /** 设了口令：标题/摘要一律降级，不泄露内容 */
    passwordProtected?: boolean;
}

export function parseSharePath(pathname: string): { kind: ShareKind; token: string } | null {
    const m = /^\/(s|sg)\/([a-f0-9]{64})$/.exec(pathname);
    if (!m) return null;
    return { kind: m[1] === "s" ? "note" : "group", token: m[2] };
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** 标题/摘要做长度与换行收敛，避免 meta 里出现换行或超长串 */
function clean(value: string, max: number): string {
    return value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** 把 Markdown 压成一段纯文本摘要（粗粒度够用，不追求完整解析） */
export function summarizeForMeta(content: string, max = 120): string {
    const text = content
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/^[>\s]*[#*+-]+\s*/gm, "")
        .replace(/[*_~]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    return clean(text, max);
}

export function buildShareMetaTags(meta: ShareMeta, url: string, imageUrl: string): string {
    const protectedShare = meta.passwordProtected === true;
    const title = protectedShare ? "受保护的分享" : clean(meta.title || "分享", 70);
    const desc = protectedShare
        ? "该分享需要访问口令 · Navihive"
        : clean(meta.description || `${title} · Navihive`, 120);
    const image = imageUrl.replace(/\/$/, "") + "/icons/icon-512.png";
    const canonical = url.split("#")[0];

    const tags = [
        `<meta property="og:type" content="article" />`,
        `<meta property="og:site_name" content="Navihive" />`,
        `<meta property="og:title" content="${escapeHtml(title)}" />`,
        `<meta property="og:description" content="${escapeHtml(desc)}" />`,
        `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
        `<meta property="og:image" content="${escapeHtml(image)}" />`,
        `<meta name="twitter:card" content="summary_large_image" />`,
        `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
        `<meta name="twitter:description" content="${escapeHtml(desc)}" />`,
        `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
        `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    ].join("\n        ");

    return tags;
}

/** 在 </head> 前插入；找不到 head 时原样返回（宁可无预览，也不能吐坏 HTML） */
export function injectShareMeta(html: string, tags: string): string {
    const at = html.indexOf("</head>");
    if (at < 0) return html;
    return html.slice(0, at) + "        " + tags + "\n    " + html.slice(at);
}
