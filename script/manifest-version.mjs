/**
 * 给构建产物里的 manifest.webmanifest 图标 URL 追加发布版本号（`?v=<version>`）。
 *
 * 为什么不能只改源文件 public/manifest.webmanifest：它是静态文件，
 * 源文件同时被 script/sync-brand.mjs 与 tests/brand.test.ts 当作「品牌真源」读取，
 * 不该写死版本号；而 PWA 图标的缓存由浏览器 + CDN 按 URL 记，
 * 换图时 URL 不变就会最多滞后 7 天（`/icons/*` 在 _headers 里是 7 天缓存）。
 *
 * 所以由 vite.config.ts 的 versionedIcons 插件在构建末尾对产物改写：
 *   - 源文件保持干净（品牌测试照常读）；
 *   - 产物里每个 icon.src 带 `?v=<包版本>`，一次发布一个新 URL；
 *   - 已有查询串时用 `&` 连接，已有 `v=` 参数则就地替换（函数幂等）。
 *
 * 纯函数，单测在 tests/manifestVersion.test.ts。
 */

/** 已有 `v=` 查询参数（位于 `?` 或 `&` 之后，到下一个 `&` / `#` 结尾） */
const V_PARAM_RE = /([?&])v=[^&#]*/;

/**
 * @param {string} jsonText manifest.webmanifest 原文
 * @param {string} version 发布版本号（package.json 的 version）
 * @returns {string} 改写后的 JSON 文本
 */
export function versionManifestIcons(jsonText, version) {
    if (!version) return jsonText;
    const manifest = JSON.parse(jsonText);
    if (!manifest || typeof manifest !== "object" || !Array.isArray(manifest.icons)) {
        return jsonText;
    }
    const encoded = encodeURIComponent(version);
    const icons = manifest.icons.map(icon => {
        if (!icon || typeof icon !== "object" || typeof icon.src !== "string") return icon;
        const src = icon.src;
        const nextSrc = V_PARAM_RE.test(src)
            ? src.replace(V_PARAM_RE, `$1v=${encoded}`)
            : `${src}${src.includes("?") ? "&" : "?"}v=${encoded}`;
        return nextSrc === src ? icon : { ...icon, src: nextSrc };
    });
    return `${JSON.stringify({ ...manifest, icons }, null, 4)}\n`;
}
