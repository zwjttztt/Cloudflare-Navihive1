// src/hooks/useNavSceneEffects.ts
// 首页场景的最后一段内联逻辑（2026-10-11，#85 继续拆）：
// 分组渐显、锚点跳转、分组强调色、失效链接巡检。
//
// 之前这四块散在 App.tsx 里：都是「有明确输入输出的小单元」，与 App 的
// 渲染树无关 —— 抽出来后既能独立阅读，也能被单独测到（巡检的提示文案
// 与增量跳过参数原来藏在 26 行回调里，现在签名一眼可见）。

import { useCallback, useEffect } from "react";
import { SortMode } from "../constants";
import type { ConfigWriter } from "../API/transport";
import type { GroupWithSites } from "../types";
import type { NotifyAction } from "../context/NotifyContext";
import {
    FRESH_WINDOW_MS,
    type DeadLinks,
} from "../utils/linkHealth";

/** App/useNotify 里的提示函数形状（ms 在 action 之前，别把参数顺序写反） */
type NotifyFnLike = (
    text: string,
    level?: "success" | "error" | "info",
    ms?: number,
    act?: NotifyAction
) => void;

/**
 * 分组面板滚进视口时播一次「渐显上浮」（只播一次，来回滚动不会反复闪）。
 * 元素默认就是正常显示，动画靠 JS 加 class 触发，IntersectionObserver 不可用时完全不受影响。
 */
export function useGroupReveal(
    loading: boolean,
    sortMode: SortMode,
    displayedCount: number
): void {
    useEffect(() => {
        if (loading || sortMode !== SortMode.None) return;
        if (typeof IntersectionObserver === "undefined") return;

        const io = new IntersectionObserver(
            entries => {
                entries.forEach(entry => {
                    if (!entry.isIntersecting) return;
                    const target = entry.target as HTMLElement;
                    target.classList.add("nav-reveal-in");
                    // 播完就把 class 摘掉：面板带毛玻璃，只要还挂着动画，浏览器就会
                    // 一直把它当独立合成层处理（边缘容易渗出暗边），也会压住 :hover。
                    target.addEventListener(
                        "animationend",
                        () => target.classList.remove("nav-reveal-in"),
                        { once: true }
                    );
                    io.unobserve(target);
                });
            },
            { rootMargin: "0px 0px -32px 0px" }
        );

        document
            .querySelectorAll<HTMLElement>(".nav-group-panel")
            .forEach(node => io.observe(node));

        return () => io.disconnect();
    }, [loading, sortMode, displayedCount]);
}

/**
 * 分组锚点跳转：左侧导航条与移动端「分组」菜单共用。
 */
export function useGroupAnchorNav(
    setMobileGroupsAnchor: (value: null) => void
): (groupId: number) => void {
    return useCallback(
        (groupId: number) => {
            setMobileGroupsAnchor(null);
            const node = document.getElementById(`group-anchor-${groupId}`);
            if (!node) return;
            const top = node.getBoundingClientRect().top + window.scrollY - 96;
            window.scrollTo({ top, behavior: "smooth" });
            // setMobileGroupsAnchor 来自 useViewportUi，和 useState 的 setter 一样引用恒定，
            // 列进依赖只是让 lint 说得清（见 useSiteSearch 里同样的一处说明）
        },
        [setMobileGroupsAnchor]
    );
}

/**
 * 分组强调色：存成 group.color.<id> 配置，不动数据表结构。
 * 先乐观改本机（界面立即变色），服务端保存失败再提示。
 */
export function useGroupAccent(
    api: ConfigWriter,
    setConfigs: React.Dispatch<React.SetStateAction<Record<string, string>>>,
    notify: NotifyFnLike
): (groupId: number, color: string) => Promise<void> {
    return useCallback(
        async (groupId: number, color: string) => {
            const key = `group.color.${groupId}`;
            setConfigs(prev => ({ ...prev, [key]: color }));
            try {
                await api.setConfig(key, color);
                notify(color ? "分组颜色已更新" : "已恢复为全局主色", "success");
            } catch {
                notify("分组颜色保存失败", "error");
            }
        },
        [api, notify, setConfigs]
    );
}

/**
 * 失效链接检测：结果存本机，卡片上标灰点。
 *
 * @param force true = 忽略「近期检测过」的新鲜窗口，全部重探（误判纠偏用）。
 *              默认 false：7 天内有成功记录的跳过，省流量也省时间。
 */
export function useLinkCheck(
    groups: GroupWithSites[],
    notify: NotifyFnLike,
    setDeadLinks: (dead: DeadLinks) => void,
    setDeadOnly: (value: boolean) => void
): (force?: boolean) => Promise<void> {
    return useCallback(async (force = false) => {
        try {
            const { collectCheckUrls, describeLinkCheck, probeLinks } = await import("../utils/linkCheck");
            const urls = collectCheckUrls(groups);
            if (urls.length === 0) {
                notify("还没有可以检测的链接", "info");
                return;
            }
            notify(
                force ? `开始全部重新检测 ${urls.length} 个链接…` : `开始检测 ${urls.length} 个链接…`,
                "info"
            );
            // 近期成功或白名单跳过；force 时不跳过任何一条（白名单仍在 probeLinks 里豁免）
            const result = await probeLinks(urls, {
                concurrency: 5,
                skipFreshMs: force ? 0 : FRESH_WINDOW_MS,
                // 进度节流：每 25 条（或最后一条）刷新一次提示条，
                // 几百条时逐条 notify 会把 Snackbar 刷成走马灯
                onProgress: (done, total) => {
                    if (done < total && done % 25 !== 0) return;
                    notify(`正在检测 ${done}/${total}…`, "info");
                },
            });
            setDeadLinks(result.dead);
            const { text, severity, offerFilter } = describeLinkCheck(
                Object.keys(result.dead).length,
                result.skipped,
                result.suspect
            );
            notify(
                text,
                severity,
                undefined,
                offerFilter ? { label: "只看失效", onClick: () => setDeadOnly(true) } : undefined
            );
        } catch {
            notify("链接检测失败，请重试", "error");
        }
    }, [groups, notify, setDeadLinks, setDeadOnly]);
}
