// src/utils/iconApi.ts
// 图标 API 地址解析：把配置里的模板（含 {domain} 等占位符）与站点链接组合成可直接使用的图标 URL

// 默认图标 API：不填时用这个
/**
 * 默认**不启用**第三方图标服务。
 *
 * 原因与 DEFAULT_THUMB_API 同一条：取图标会把「用户保存了哪些域名」发给第三方。
 * 默认路径只走「站点自带图标 → 同源 /api/icon 代理抓站点自己的 favicon」，
 * 想用聚合服务的人在设置里显式填模板（输入框占位提示就是 SUGGESTED_ICON_API）。
 */
export const DEFAULT_ICON_API = "";

/** 设置页输入框的占位提示：想让用户直接照填的推荐模板，不是默认值 */
export const SUGGESTED_ICON_API =
    "https://www.faviconextractor.com/favicon/{domain}?larger=true";

// 缩略图 API 的推荐模板：**不是默认值**，只作为设置里那一栏的占位提示，
// 用户想用的话可以直接照着填。用 thum.io 的免密钥接口，它能吃未经 URL 编码的完整链接
// （模板里的 {url} 是原样替换的，换需要编码的服务会对不上）。
//
// 之所以不设成默认值：启用缩略图等于把每个站点的链接交给第三方去截图，卡片一进视野就发请求，
// 这种事不该开箱即用。默认留空，想要的人自己开。
export const DEFAULT_THUMB_API = "https://image.thum.io/get/width/640/crop/400/{url}";

/**
 * 从站点链接中提取域名（含子域，例如 www.example.com）
 * 链接非法时返回空字符串
 */
export function getDomainFromUrl(siteUrl: string): string {
    const raw = (siteUrl || "").trim();
    if (!raw) return "";

    try {
        return new URL(raw).hostname;
    } catch {
        // 已经写了协议却解析不了，说明这就是个坏链接 —— 别再补一次协议，
        // 否则 "http://" 会被当成域名 "http"，拼出一个看着合法其实没意义的图标地址
        if (raw.includes("://")) return "";
        // 用户可能只填了 example.com，容错补一个协议再试
        try {
            return new URL(`https://${raw}`).hostname;
        } catch {
            return "";
        }
    }
}

/**
 * 按配置的模板生成图标 URL
 *
 * 支持的占位符：
 *   {domain} / {host} → 完整主机名（含子域，如 www.yunso.net）
 *   {origin}          → 协议 + 主机名（如 https://www.yunso.net）
 *   {url}             → 站点完整链接
 *
 * 模板为空 = 不启用第三方图标服务（返回空字符串）；站点链接非法同样返回空。
 */
export function resolveIconApiUrl(template: string, siteUrl: string): string {
    const tpl = (template || "").trim();
    if (!tpl) return "";
    const domain = getDomainFromUrl(siteUrl);
    if (!domain) return "";

    let origin = `https://${domain}`;
    try {
        origin = new URL(siteUrl).origin;
    } catch {
        // 忽略：用兜底 origin
    }

    return tpl
        .replace(/\{domain\}/gi, domain)
        .replace(/\{host\}/gi, domain)
        .replace(/\{origin\}/gi, origin)
        .replace(/\{url\}/gi, siteUrl);
}
