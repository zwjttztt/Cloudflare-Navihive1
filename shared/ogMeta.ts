// shared/ogMeta.ts
// 静态 index.html 的社交卡片元信息补齐：构建期拿不到站点域名，相对路径的
// og:image / twitter:image 在微信 / QQ / X 的抓取器里可能解析不到（实测线上 HTML
// 就是 content="/icons/icon-512.png"）。两种部署形态（Worker / Node 自托管）共用
// 这份纯字符串函数，在返回 HTML 时按请求 origin 改成绝对 URL，并补 og:url / canonical。
//
// 零依赖：与 spaRoutes.ts 一样会被打进三条产物链，不能引任何运行时库。

const SOCIAL_IMAGE_RE = /<meta\b[^>]*\b(?:property|name)\s*=\s*"(?:og:image|twitter:image)"[^>]*>/gi;

/** 把 HTML 里的相对社交图片 URL 改成 origin 开头的绝对 URL，并补 og:url / canonical */
export function absoluteSocialMeta(html: string, origin: string): string {
    const base = origin.replace(/\/+$/, "");
    let out = html.replace(SOCIAL_IMAGE_RE, tag =>
        tag.replace(/content="\/([^"]*)"/i, `content="${base}/$1"`)
    );
    if (!/<meta\b[^>]*property="og:url"/i.test(out)) {
        out = insertBeforeHeadClose(out, `<meta property="og:url" content="${base}/" />`);
    }
    if (!/<link\b[^>]*rel="canonical"/i.test(out)) {
        out = insertBeforeHeadClose(out, `<link rel="canonical" href="${base}/" />`);
    }
    return out;
}

function insertBeforeHeadClose(html: string, tag: string): string {
    const at = html.indexOf("</head>");
    if (at < 0) return html;
    return html.slice(0, at) + "        " + tag + "\n    " + html.slice(at);
}
