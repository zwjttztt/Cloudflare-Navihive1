// src/components/MobileTabBar.tsx
// 底部胶囊导航：把最常用的操作（搜索 / 分组 / 新增 / 更多 / 星标）收到底部拇指区，
// 顶部那一排按钮在窄屏上就不用挤在一起了。
//
// 显示时机：<=899.98px，也就是真正的小屏。原来挂在「左栏藏起来就出现」（<=1343.98px），
// 结果 900~1343px 的窄桌面窗口底部有一条底栏、顶部又有一整套按钮，同一个动作两处入口；
// 那一档现在交给顶栏的「分组」按钮（HeaderGroupsButton），两边断点互补、不重叠。
import { Box, Paper, Typography, useMediaQuery } from "@mui/material";
import { useEffect } from "react";
import type React from "react";
import SearchIcon from "@mui/icons-material/Search";
import DashboardIcon from "@mui/icons-material/Dashboard";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutlined";
import SettingsIcon from "@mui/icons-material/Settings";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import StickyNote2Icon from "@mui/icons-material/StickyNote2";
import { dialogChunks } from "../utils/dialogChunks";
import { prefetchChunk } from "../utils/lazyPrefetch";
import { QUERY_BELOW_900 } from "../theme/mediaQueries";

// <=899.98px 才出现（值来自 src/theme/mediaQueries.ts 的 QUERY_BELOW_900，
// 那里的 `.98` 是为了吃掉 899.5 这类亚像素宽度）。
// 900~1343.98px 由顶栏的「分组」按钮接管分组入口，>=1344px 由左栏接管。
const TABBAR_SHOW_QUERY = QUERY_BELOW_900;

interface MobileTabBarProps {
    onSearch: () => void;
    onGroups: (event: React.MouseEvent<HTMLElement>) => void;
    onAdd: () => void;
    /** 打开「设置」中心（与顶栏那颗按钮同一个回调，不再需要事件锚点） */
    onMore: () => void;
    /** 打开记事本。顶栏那个入口在 md 以下被隐藏，窄屏全靠这一项
     * （2026-10-16 弹窗排查：P1 —— 之前窄屏完全打不开记事本） */
    onNotes?: () => void;
    /** 记事本条目数，>0 时在图标上贴角标（不传或 0 不显示） */
    notesBadge?: number;
    /** 切换「只看星标」（窄屏上顶栏那颗胶囊要滚到顶才点得到，这里补一个） */
    onToggleStar?: () => void;
    starActive?: boolean;
    badge?: number;
    /** 视口变宽跨过 1344px、本栏退场时回调。此时挂在底栏按钮上的菜单
     *  （「分组」「更多」）anchor 会从 DOM 分离，MUI 重定位会飘到左上角，
     *  得让上层把它们收掉 —— resize 事件跑在 React 卸载之前，靠不住 */
    onExitViewport?: () => void;
}

