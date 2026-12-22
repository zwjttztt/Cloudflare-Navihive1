// src/components/GroupNavRail.tsx
// 分组锚点导航条：分组一多时不用一路往下滚，点一下直接跳到对应分组，
// 滚动时当前分组会自动高亮。窄屏隐藏（那里用底部导航栏的「分组」入口）。
// 面板底部挂了「折叠 / 展开全部分组」开关：和分组列表放一起，比藏进「设置」更好找。
// 整条可以收成一根窄条（只留分组圆点），把空间还给内容区，收起状态记在本机。
import { Box, Divider, Tooltip, Typography, IconButton, useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { groupAccent } from "../utils/groupColor";
import UnfoldLessIcon from "@mui/icons-material/UnfoldLess";
import UnfoldMoreIcon from "@mui/icons-material/UnfoldMore";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import { useUIPrefsStable } from "../context/uiPrefsStore";

export interface RailGroup {
    id: number;
    name: string;
    count: number;
}

// ---- 显示阈值：按「视口留给内容区两侧的空白」算，不照抄断点 --------------------
//
// 这条栏是 fixed 贴在视口左边（left: 10）的，而内容区是居中的 Container
// （App 里 maxWidth="lg"，最宽 1200px）。它会不会压到卡片上，取决于视口给
// Container 两侧留了多少空白 —— 而这个空白跟断点不是一回事：
//
//   1920 宽、缩放 100% → 空白 (1920-1200)/2 = 360px
//   1920 宽、缩放 125% → CSS 视口 1536 → 空白 168px
//   1920 宽、缩放 150% → CSS 视口 1280 → 空白  40px
//
// 原来只按 lg(1200) 判断「够宽就显示」，于是放大到 125% 开始栏就压在内容上，
// 150% 时几乎整条盖住卡片。2026-12-10 起按「内容宽 + 两侧各留够一栏的余量」
// 逐级退化；但 2026-12-22 用户两次反馈 125% 下只剩圆点条 —— 第一次阈值 1592
// 太高，第二次改成 1536 仍不够：Windows 经典滚动条会从布局视口吃掉 ~15px，
// 1920@125% 实际只剩 ~1519。现在把展开线下移到 1480（主行从这里起就用连续公式
// 预留左槽，1480 处已让出 162px，刚好容下 140 宽紧凑栏 + left 10 + 间隙 12），
// 并分两档：
//   · 1480~1591（含 1920@125% / 带滚动条）：**紧凑展开态**，栏宽 140，保留分组名，省掉站点数；
//   · ≥1592：全宽 164，分组名 + 站点数都显示。
const RAIL_CONTENT_MAX_WIDTH = 1200; // 与 App 里 Container maxWidth="lg" 保持一致
const RAIL_GUTTER = 12; // 栏与内容之间至少留的空隙
const RAIL_COMPACT_WIDTH = 140; // 紧凑展开态总宽（125% 缩放那一档）
const RAIL_FULL_WIDTH = 164; // 全宽展开态：名称 + 站点数
const RAIL_COLLAPSED_EDGE = 60; // 收起态：left 10 + 窄条 46，再留点余量
const RAIL_EXPANDED_MIN_VW = 1480; // 左侧展开线：与主行连续预留公式的起点对齐
const RAIL_FULL_MIN_VW = 1592; // 全宽档：与 App 主行 444px 预留对齐
const RAIL_COLLAPSED_MIN_VW =
    RAIL_CONTENT_MAX_WIDTH + 2 * (RAIL_COLLAPSED_EDGE + RAIL_GUTTER);
const SHOW_QUERY = `(min-width:${RAIL_COLLAPSED_MIN_VW}px)`;
const EXPAND_QUERY = `(min-width:${RAIL_EXPANDED_MIN_VW}px)`;
const FULL_QUERY = `(min-width:${RAIL_FULL_MIN_VW}px)`;

interface GroupNavRailProps {
    groups: RailGroup[];
    activeId: number | null;
    onJump: (groupId: number) => void;
    /** 是否所有（真实）分组都处于收起状态 */
    allCollapsed: boolean;
    onToggleCollapseAll: () => void;
}

const railItemSx = {
    display: "flex",
    alignItems: "center",
    gap: 0.75,
    width: "100%",
    minWidth: 0,
    maxWidth: 148,
    px: 1,
    // 高度给到 32px 以上：原来 py 0.6 只有 28px，比 WCAG 建议的点击尺寸还小
    py: 0.85,
    border: "1px solid transparent",
    borderRadius: "10px",
    cursor: "pointer",
    textAlign: "left",
    // 只过渡会真的变的这几个属性。写 transition: all 会把 outline-offset 也拉进补间：
    // 下面那条「环向内收」的规则一变，环就从中途的 +2px 慢慢挪到 -2px，
    // 过渡期间它还在容器外面，正好被滚动容器的 overflow 剪掉。
    transition: "background-color .18s ease, color .18s ease, border-color .18s ease",
    "&:hover": {
        bgcolor: "var(--glass-bg-hover)",
        color: "text.primary",
    },
} as const;

export default function GroupNavRail({
    groups,
    activeId,
    onJump,
    allCollapsed,
    onToggleCollapseAll,
}: GroupNavRailProps) {
    // 只订阅稳定那份：点卡片记访问不该让分组栏重渲染
    const { railCollapsed, setRailCollapsed } = useUIPrefsStable();
    const mode = useTheme().palette.mode;
    // 视口不够宽时逐级退化：先收成窄条，再不够就整个隐藏（阈值算法见文件上方）
    const spaceForCollapsed = useMediaQuery(SHOW_QUERY);
    const spaceForExpanded = useMediaQuery(EXPAND_QUERY);
    // ≥1592 才有全宽档；125% 缩放（1480~1591）用紧凑展开，只收掉站点数不收分组名。
    const spaceForFull = useMediaQuery(FULL_QUERY);

    if (groups.length < 2) return null;
    if (!spaceForCollapsed) return null;

    // 收起态：一根窄条，只剩分组圆点，点圆点照样跳转。
    // 视口只够放窄条时，即使用户没手动收起也走这一支。
    if (railCollapsed || !spaceForExpanded) {
        return (
            <Box
                component='nav'
                className='nav-group-rail'
                data-collapsed='true'
                aria-label='分组快速跳转（已收起）'
                sx={{
                    position: "fixed",
                    left: 10,
                    top: "50%",
                    transform: "translateY(-50%)",
                    zIndex: (t) => t.zIndex.appBar - 1,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 0.5,
                    p: 0.5,
                    maxHeight: "74vh",
                    borderRadius: "16px",
                    bgcolor: "var(--glass-bg)",
                    border: "1px solid var(--glass-border)",
                    backdropFilter: "blur(12px) saturate(1.4)",
                    WebkitBackdropFilter: "blur(12px) saturate(1.4)",
                    boxShadow: "var(--glass-shadow)",
                    // 收起态只有圆点，宽度给够 + 横向不滚动：
                    // 只写 overflowY:auto 时 overflow-x 会被算成 auto，
                    // 竖排滚动条一出现就会挤出一条横向滚动条
                    width: 46,
                    minWidth: 46,
                    overflowX: "hidden",
                    overflowY: "auto",
                    scrollbarWidth: "thin",
                }}
            >
                {spaceForExpanded ? (
                    <Tooltip title='展开分组栏' placement='right'>
                        <IconButton
                            size='small'
                            className='nav-rail-collapse-btn'
                            aria-label='展开分组栏'
                            aria-expanded={false}
                            onClick={() => setRailCollapsed(false)}
                            sx={{ color: "text.secondary" }}
                        >
                            <ChevronRightIcon sx={{ fontSize: 18 }} />
                        </IconButton>
                    </Tooltip>
                ) : (
                    // 视口只够放窄条：展开就会压在卡片上，所以给个禁用态并说明原因，
                    // 免得点了没反应让人以为是坏了。disabled 的按钮不吃 pointer 事件，
                    // 外面套一层 span 才能挂上 Tooltip。
                    <Tooltip title='窗口再宽一点才能展开，否则会挡住卡片' placement='right'>
                        <span>
                            <IconButton
                                size='small'
                                className='nav-rail-collapse-btn'
                                aria-label='展开分组栏'
                                aria-expanded={false}
                                disabled
                                sx={{ color: "text.secondary" }}
                            >
                                <ChevronRightIcon sx={{ fontSize: 18 }} />
                            </IconButton>
                        </span>
                    </Tooltip>
                )}

                {groups.map(group => {
                    const active = group.id === activeId;
                    const tone = groupAccent(group.id, mode);
                    return (
                        <Tooltip key={group.id} title={`${group.name}（${group.count}）`} placement='right'>
                            <Box
                                component='button'
                                type='button'
                                onClick={() => onJump(group.id)}
                                aria-current={active ? "true" : undefined}
                                className='nav-rail-dot'
                                data-active={active ? "true" : "false"}
                                aria-label={group.name}
                                sx={{
                                    // 触控目标 24×24（WCAG 2.5.8 最小尺寸），可见圆点仍是 10px：
                                    // 圆点画在 ::before 上、按钮本身透明，尺寸达标而视觉不变。
                                    // 相邻命中区中心距 = 24 + 容器 gap 4 = 28px > 24，不会互相压住
                                    // （原来按钮就是 10×10，触屏上很难点中）。
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    width: 24,
                                    height: 24,
                                    p: 0,
                                    flexShrink: 0,
                                    borderRadius: "50%",
                                    border: "1px solid transparent",
                                    bgcolor: "transparent",
                                    cursor: "pointer",
                                    // 圆点自身的缩放/变色动效见 index.css 的 .nav-rail-dot::before
                                    // （别用 transition: all，否则焦点环会跟着 outline-offset 一起补间）
                                    "&::before": {
                                        content: '""',
                                        width: 10,
                                        height: 10,
                                        borderRadius: "50%",
                                        bgcolor: tone,
                                        opacity: active ? 1 : 0.45,
                                        transform: active ? "scale(1.35)" : "scale(1)",
                                    },
                                    "&:hover::before": {
                                        opacity: 1,
                                        transform: "scale(1.35)",
                                    },
                                }}
                            />
                        </Tooltip>
                    );
                })}
            </Box>
        );
    }

    return (
        <Box
            className='nav-group-rail'
            component='nav'
            data-collapsed='false'
            data-compact={spaceForFull ? "false" : "true"}
            aria-label='分组快速跳转'
            sx={{
                // 125% 缩放（1480~1591）用窄一号的 140px 展开态，仍显示完整分组名；
                // 1592 以上恢复 164px 全宽并把站点数带回来。
                width: spaceForFull ? RAIL_FULL_WIDTH : RAIL_COMPACT_WIDTH,
                position: "fixed",
                left: 10,
                top: "50%",
                transform: "translateY(-50%)",
                zIndex: (t) => t.zIndex.appBar - 1,
                display: "flex",
                flexDirection: "column",
                gap: 0.5,
                p: 0.75,
                maxHeight: "74vh",
                borderRadius: "16px",
                bgcolor: "var(--glass-bg)",
                border: "1px solid var(--glass-border)",
                backdropFilter: "blur(12px) saturate(1.4)",
                WebkitBackdropFilter: "blur(12px) saturate(1.4)",
                boxShadow: "var(--glass-shadow)",
                scrollbarWidth: "thin",
            }}
        >
            {/* 分组列表：分组特别多时这里单独滚动，底部开关始终留在原位 */}
            <Box
                className='nav-rail-list'
                sx={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 0.5,
                    overflowX: "hidden",
                    overflowY: "auto",
                    maxHeight: "60vh",
                    scrollbarWidth: "thin",
                }}
            >
                {groups.map(group => {
                    const active = group.id === activeId;
                    // 每个分组一个稳定的颜色，扫一眼就能分清自己在哪一组
                    const tone = groupAccent(group.id, mode);
                    return (
                        <Tooltip key={group.id} title={`${group.name}（${group.count}）`} placement='right'>
                            <Box
                                component='button'
                                type='button'
                                onClick={() => onJump(group.id)}
                                aria-current={active ? "true" : undefined}
                                className='nav-rail-item'
                                data-active={active ? "true" : "false"}
                                style={{ ["--group-accent" as string]: tone }}
                                sx={{
                                    ...railItemSx,
                                    // 紧凑档给分组名多留空间：条目窄一档，但字号不缩到看不清
                                    maxWidth: spaceForFull ? 148 : 124,
                                    bgcolor: active ? "var(--glass-bg-hover)" : "transparent",
                                    borderColor: active ? tone : "transparent",
                                    color: active ? tone : "text.secondary",
                                }}
                            >
                                <Box
                                    className='nav-rail-dot-mini'
                                    sx={{
                                        width: 6,
                                        height: 6,
                                        borderRadius: "50%",
                                        flexShrink: 0,
                                        bgcolor: tone,
                                        opacity: active ? 1 : 0.45,
                                    }}
                                />
                                <Typography
                                    variant='caption'
                                    noWrap
                                    sx={{ flex: "1 1 auto", minWidth: 0, fontSize: 12, lineHeight: 1.4 }}
                                >
                                    {group.name}
                                </Typography>
                                {spaceForFull && (
                                    <Box
                                        component='span'
                                        aria-hidden='true'
                                        sx={{
                                            flex: "0 0 auto",
                                            ml: 0.5,
                                            fontSize: 10,
                                            lineHeight: 1,
                                            color: "text.secondary",
                                            fontVariantNumeric: "tabular-nums",
                                        }}
                                    >
                                        {group.count}
                                    </Box>
                                )}
                            </Box>
                        </Tooltip>
                    );
                })}
            </Box>

            <Divider sx={{ my: 0.25, borderColor: "var(--glass-border)" }} />

            {/* 一键折叠 / 展开全部分组 */}
            <Tooltip title={allCollapsed ? "展开全部分组" : "折叠全部分组"} placement='right'>
                <Box
                    component='button'
                    type='button'
                    onClick={onToggleCollapseAll}
                    className='nav-rail-toggle'
                    data-collapsed={allCollapsed ? "true" : "false"}
                    aria-label={allCollapsed ? "展开全部分组" : "折叠全部分组"}
                    aria-pressed={allCollapsed}
                    sx={{
                        ...railItemSx,
                        bgcolor: "transparent",
                        color: "text.secondary",
                    }}
                >
                    {allCollapsed ? (
                        <UnfoldMoreIcon sx={{ fontSize: 16, flexShrink: 0 }} />
                    ) : (
                        <UnfoldLessIcon sx={{ fontSize: 16, flexShrink: 0 }} />
                    )}
                    <Typography
                        variant='caption'
                        noWrap
                        sx={{ fontSize: 12, lineHeight: 1.4 }}
                    >
                        {allCollapsed ? "展开全部" : "折叠全部"}
                    </Typography>
                </Box>
            </Tooltip>

            {/* 收起整条导航：让内容区更宽 */}
            <Tooltip title='收起分组栏' placement='right'>
                <Box
                    component='button'
                    type='button'
                    onClick={() => setRailCollapsed(true)}
                    className='nav-rail-collapse-btn'
                    aria-label='收起分组栏'
                    aria-expanded
                    sx={{
                        ...railItemSx,
                        bgcolor: "transparent",
                        color: "text.secondary",
                    }}
                >
                    <ChevronLeftIcon sx={{ fontSize: 16, flexShrink: 0 }} />
                    <Typography
                        variant='caption'
                        noWrap
                        sx={{ fontSize: 12, lineHeight: 1.4 }}
                    >
                        收起
                    </Typography>
                </Box>
            </Tooltip>
        </Box>
    );
}
