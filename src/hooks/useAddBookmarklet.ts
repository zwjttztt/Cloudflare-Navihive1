// src/hooks/useAddBookmarklet.ts
// bookmarklet：/?add=<url>&name=<title> 直接进「新增网站」并预填（原 App.tsx 内的 effect）。
//
// 只在登录后处理（未登录时参数留着，登录回来再消费）；处理完清掉参数，
// 避免刷新重复弹窗。
import { useEffect } from "react";
import type { Site } from "../API/http";
import type { GroupWithSites } from "../types";

export interface AddBookmarkletArgs {
    isAuthenticated: boolean;
    groups: GroupWithSites[];
    handleOpenAddSite: (groupId: number, prefill?: Partial<Site>) => void;
}

export function useAddBookmarklet({
    isAuthenticated,
    groups,
    handleOpenAddSite,
}: AddBookmarkletArgs): void {
    useEffect(() => {
        if (!isAuthenticated) return;
        const params = new URLSearchParams(window.location.search);
        const add = params.get("add");
        if (!add) return;
        let parsed: URL;
        try {
            parsed = new URL(add);
        } catch {
            return;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
        const title = params.get("name") || "";
        // 必须落到一个具体分组：没有分组时先不弹新增（用户需要先建组）。
        const targetGroup = groups[0]?.id;
        if (typeof targetGroup !== "number") return;
        handleOpenAddSite(targetGroup, { url: parsed.toString(), ...(title ? { name: title } : {}) });
        params.delete("add");
        params.delete("name");
        const next = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
        window.history.replaceState(null, "", next);
    }, [isAuthenticated, groups, handleOpenAddSite]);
}
