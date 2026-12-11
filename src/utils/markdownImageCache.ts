// src/utils/markdownImageCache.ts
// 图片加载结果缓存（纯 TS，无 JSX）。
//
// 与 markdownImages.tsx 分开的理由：缓存/尺寸预注入是**非组件导出**，
// 和组件放同一个文件会触发 react-refresh/only-export-components；
// 拆开后组件文件只导出 NoteImage，缓存逻辑也能独立单测。
/**
 * 图片加载结果缓存（2026-10-09 加，模块级 = 跨渲染、跨挂载复用）。
 *
 * 为什么必须有这一层：编辑区的「即时渲染」会把块整块换成 widget，widget 会随
 * 视口进出而被销毁重建。没有缓存时**每重建一次就重走一遍**：
 * 直连 <img> → 失败 → 带凭据 fetch → createObjectURL → 显示 → 卸载时 revoke。
 * 于是同一张图在编辑区里反复「没了又来」，这也是抽动的一部分。
 *
 * 缓存里除了结论还记了**图片的自然尺寸**：下次挂载时直接把 width/height 属性
 * 带上，浏览器按 aspect-ratio 预留出正确高度 —— 图还没解码完，占位高度就已经
 * 是对的，**0 → 300px 的跳变消失**，抖动的幅度也就没了。
 */
export interface ImageEntry {
    status: "ok" | "error";
    /** 成功后实际显示的地址：直连成功就是原 src，走 fetch 兜底的就是 objectURL */
    url?: string;
    width?: number;
    height?: number;
    /** 失败原因（会显示在占位上） */
    reason?: string;
}
const imageCache = new Map<string, ImageEntry>();

/** 读缓存（未命中回 null；调用方不直接碰 Map） */
export function getCachedImage(src: string): ImageEntry | null {
    return imageCache.get(src) ?? null;
}
/** 上限 64 条：笔记里图片不会太多，超了就把最旧的淘汰（blob: 的要 revoke） */
const IMAGE_CACHE_MAX = 64;
export function rememberImage(src: string, entry: ImageEntry): ImageEntry {
    const prev = imageCache.get(src);
    imageCache.delete(src);
    imageCache.set(src, entry);
    // LRU 淘汰：只对**被顶掉的** blob: 地址 revoke（缓存里的还在用，不能动）
    while (imageCache.size > IMAGE_CACHE_MAX) {
        const oldestKey = imageCache.keys().next().value as string | undefined;
        if (oldestKey === undefined || oldestKey === src) break;
        const oldest = imageCache.get(oldestKey);
        imageCache.delete(oldestKey);
        if (oldest?.url?.startsWith("blob:")) URL.revokeObjectURL(oldest.url);
    }
    if (prev?.url?.startsWith("blob:") && prev.url !== entry.url) URL.revokeObjectURL(prev.url);
    return entry;
}
/** 测试用：清空图片缓存（用例之间不能互相污染） */
export function resetImageCacheForTests(): void {
    for (const entry of imageCache.values()) {
        if (entry.url?.startsWith("blob:")) URL.revokeObjectURL(entry.url);
    }
    imageCache.clear();
}

/**
 * 用服务端元数据预注入尺寸（2026-10-11，阶段⑤）。
 *
 * 上传时 worker 已经读出 width/height 存在附件表里，但 NoteImage 之前只信
 * 本机 imageCache——换设备首开时缓存是空的，多图笔记会先塌缩再撑开。
 * 这里把「附件清单里的尺寸」提前种进缓存：首帧 `<img>` 就带 width/height，
 * 浏览器据此预留空间，跨设备首开不再跳。
 *
 * 只种「还没有缓存条目」的地址：已加载过的（有 blob: 兜底地址或真实尺寸）
 * 一律不动，避免用元数据覆盖掉运行时更准确的状态。
 */
export function seedAttachmentDimensions(
    list: ReadonlyArray<{ id: string; width?: number | null; height?: number | null }>
): number {
    let seeded = 0;
    for (const att of list) {
        if (!att?.id) continue;
        if (!Number.isFinite(att.width) || !Number.isFinite(att.height)) continue;
        if ((att.width ?? 0) <= 0 || (att.height ?? 0) <= 0) continue;
        const src = `/api/notes/attachments/${att.id}`;
        if (imageCache.has(src)) continue;
        imageCache.set(src, { status: "ok", width: att.width!, height: att.height! });
        seeded += 1;
    }
    return seeded;
}

