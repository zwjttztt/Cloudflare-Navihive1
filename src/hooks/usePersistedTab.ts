// src/hooks/usePersistedTab.ts
// 「设置中心面板的页签选择」持久化：sessionStorage 记住每个面板停在第几页签。
//
// 起因（2026-12-13 用户反馈）：正在「数据保留」改天数 → 去备份屏复制口令 →
// 回来又落在第一个页签，得重新点一遍。页签选择是**本次会话内的浏览位置**，
// 不是配置 —— 所以存 sessionStorage（关掉标签页就重置），不进 localStorage
// 也不进服务端配置。
//
// 键的规矩在 model.ts 的 NAV_TAB_STORAGE_KEY：跟着面板 id 走，换组件实现不换键。
// 深链优先：调用方传入 initial（如备份弹窗的 initialTab）时，只有「没有存过」
// 才用 initial；外部显式 set 到深链页签（BackupDialog 的 initialTab 变化 effect）
// 一样会写回存储 —— 深链是用户此刻的意图，落进去是合理的。
import { useCallback, useState } from "react";

export function usePersistedTab(
    key: string,
    initial = 0
): [number, (tab: number) => void] {
    const [tab, setTab] = useState(() => {
        try {
            const raw = sessionStorage.getItem(key);
            const parsed = raw == null ? Number.NaN : Number(raw);
            return Number.isInteger(parsed) && parsed >= 0 ? parsed : initial;
        } catch {
            // 隐私模式等拿不到 sessionStorage：退化为普通 useState，功能不丢
            return initial;
        }
    });
    const select = useCallback(
        (next: number) => {
            setTab(next);
            try {
                sessionStorage.setItem(key, String(next));
            } catch {
                /* 同上：拿不到就只记在本组件状态里 */
            }
        },
        [key]
    );
    return [tab, select];
}
