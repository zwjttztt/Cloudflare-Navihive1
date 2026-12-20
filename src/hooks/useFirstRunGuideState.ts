// src/hooks/useFirstRunGuideState.ts
// 首运行向导的状态（原 App.tsx 内的 state + effect + 三个回调）。
//
// 触发条件：登录后库里一个分组都没有时弹一次。写一次性标记，
// 以后把分组删空也不会再弹（否则清理数据会被当新用户）。
import { useCallback, useEffect, useState } from "react";

export const FIRST_RUN_KEY = "navihive:firstRunDone";

export interface FirstRunGuideStateArgs {
    loading: boolean;
    isAuthenticated: boolean;
    groupCount: number;
    onOpenBookmarkImport: () => void;
    onOpenAddGroup: () => void;
}

export interface FirstRunGuideStateResult {
    showFirstRun: boolean;
    dismissFirstRun: () => void;
    importFromFirstRun: () => void;
    addGroupFromFirstRun: () => void;
}

export function useFirstRunGuideState({
    loading,
    isAuthenticated,
    groupCount,
    onOpenBookmarkImport,
    onOpenAddGroup,
}: FirstRunGuideStateArgs): FirstRunGuideStateResult {
    const [showFirstRun, setShowFirstRun] = useState(false);
    useEffect(() => {
        if (loading || !isAuthenticated || groupCount > 0) return;
        try {
            if (localStorage.getItem(FIRST_RUN_KEY) === "1") return;
        } catch {
            /* 隐私模式下 localStorage 可能不可写：仍然弹，关闭时再尝试写 */
        }
        setShowFirstRun(true);
    }, [loading, isAuthenticated, groupCount]);

    const dismissFirstRun = useCallback(() => {
        setShowFirstRun(false);
        try {
            localStorage.setItem(FIRST_RUN_KEY, "1");
        } catch {
            /* 写不进去就下次再弹，不影响本次关闭 */
        }
    }, []);
    const importFromFirstRun = useCallback(() => {
        dismissFirstRun();
        onOpenBookmarkImport();
    }, [dismissFirstRun, onOpenBookmarkImport]);
    const addGroupFromFirstRun = useCallback(() => {
        dismissFirstRun();
        onOpenAddGroup();
    }, [dismissFirstRun, onOpenAddGroup]);

    return { showFirstRun, dismissFirstRun, importFromFirstRun, addGroupFromFirstRun };
}
