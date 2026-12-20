// src/hooks/useReducedMotionHint.ts
// 系统开了「减少动效」时，主动说一句清爽模式的存在（原 App.tsx 内的 effect）。
//
// 只在「系统要求减动效 + 自己还没开清爽模式 + 从没提醒过」时说一次：
// 这块-reactive CSS 已经帮他们把动画降下来了，但毛玻璃、头像模糊这些合成开销
// 还得靠清爽模式才能省掉 —— 而那个开关埋在设置深处，不提一句多数人永远不会发现。
import { useEffect } from "react";

const HINTED_KEY = "navihive:hintedLiteMode";

export function useReducedMotionHint(
    liteMode: boolean,
    notify: (text: string, level?: "success" | "error" | "info", ms?: number) => void
): void {
    useEffect(() => {
        try {
            if (typeof window.matchMedia !== "function") return;
            if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
            if (liteMode) return;
            if (localStorage.getItem(HINTED_KEY) === "1") return;
            localStorage.setItem(HINTED_KEY, "1");
            notify("检测到系统偏好「减少动效」，可在设置里开启清爽模式省电", "info", 8000);
        } catch {
            // 隐私模式下 localStorage 写不进去，提示没出现也不影响使用
        }
    }, [liteMode, notify]);
}
