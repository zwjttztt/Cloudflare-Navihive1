// src/components/notes/VirtualNoteRows.tsx
// 笔记列表的**逐行窗口**（2026-12-20 第 9 批）。
//
// 与站点卡片的 VirtualSiteRows 同一套：窗口算法全在 utils/virtualWindow + hooks/useVirtualRows，
// 这里只负责把「一行笔记」按行切片挂上、上下用占位撑出总高、给每行套 data-vindex 供焦点
// 钉住。笔记组件本身已是 lazy chunk，所以本文件静态引入 hook 不会把虚拟化代码带回首屏
// index（tests/bundleBudget.test.ts 仍按 272 KB 硬判）。
//
// 行高以现有 56/96 档起步（seed 行的 minHeight），随后由 useVirtualRows 实测修正；
// 量不到（jsdom / 祖先隐藏）直接回退全量，绝不长时间空屏。
// 组标题、时间桶与 LazyGroup 仍在 NotesListPane 里，本组件只管**组内**的行。
import { Box } from "@mui/material";
import type { ReactNode } from "react";
import type { Note } from "../../API/http";
import { useVirtualRows } from "../../hooks/useVirtualRows";

export interface VirtualNoteRowsProps {
    /** 已挂载分组里的笔记（NaviHive 列表是 1 列） */
    items: Note[];
    /** 真正渲染一行（NotesListPane 的 renderNoteRow，交互/样式零复制） */
    renderRow: (note: Note, index: number) => ReactNode;
    /** 56 / 96 档的起步行高（seed 用；真值由 useVirtualRows 实测） */
    rowHeightHint: number;
    /** 换分组 / 切密度 / 换视图时重测行高 */
    resetKey: string;
    /**
     * 搜索 / 多选 / 正在拖拽时强制全量渲染。
     * ⚠️ 关键是**同一套容器 + 同一套行 key**：全量只是把窗口行集合扩展到所有行，
     * 源节点不会被卸载 —— dragstart 里父级会同步置 draggingNoteId，若那时整棵
     * 容器被换掉，浏览器正在拖的源 DOM 就没了，dragend 可能不派发、落点语义不稳。
     */
    forceFull?: boolean;
}

export default function VirtualNoteRows({
    items,
    renderRow,
    rowHeightHint,
    resetKey,
    forceFull = false,
}: VirtualNoteRowsProps) {
    const vr = useVirtualRows({
        // 条数阈值由父级判定；forceFull 时暂停窗口状态（量到的行高仍保留，退出后直接恢复）
        enabled: !forceFull,
        count: items.length,
        view: "list", // 一列
        resetKey,
    });

    // 量不到高度 / 业务闸门要求全量：**仍用同一个容器和同一套行 key**渲染所有行，
    // 只是把窗口行集合扩展到 [0, rows) —— 不切换子树、不换 key，拖拽源节点不会消失。
    const allRows: Array<{ row: number; start: number; end: number }> = [];
    if (forceFull || vr.mode === "full") {
        const cols = 1;
        for (let row = 0; row < Math.ceil(items.length / cols); row++) {
            allRows.push({ row, start: row * cols, end: Math.min(items.length, (row + 1) * cols) });
        }
    }
    const rowSlices = forceFull || vr.mode === "full" ? allRows : vr.rows;
    const rowMode = !forceFull && vr.mode === "window";
    return (
        <Box
            ref={vr.containerRef}
            // forceFull 时仍保持同一个虚拟容器（属性不变），只是行集合扩展为全量
            data-note-virtual-list={forceFull ? "window" : vr.mode}
            onFocusCapture={vr.onFocusCapture}
            onBlurCapture={vr.onBlurCapture}
        >
            {(rowMode || forceFull) && (
                <Box
                    data-vpad='top'
                    aria-hidden='true'
                    style={{ height: forceFull ? 0 : vr.padTop }}
                />
            )}
            {rowSlices.map(row => (
                <Box
                    key={`vrow-${row.row}`}
                    data-vrow={row.row}
                    data-vrow-start={row.start}
                    sx={{
                        // 种子：56/96 档起步；量到之后统一 minHeight（不写死高度，
                        // 内容更长时行自己长高，下一帧实测再把统一行高顶上去）
                        minHeight: rowMode ? vr.rowHeight : rowHeightHint,
                    }}
                >
                    {items.slice(row.start, row.end).map((note, i) => {
                        const idx = row.start + i;
                        return (
                            <Box key={note.id ?? idx} data-vindex={idx}>
                                {renderRow(note, idx)}
                            </Box>
                        );
                    })}
                </Box>
            ))}
            {(rowMode || forceFull) && (
                <Box
                    data-vpad='bottom'
                    aria-hidden='true'
                    style={{ height: forceFull ? 0 : vr.padBottom }}
                />
            )}
        </Box>
    );
}
