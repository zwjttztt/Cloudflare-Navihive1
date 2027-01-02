// 分组面板的置顶头部（阶段 1 从 GroupCard.tsx 纯提取）：
// 强调色条 / 折叠按钮 / 分组名与「智能视图」角标 / 站点数 / 工具条插槽。
// DOM、className、aria-label、sx 保持原样；工具条作为 ReactNode 从 GroupCard 传入，
// 避免把这个展示壳与工具条的十几项事件依赖混在一起。
import type { ReactNode } from "react";
import { Box, IconButton, Tooltip, Typography } from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";

export interface GroupCardHeaderProps {
    groupName: string;
    siteCount: number;
    isVirtualGroup: boolean;
    isCollapsed: boolean;
    toggleCollapsed: () => void;
    globalSiteSort: boolean;
    toolbar: ReactNode;
}

export default function GroupCardHeader({
    groupName,
    siteCount,
    isVirtualGroup,
    isCollapsed,
    toggleCollapsed,
    globalSiteSort,
    toolbar,
}: GroupCardHeaderProps) {
    return (
        <Box
            className='nav-sticky'
            sx={{
                display: 'flex',
                flexDirection: { xs: 'column', sm: 'row' },
                justifyContent: 'space-between',
                alignItems: { xs: 'flex-start', sm: 'center' },
                mb: isCollapsed ? 0 : 2.5,
                gap: 1,
                py: 1,
                px: 1,
                mx: -1,

                // 5% 分组强调色做底：卡片滑过时既能糊掉背后，又能看出「这是哪一组」；
                // 透明度压得很低，避免九个分组变成九块彩色补丁。
                bgcolor: "color-mix(in srgb, var(--group-accent) 4%, transparent)",
                border: "1px solid color-mix(in srgb, var(--group-accent) 9%, transparent)",
                borderRadius: "var(--radius-md, 10px)",

                backdropFilter: "blur(var(--blur-sm))",
                WebkitBackdropFilter: "blur(var(--blur-sm))"
            }}
        >
            <Box
                sx={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 0.5,
                    // ⚠️ 必须能收缩：超长分组名（连续无空格字符）在 flex 行里默认
                    // min-width:auto 拒绝收缩，会把整条头部连同右侧「编辑/分享」
                    // 工具条一起撑出视口 —— 用户就再也点不到「编辑分组」了
                    // （2026-10-18 用户报告「整个分组不能编辑」）。
                    minWidth: 0,
                    flex: "1 1 auto",
                }}
            >
                {/* 分组强调色条：没单独设色时按分组 id 自动给一个稳定色 */}
                <Box
                    className='nav-group-accent-bar'
                    sx={{
                        // 只是一条细线标记，不铺整块背景：宽度由 token 统一控制
                        width: "var(--group-accent-width)",
                        height: 20,
                        borderRadius: "var(--radius-xs)",
                        bgcolor: "var(--group-accent)",
                        flexShrink: 0,
                    }}
                />
                <Tooltip title={isCollapsed ? "展开分组" : "收起分组"}>
                    <IconButton
                        size='small'
                        onClick={toggleCollapsed}
                        aria-label={isCollapsed ? "展开分组" : "收起分组"}
                        aria-expanded={!isCollapsed}
                        // 6 + 20 + 6 = 32px，small 默认的 5px 内边距只有 30
                        sx={{ ml: -0.5, p: 0.75 }}
                    >
                        {isCollapsed ? (
                            <ExpandMoreIcon fontSize='small' />
                        ) : (
                            <ExpandLessIcon fontSize='small' />
                        )}
                    </IconButton>
                </Tooltip>
                <Typography
                    variant='h5'
                    component='h2'
                    sx={{
                        fontWeight: '600',
                        color: 'text.primary',
                        mb: { xs: 1, sm: 0 },
                        // 超长 / 连续无空格的分组名在标题处断行，不横向撑破头部
                        wordBreak: 'break-all',
                        overflowWrap: 'anywhere',
                        minWidth: 0,
                    }}
                >
                    {groupName}
                    {/* L3：虚拟分组与真实分组平级混排，但它不能增删改 ——
                        给一个「智能视图」角标说清楚为什么没有管理入口。 */}
                    {isVirtualGroup ? (
                        <Typography
                            component='span'
                            variant='caption'
                            sx={{
                                ml: 0.75,
                                px: 0.6,
                                py: 0.1,
                                borderRadius: 'var(--radius-xs, 6px)',
                                border: '1px solid var(--neutral-hairline)',
                                color: 'text.secondary',
                                fontSize: 11,
                                whiteSpace: 'nowrap',
                            }}
                        >
                            智能视图
                        </Typography>
                    ) : null}
                </Typography>
                <Box
                    component='span'
                    sx={{
                        ml: 0.75,
                        mb: { xs: 1, sm: 0 },
                        px: 0.85,
                        py: 0.15,
                        borderRadius: "999px",
                        border: "1px solid color-mix(in srgb, var(--group-accent) 16%, transparent)",
                        bgcolor: "color-mix(in srgb, var(--group-accent) 9%, transparent)",
                        color: "text.secondary",
                        fontSize: 11.5,
                        fontWeight: 500,
                        lineHeight: 1.5,
                        whiteSpace: "nowrap",
                    }}
                >
                    {siteCount} 个站点
                </Box>
            </Box>

            {globalSiteSort && (
                <Typography
                    variant='caption'
                    sx={{
                        color: 'text.secondary',
                        display: { xs: 'none', sm: 'inline' },
                        alignSelf: 'center'
                    }}
                >
                    可拖拽卡片到其他分组
                </Typography>
            )}

            {toolbar}
        </Box>
    );
}
