// src/components/SiteListSkeleton.tsx
// 站点列表加载期的**布局同构骨架**（2026-12-20 按用户明确要求恢复）。
//
// 背景（别把这段历史踩回去）：
//   · 2026-11-06 曾因「index.html 假卡片 → 转圈 → 骨架 → 真卡片」多次形态跳变把骨架整体
//     拿掉，当时 App 的列表 loading 分支改成一个 <Spinner />，index.html 的启动占位也
//     换成静态圆环（那段纯 CSS 占位**现在仍然保留不动**：首屏 JS 还没到时只能给个环）。
//   · 这次只恢复 **React 列表加载态** 这一段：它紧接在数据到达之前，画的是与真实列表
//     同构的占位（分组标题 + 卡片网格，列宽断点照抄 GroupCard 的 CARD_VIEW_WIDTH），
//     所以「骨架 → 真卡片」是同构替换而不是换一种形态。LoginScreen 的认证检查态
//     （不是列表）仍是 <Spinner />，不要动。
//
// 取舍：
//   · 不用 MUI 的 <Skeleton>：那会把又一个组件模块拉进首屏 chunk；占位块就是 Box + sx
//     的几行样式，脉冲动画共用同一段 emotion keyframes，首屏增量只是这个文件本身。
//   · 不进懒块：它只在 loading 时挂载，但 loading 正是首屏可能撞上的状态，懒加载会在
//     最该出现的那一下多一次往返（参考 2026-10-05 当时对 SiteListSkeleton 的结论）。
//
// 可访问性：
//   · 外层 role="status" + aria-label="正在加载站点" —— 读屏听到「在等什么」；
//   · 里面所有占位都是**纯装饰**（aria-hidden），不塞假文字、不可聚焦、不参与对比度审计；
//   · `prefers-reduced-motion: reduce` 下停掉脉冲（静态灰块，信息量不减）。
import Box from "@mui/material/Box";
import type { Density } from "../context/uiPrefsStore";
import { densityMetrics } from "../utils/densityMetrics";

/**
 * 卡片列宽断点 —— 与 GroupCard.tsx 的 CARD_VIEW_WIDTH 同一组比例。
 * ⚠️ 故意抄一份而不是从 GroupCard 导出：那边是渲染组件的私有常量，导出会让
 * 「骨架和真实卡片共用一份数字」变成事实，但本文件独立可测（骨架不该 import 卡片组件，
 * 那会把整张 SiteCard 拖进这个文件的依赖图）。
 */
const CARD_WIDTH = {
    xs: "50%",
    sm: "33.33%",
    md: "20%",
    lg: "20%",
    xl: "20%",
} as const;

/** 骨架里画几个分组 × 每组几张卡：够「一整屏卡片等数据」的观感，又不至于铺满 DOM */
const SKELETON_GROUPS = 2;
const CARDS_PER_GROUP = 5;

/**
 * 脉冲动画 + reduced-motion 关闭。
 * ⚠️ keyframes 名固定（同一 chrome 只注入一次）；@media 必须写在同一个对象里 ——
 * 放到外层全局 CSS 里在 jsdom 下读不到本组件的这段声明。
 */
const pulse = {
    "@keyframes navSkelPulse": {
        "0%, 100%": { opacity: 1 },
        "50%": { opacity: 0.5 },
    },
    animation: "navSkelPulse 1.6s ease-in-out infinite",
    "@media (prefers-reduced-motion: reduce)": { animation: "none" },
} as const;

/** 一块占位（宽度 / 高度 / 圆角），底色走语义色 action.disabledBackground（亮暗两套都成立） */
const block = (width: number | string, height: number, radius = 1) => ({
    width,
    height,
    borderRadius: radius,
    bgcolor: "action.disabledBackground",
    ...pulse,
});

export interface SiteListSkeletonProps {
    /** 卡片密度：只影响单元格内边距，与真实列表的 densityMetrics 同源 */
    density?: Density | string | null;
}

export default function SiteListSkeleton({ density }: SiteListSkeletonProps) {
    const metrics = densityMetrics(density);
    return (
        <Box
            role='status'
            aria-label='正在加载站点'
            data-skeleton='site-list'
            sx={{ py: 1 }}
        >
            {Array.from({ length: SKELETON_GROUPS }, (_, groupIdx) => (
                <Box key={groupIdx} aria-hidden='true' data-skeleton-group sx={{ mb: 4 }}>
                    {/* 分组标题行：组名占位 + 条数占位（真实分组标题就在卡片网格上方这一行） */}
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 2 }}>
                        <Box sx={block(112, 18)} />
                        <Box sx={block(36, 12)} />
                    </Box>
                    {/* 卡片网格：与 GroupCard 一样是 flex-wrap + 百分比列宽（桌面 5 列 / 移动 2 列） */}
                    <Box sx={{ display: "flex", flexWrap: "wrap", mx: -metrics.cellPadding / 2 }}>
                        {Array.from({ length: CARDS_PER_GROUP }, (_, cardIdx) => (
                            <Box
                                key={cardIdx}
                                data-skeleton-card
                                sx={{
                                    width: CARD_WIDTH,
                                    p: metrics.cellPadding / 2,
                                    boxSizing: "border-box",
                                }}
                            >
                                <Box
                                    sx={{
                                        borderRadius: "var(--card-radius)",
                                        border: "1px solid var(--glass-border)",
                                        background: "var(--glass-bg)",
                                        p: { xs: 1.5, sm: 2 },
                                    }}
                                >
                                    {/* 头像 + 标题/副标题：头像 36px 与 SiteCard 默认一致 */}
                                    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mb: 1.5 }}>
                                        <Box sx={{ ...block(36, 36), borderRadius: "50%" }} />
                                        <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                                            <Box sx={{ ...block("62%", 14), mb: 0.75 }} />
                                            <Box sx={block("40%", 10)} />
                                        </Box>
                                    </Box>
                                    {/* 描述两行 */}
                                    <Box sx={{ ...block("100%", 10), mb: 0.75 }} />
                                    <Box sx={block("78%", 10)} />
                                    {/* 标签 chip 占位 */}
                                    <Box sx={{ display: "flex", gap: 0.75, mt: 1.5 }}>
                                        <Box sx={block(44, 18)} />
                                        <Box sx={block(36, 18)} />
                                    </Box>
                                </Box>
                            </Box>
                        ))}
                    </Box>
                </Box>
            ))}
        </Box>
    );
}
