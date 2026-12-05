// 卡片里的文字部分：标题（含失效徽标）与描述。
//
// 从 SiteCard.tsx 搬来的纯搬迁。抽出来的理由和 SiteCardAvatar 一样：卡片 1000 多行
// 里，这三块是「纯展示」—— 不碰任何事件与状态，只看数据与两个显示开关。
// 单独放之后，「搜索命中会高亮」「失效会打个红点」「描述最多显示几行」这些规则
// 各自有了落脚点。
//
// 两个都是具名 memo：卡片会渲染 N 次，props 又全是基本类型，父组件重渲染时
// 它们不会白跑一遍。

import Box from "@mui/material/Box";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { memo } from "react";
import Highlighted from "./Highlighted";
import { summarizeDescription } from "../utils/description";

export interface SiteCardTitleProps {
    name: string;
    /** 搜索词：命中部分要高亮 */
    highlight?: string;
    /** 失效链接：标题后面挂一个红点 */
    dead?: boolean;
    /** 墙视图用更小的字号 */
    compactTitle?: boolean;
}

export const SiteCardTitle = memo(function SiteCardTitle({
    name,
    highlight,
    dead = false,
    compactTitle = false,
}: SiteCardTitleProps) {
    return (
        <Box
            sx={{
                display: "flex",
                alignItems: "center",
                gap: 0.75,
                minWidth: 0,
                flexShrink: 1,
            }}
        >
            <Typography
                className='nav-card-title'
                variant={compactTitle ? "caption" : "subtitle1"}
                title={name}
                sx={{
                    fontWeight: 'medium',
                    // 5 列布局下标题区只有 ~120px，noWrap 会把「Cloudflare 控制台」这类
                    // 名字直接切掉。允许两行、最多两行；标题本身仍带原生 title 提示。
                    display: "-webkit-box",
                    WebkitLineClamp: compactTitle ? 1 : 2,
                    WebkitBoxOrient: "vertical",
                    overflow: "hidden",
                    whiteSpace: compactTitle ? "nowrap" : "normal",
                    overflowWrap: "anywhere",
                    lineHeight: 1.3,
                    // rem 只认根字号，不吃 .nav-root 上那条 font-size: 94% / 107%，
                    // 所以这里显式乘上字号档位变量（与笔记页的 --notes-font-scale 同一档值）。
                    // 兜底 1：卡片被单独渲染（单测 / 脱离 .nav-root 的场景）时不至于算成 0。
                    fontSize: {
                        xs: "calc(0.875rem * var(--font-scale, 1))",
                        sm: "calc(1rem * var(--font-scale, 1))",
                    },
                    transition: "color .2s ease"
                }}>
                <Highlighted text={name} query={highlight} />
            </Typography>
            {dead && (
                // 说清「两次」很重要：用户看到自己天天用的站被标灰，第一反应是这个功能不准。
                // 告诉他判定依据、以及怎么纠偏（右键里那条「标记为可访问」）。
                <Tooltip title='连续两次检测都没连上，可能已失效；右键卡片可「标记为可访问」'>
                    <Box className='nav-dead-dot' aria-label='链接可能已失效'>
                        失效
                    </Box>
                </Tooltip>
            )}
        </Box>
    );
});

export interface SiteCardDescriptionProps {
    description?: string;
    highlight?: string;
    /** 紧凑密度：少显示一行 */
    compact?: boolean;
    /** 开了缩略图：描述区要给它让出空间 */
    withThumb?: boolean;
}

export const SiteCardDescription = memo(function SiteCardDescription({
    description,
    highlight,
    compact = false,
}: SiteCardDescriptionProps) {
    const full = (description || "").trim() || "暂无描述";
    // 展示层只放一句完整意思；完整原文留给 title / Tooltip。
    // 不动 description 本身，设置页、搜索和备份都仍是原文。
    const excerpt = summarizeDescription(full);
    const truncated = excerpt !== full;

    const body = (
        <Typography
            variant='body2'
            title={truncated ? full : undefined}
            sx={{
                color: 'text.secondary',
                display: "-webkit-box",
                // 标准卡 3 行、紧凑密度 2 行；minHeight 保持同排卡片高度一致。
                WebkitLineClamp: compact ? 2 : 3,
                // 短描述仍按两行占位，只有第三行真的要用到时才把卡片撑高；
                // 不预留 3 行空白，否则演示/短描述卡片底部会空一截。
                minHeight: "2.5em",
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
                flexGrow: 1,
                fontSize: { xs: "0.75rem", sm: "0.875rem" }
            }}>
            <Highlighted text={excerpt} query={highlight} />
        </Typography>
    );

    if (!truncated) return body;
    return (
        <Tooltip title={full} placement='bottom-start' enterDelay={500} disableInteractive>
            {body}
        </Tooltip>
    );
});
