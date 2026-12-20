// src/hooks/useDeepLinkOpen.ts
// 站外深链（?add-site / share-target=1）与「新增」按钮的目标分组名（原 App.tsx 内的
// 一个 effect + 一个 memo，两处共用同一套「当前正在看的分组，没有就第一个」规则）。
//
// 深链只在登录后处理（参数留着，分组一到位就兑现）；兑现完立刻抹掉参数，
// 刷新不会再来一次。
import { useEffect, useMemo } from "react";
import type { Site } from "../API/http";
import type { GroupWithSites } from "../types";

export interface DeepLinkOpenArgs {
    groups: GroupWithSites[];
    activeGroupId: number | null;
    handleOpenAddSite: (groupId: number, prefill?: Partial<Site>) => void;
}

export interface DeepLinkOpenResult {
    /** 「新增」按钮上的目标分组名：让用户点之前就知道卡片会落到哪 */
    quickAddTargetName: string;
}

export function useDeepLinkOpen({
    groups,
    activeGroupId,
    handleOpenAddSite,
}: DeepLinkOpenArgs): DeepLinkOpenResult {
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const wantsAdd = params.has("add-site");
        const wantsShare = params.get("share-target") === "1";
        if (!wantsAdd && !wantsShare) return; // 普通首访不加载深链解析器
        const current =
            activeGroupId === null
                ? undefined
                : groups.find(g => g.id === activeGroupId && g.id !== undefined);
        const target = current ?? groups.find(g => g.id !== undefined);
        if (!target) return; // 分组还没加载出来：参数留着，等下一次
        let cancelled = false;
        void Promise.all([
            wantsAdd ? import("../utils/addSiteDeepLink") : Promise.resolve(null),
            wantsShare ? import("../utils/shareTarget") : Promise.resolve(null),
        ]).then(([deep, share]) => {
            if (cancelled) return;
            const prefill = deep?.readAddSitePrefill(location.search) ?? null;
            if (prefill) {
                handleOpenAddSite(target.id, prefill);
                deep?.clearAddSiteParam();
                return;
            }
            const shared = share?.readShareTargetPrefill(location.search) ?? null;
            if (shared) {
                handleOpenAddSite(target.id, shared);
                share?.clearShareTargetParams();
            }
        });
        return () => {
            cancelled = true;
        };
    }, [groups, activeGroupId, handleOpenAddSite]);

    // 「新增」按钮上的目标分组名：让用户点之前就知道卡片会落到哪
    const quickAddTargetName = useMemo(() => {
        const current =
            activeGroupId === null
                ? undefined
                : groups.find(g => g.id === activeGroupId && g.id !== undefined);
        const target = current ?? groups.find(g => g.id !== undefined);
        return target?.name ?? "";
    }, [groups, activeGroupId]);

    return { quickAddTargetName };
}
