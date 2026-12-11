// src/utils/markdownImages.tsx
// Markdown 预览里的图片组件（R-04 拆巨型文件：从 markdownToReact.tsx 抽出）。
//
// 缓存 / 尺寸预注入在 ./markdownImageCache.ts（纯 TS）；本文件只导出组件，
// 避免 react-refresh 的 only-export-components 警告。
import { useEffect, useState } from "react";
import { getCachedImage, rememberImage, type ImageEntry } from "./markdownImageCache";

/** 图片附件是不是「本站那条需要登录的通道」—— 只有这类才值得带凭据重试 */
const isProtectedAttachment = (src: string): boolean =>
    /^\/api\/notes\/attachments\//.test(src);

/**
 * 预览里的图片（2026-10-08 第二轮，2026-10-09 加缓存与尺寸预留）。
 *
 * 三态，每一态都能在界面上看出来，不再静默空白：
 *  1. 正常：<img src> 直连（最省事，浏览器缓存也照常生效）。
 *  2. 直连失败（onError）且是本站附件 → **带凭据 fetch 一次**，拿到字节转
 *     objectURL 再显示。这条是给用户报的「上传后预览看不见图」兜底：
 *     附件 GET 挂在鉴权后面（worker/routes/data.ts:347），`<img>` 那次请求
 *     在某些部署下带不上会话（自定义域名 + 反代 / cookie 的 Secure 与
 *     SameSite 组合都可能让它变成匿名请求 → 401），而 fetch 显式带
 *     `credentials: "same-origin"` 就一定带得上。
 *     外链图片不做这一步（跨域 fetch 多半反而更糟，直接判失败）。
 *  3. 还是失败 → 虚线占位，**把状态码/原因写出来**，让人一眼看出是
 *     「图没了 / 没权限 / 断网」，而不是渲染层坏了。
 *
 * ⚠️ 结论（含成功用的地址和尺寸）进模块级缓存：编辑区的 widget 反复重建时
 * 不再重新请求、也不再从 0 高度开始撑 —— 这是「图片抽动」的第二半修复，
 * 另一半在 NoteEditorLivePreview 的 ResizeObserver。
 */
export function NoteImage({ src, alt }: { src: string; alt: string }) {
    // 初值直接读缓存：命中就能**第一帧**给出正确地址与预留高度
    const [entry, setEntry] = useState<ImageEntry | null>(() => getCachedImage(src));

    useEffect(() => {
        setEntry(getCachedImage(src));
    }, [src]);

    const remember = (next: ImageEntry) => setEntry(rememberImage(src, next));

    const retryWithCredentials = () => {
        if (!isProtectedAttachment(src)) {
            remember({ status: "error", reason: alt || src });
            return;
        }
        void (async () => {
            try {
                const response = await fetch(src, { credentials: "same-origin" });
                if (!response.ok) {
                    remember({ status: "error", reason: `${alt || src}（服务器返回 ${response.status}）` });
                    return;
                }
                const blob = await response.blob();
                // 401 的登录页 / SPA 兜底也是 200，但类型是 text/html —— 别当图显示
                if (!blob.type.startsWith("image/")) {
                    remember({ status: "error", reason: `${alt || src}（返回的不是图片：${blob.type || "未知类型"}）` });
                    return;
                }
                remember({ status: "ok", url: URL.createObjectURL(blob) });
            } catch {
                remember({ status: "error", reason: `${alt || src}（网络请求失败）` });
            }
        })();
    };

    if (entry?.status === "error") {
        return (
            <span
                data-image-failed='1'
                style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    maxWidth: "100%",
                    padding: "6px 10px",
                    border: "1px dashed rgba(128,128,128,0.5)",
                    borderRadius: 6,
                    fontSize: 12,
                    color: "rgba(128,128,128,0.9)",
                }}
            >
                ⚠️ 图片加载失败：{entry.reason}
            </span>
        );
    }
    const size = entry?.status === "ok" ? entry : null;
    return (
        <img
            src={entry?.status === "ok" && entry.url ? entry.url : src}
            alt={alt}
            loading='lazy'
            // ⚠️ 有缓存尺寸就带上：浏览器据此推出 aspect-ratio 并预留高度，
            // 图还没解码完也不会先塌成 0 再撑开（塌缩→撑开正是抖动的幅度来源）
            width={size?.width}
            height={size?.height}
            onLoad={event => {
                const img = event.currentTarget;
                if (entry?.status === "ok" && entry.width && entry.height) return;
                remember({
                    status: "ok",
                    url: entry?.url ?? src,
                    width: img.naturalWidth || undefined,
                    height: img.naturalHeight || undefined,
                });
            }}
            onError={() => {
                // 已经在用缓存地址还失败 → 图确实没了，别再循环重试
                if (entry?.status === "ok" && entry.url && entry.url !== src) {
                    remember({ status: "error", reason: alt || src });
                    return;
                }
                retryWithCredentials();
            }}
            style={{ maxWidth: "100%", height: "auto", borderRadius: 4 }}
        />
    );
}
