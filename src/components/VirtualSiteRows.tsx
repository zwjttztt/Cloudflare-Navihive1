// src/components/VirtualSiteRows.tsx
// 长列表的行窗口渲染（2026-12-20，**按需加载**）。
//
// 为什么单独成一个 lazy chunk：useVirtualRows 的「量高 / 滚动 / 焦点钉住」与行窗口渲染
// 只在真有几百张卡、且业务闸门允许时才会用到；把它静态引到 GroupCard 会让首屏 index
// 块白背约 4.7 KB（第一版就因此顶破 272 的 5% 线）。现在 GroupCard 只留轻量的
// shouldVirtualize 判定 + Suspense 小批兜底（40 张），命中闸门才动态加载本组件。
//
// 渲染结构与 GroupCard 普通网格同构：外层 → padTop → 行（flex-wrap，列宽断点同
// GroupCard 的 cardBoxSx，卡片拉伸对齐）→ padBottom。卡片本体由调用方 renderSite 供给
// （SiteCard 仍在首屏 chunk，交互 / data-nav-card / 右键 / 设置入口全部原样）。
import { Box } from "@mui/material";
import type { ReactNode } from "react";
import type { Site } from "../API/http";
import type { Density, ViewMode } from "../context/uiPrefsStore";
import { useVirtualRows } from "../hooks/useVirtualRows";
import { densityMetrics } from "../utils/densityMetrics";

export interface VirtualSiteRowsProps {
    /** 该分组被渲染的站点（普通模式就是 orderedSites） */
    sites: Site[];
    viewMode: ViewMode;
    density: Density | string | null;
    /** 这串变了就丢掉已量到的行高重新量（换分组 / 切密度） */
    resetKey: string;
    /** 外层 margin：与 GroupCard 普通网格的 gridGap 一致 */
    gridGap: number;
    /** 单元格宽度：与 GroupCard 的 cardBoxSx.width 同源 */
    cellWidth: string | Record<string, string>;
    /** 真正渲染一张卡（GroupCard 的 SiteCard，保持全部交互） */
    renderSite: (site: Site, index: number) => ReactNode;
}

export default function VirtualSiteRows({
    sites,
    viewMode,
    density,
    resetKey,
    gridGap,
    cellWidth,
    renderSite,
}: VirtualSiteRowsProps) {
    const metrics = densityMetrics(density);
    const vr = useVirtualRows({
        enabled: true, // 调用方（GroupCard）已过条数阈值与全部业务闸门
        count: sites.length,
        view: viewMode,
        resetKey,
    });

    // 量不到高度（jsdom / 祖先隐藏）→ 回退全量渲染：不画虚拟容器 / 行 / 占位，
    // 就像没启用虚拟化一样把卡片全挂上，绝不长时间空屏或只留种子两行。
    if (vr.mode === "full") {
        return (
            <>
                {sites.map((site, idx) => (
                    <Box key={site.id ?? idx}>{renderSite(site, idx)}</Box>
                ))}
            </>
        );
    }

    const rowMode = vr.mode === "window";
    return (
        <Box
            ref={vr.containerRef}
            data-virtual-list={vr.mode}
            onFocusCapture={vr.onFocusCapture}
            onBlurCapture={vr.onBlurCapture}
            sx={{ display: "block", margin: gridGap }}
        >
            {rowMode && (
                <Box
                    data-vpad='top'
                    aria-hidden='true'
                    style={{ height: vr.padTop }}
                    sx={{ flexShrink: 0 }}
                />
            )}
            {vr.rows.map(row => (
                <Box
                    key={`vrow-${row.row}`}
                    data-vrow={row.row}
                    data-vrow-start={row.start}
                    sx={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "stretch",
                        // 种子阶段按自然高度；量到之后统一 minHeight（不是死高度，
                        // 内容更长时行会自己长高，下一帧量到再把统一行高顶上去）
                        minHeight: rowMode ? vr.rowHeight : undefined,
                    }}
                >
                    {sites.slice(row.start, row.end).map((site, i) => {
                        const idx = row.start + i;
                        return (
                            <Box
                                key={site.id ?? idx}
                                data-vindex={idx}
                                sx={{
                                    width: cellWidth,
                                    padding: metrics.cellPadding,
                                    boxSizing: "border-box",
                                    display: "flex",
                                    flexDirection: "column",
                                }}
                            >
                                {renderSite(site, idx)}
                            </Box>
                        );
                    })}
                </Box>
            ))}
            {rowMode && (
                <Box
                    data-vpad='bottom'
                    aria-hidden='true'
                    style={{ height: vr.padBottom }}
                    sx={{ flexShrink: 0 }}
                />
            )}
        </Box>
    );
}
