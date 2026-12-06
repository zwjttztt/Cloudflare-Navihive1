// src/utils/shareTarget.ts
// Web Share Target（手机分享面板）的解析。只有地址栏真的带 share-target=1 时
// App 才会动态 import 这个块，普通首访不为它买单。
import type { AddSitePrefill } from "./addSiteDeepLink";

export const SHARE_TARGET_PARAM = "share-target";

/** 从 location.search 解析分享意图；没有可识别链接就返回 null */
export function readShareTargetPrefill(search: string): AddSitePrefill | null {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    if (params.get(SHARE_TARGET_PARAM) !== "1") return null;
    const sharedUrl = (params.get("url") || "").trim();
    const text = (params.get("text") || "").trim();
    const match = /https?:\/\/[^\s"'<>]+/i.exec(sharedUrl || text);
    const url = match?.[0] || "";
    if (!url) return null;
    const title = (params.get("title") || text.replace(url, "")).trim().slice(0, 120);
    return { url, name: title || undefined };
}

/** 抹掉分享目标参数；其它查询参数保留 */
export function clearShareTargetParams(): void {
    const url = new URL(location.href);
    if (!url.searchParams.has(SHARE_TARGET_PARAM)) return;
    url.searchParams.delete(SHARE_TARGET_PARAM);
    url.searchParams.delete("title");
    url.searchParams.delete("text");
    url.searchParams.delete("url");
    history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
}