export default function MobileTabBar({
    onSearch,
    onGroups,
    onAdd,
    onMore,
    onNotes,
    notesBadge = 0,
    onToggleStar,
    starActive = false,
    badge = 0,
    onExitViewport,
}: MobileTabBarProps) {
    // 左栏显示时（>=1344px）本底栏让位，避免两个分组入口重叠
    const showTabBar = useMediaQuery(TABBAR_SHOW_QUERY);
    useEffect(() => {
        if (!showTabBar) onExitViewport?.();
    }, [showTabBar, onExitViewport]);
    if (!showTabBar) return null;
    const items: {
        key: string;
        label: string;
        icon: React.ReactNode;
        onClick: (event: React.MouseEvent<HTMLElement>) => void;
        active?: boolean;
        badge?: number;
        /** 交互（按下/悬停/聚焦）时预取的懒块：移动端无 hover，主要靠 pointerdown 抢跑 +
         *  记事本骨架兜底（见 NotesLoadingFallback）。设置 tab 取中心弹窗、笔记 tab 取整页块。 */
        prefetch?: { key: string; load: () => Promise<unknown> };
    }[] = [
        { key: "search", label: "搜索", icon: <SearchIcon fontSize='small' />, onClick: onSearch },
        { key: "groups", label: "分组", icon: <DashboardIcon fontSize='small' />, onClick: onGroups, badge },
        { key: "add", label: "新增", icon: <AddCircleOutlineIcon fontSize='small' />, onClick: onAdd },
        // 记事本：跟「新增」挨着，都是「造内容」的动作；星标是筛选，放它右边
        ...(onNotes
            ? [
                  {
                      key: "notes",
                      label: "笔记",
                      icon: <StickyNote2Icon fontSize='small' />,
                      onClick: () => onNotes(),
                      badge: notesBadge,
                      prefetch: { key: "notesOverlay", load: dialogChunks.notesOverlay },
                  },
              ]
            : []),
        ...(onToggleStar
            ? [
                  {
                      key: "star",
                      label: starActive ? "星标中" : "星标",
                      icon: starActive ? (
                          <StarIcon fontSize='small' />
                      ) : (
                          <StarBorderIcon fontSize='small' />
                      ),
                      onClick: () => onToggleStar(),
                      active: starActive,
                  },
              ]
            : []),
        { key: "more", label: "设置", icon: <SettingsIcon fontSize='small' />, onClick: onMore, prefetch: { key: "navigationCenter", load: dialogChunks.navigationCenter } },
    ];

    // 交互触发预取：返回 handler 或 undefined（无 prefetch 的 tab 不挂事件）。
    // 幂等（lazyPrefetch 内部 prefetched Set），pointerdown 抢跑触碰前就开始取块。
    const prefetchHandler = (spec?: { key: string; load: () => Promise<unknown> }) =>
        spec ? () => prefetchChunk(spec.key, spec.load) : undefined;

    return (
        <Paper
            component='nav'
            aria-label='主导航'
            className='nav-mobile-tabbar'
            elevation={0}
            sx={{
                position: "fixed",
                left: 12,
                right: 12,
                bottom: 12,
                zIndex: (t) => t.zIndex.appBar + 2,
                display: "flex",
                justifyContent: "space-around",
                alignItems: "center",
                gap: 0.5,
                p: 0.75,
                borderRadius: "20px",
                bgcolor: "var(--glass-bg-hover)",
                border: "1px solid var(--glass-border)",
                backdropFilter: "blur(16px) saturate(1.5)",
                WebkitBackdropFilter: "blur(16px) saturate(1.5)",
                boxShadow: "var(--shadow-float)",
            }}
        >
            {items.map(item => (
                <Box
                    key={item.key}
                    component='button'
                    type='button'
                    className='nav-tabbar-btn'
                    onClick={item.onClick}
                    onPointerDown={prefetchHandler(item.prefetch)}
                    onPointerEnter={prefetchHandler(item.prefetch)}
                    onFocus={prefetchHandler(item.prefetch)}
                    aria-label={item.label}
                    aria-pressed={item.active ? true : undefined}
                    sx={{
                        flex: 1,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 0.25,
                        // M4：0.5 时可见盒实测 43.19px，靠伪元素重叠勉强补到 44；
                        // 0.6 让可见盒本身就够，相邻热区不再互相重叠。
                        py: 0.6,
                        border: 0,
                        borderRadius: "14px",
                        cursor: "pointer",
                        bgcolor: item.active ? "action.selected" : "transparent",
                        color: item.active ? "var(--accent)" : "text.secondary",
                        // 显式列出属性：写 all 会连 outline-offset 一起补间，
                        // 焦点环在中途还落在容器外面，容易被底部栏的边缘剪掉
                        transition: "background-color .18s ease, color .18s ease",
                        "&:hover": { bgcolor: "action.hover", color: "text.primary" },
                    }}
                >
                    {item.badge ? (
                        // 角标贴在**图标**右上角，不是按钮右上角（按钮 flex:1 占一整格，
                        // 贴按钮边角会离图标老远）。包裹层必须是定位基准：
                        // 以前角标直接 absolute 挂在按钮里，按钮却没有 position:relative，
                        // 基准跑到了 fixed 的底栏上 —— 那个「5」会飘到底栏顶部中间，
                        // 换个屏宽位置还跟着变
                        <Box sx={{ position: "relative", display: "inline-flex" }}>
                            {item.icon}
                            {item.badge! > 0 && (
                                <Box
                                    sx={{
                                        position: "absolute",
                                        top: -5,
                                        right: -9,
                                        minWidth: 16,
                                        height: 16,
                                        px: 0.4,
                                        borderRadius: "8px",
                                        fontSize: 10,
                                        lineHeight: "16px",
                                        textAlign: "center",
                                        bgcolor: "var(--accent)",
                                        color: "var(--on-accent)",
                                    }}
                                >
                                    {item.badge! > 99 ? "99+" : item.badge!}
                                </Box>
                            )}
                        </Box>
                    ) : (
                        item.icon
                    )}
                    <Typography sx={{ fontSize: 11, lineHeight: 1.2 }}>
                        {item.label}
                    </Typography>
                </Box>
            ))}
        </Paper>
    );
}
