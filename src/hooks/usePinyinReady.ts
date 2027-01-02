// 拼音词典按需加载（阶段 1 从 App.tsx 纯提取）。开关打开后才下载约 28KB 的独立 chunk，
// 加载完刷新一次筛选；等一帧再加载，让开关先画出来（不能改成打开设置弹窗就预加载）。
import { useEffect, useState } from "react";
import { loadPinyinMatcher } from "../utils/pinyin";

export function usePinyinReady(pinyinSearch: boolean): boolean {
    const [pinyinReady, setPinyinReady] = useState(false);
    useEffect(() => {
        if (!pinyinSearch) {
            setPinyinReady(false);
            return;
        }
        let cancelled = false;
        const timer = window.setTimeout(() => {
            void loadPinyinMatcher().then(() => {
                if (!cancelled) setPinyinReady(true);
            });
        }, 0);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [pinyinSearch]);
    return pinyinSearch && pinyinReady;
}
