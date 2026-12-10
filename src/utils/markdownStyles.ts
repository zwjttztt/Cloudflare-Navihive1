// src/utils/markdownStyles.ts
// markdown 预览的**纯样式常量**（2026-10-25 笔记美化那套排版语言）。
//
// 为什么单独成文件（R-04 拆巨型文件第一刀）：
//   `markdownToReact.tsx` 已经 1200+ 行，其中近 200 行是「颜色/间距/边框」这类
//   与 token 流无关的常量。把它们挪出来后，渲染逻辑与视觉参数各看各的，
//   改配色不用在 1200 行里翻；这个文件没有 JSX、没有运行时依赖，测试也更好定位。
//
// ⚠️ 颜色一律走 index.css 的 --md-* 变量（亮/暗各一套），并且都带旧值兜底 ——
//   导出 HTML / 分享页等没有这份 CSS 的上下文里，外观退回改造前，不会变透明块。
//   间距走 --md-para-gap（紧凑密度下 8px，舒适 12px）。
// ⚠️ `tests/folderViewGuard.test.ts` 会读本文件里的 `const PRE_STYLE` 并断言
//   有 maxWidth:100% + overflowX:auto —— 改这块时别把那两条护栏删掉。
import type { CSSProperties } from "react";
import type { CalloutType } from "./markdownCallout";

export const MD_GAP = "var(--md-para-gap, 12px)";
export const MD_BLOCK_BG = "var(--md-block-bg, rgba(128,128,128,0.14))";
export const MD_BLOCK_BORDER = "var(--md-block-border, transparent)";

/** 标题层级：比例相对正文（em）—— 用户把字号调到 24px，层级跟着一起缩放。
    上间距 > 下间距：标题贴着**它下面**的正文，归属关系才读得出来。 */
export const HEADING_STYLE: Record<number, CSSProperties> = {
    1: { fontSize: "1.75em", margin: "0.8em 0 0.35em" },
    2: { fontSize: "1.42em", margin: "0.85em 0 0.35em" },
    3: { fontSize: "1.2em", margin: "0.9em 0 0.35em" },
    4: { fontSize: "1.06em", margin: "0.9em 0 0.3em" },
    5: { fontSize: "1em", margin: "0.9em 0 0.3em" },
    6: { fontSize: "0.95em", margin: "0.9em 0 0.3em" },
};
export const HEADING_BASE: CSSProperties = { fontWeight: 600, lineHeight: 1.35 };
export const P_STYLE: CSSProperties = { margin: `0 0 ${MD_GAP}` };

export const MARK_STYLE: CSSProperties = {
    background: "var(--md-mark-bg, rgba(250, 204, 21, 0.35))",
    color: "inherit",
    padding: "0 2px",
};
export const INLINE_CODE: CSSProperties = {
    background: "var(--md-inline-code-bg, rgba(128,128,128,0.18))",
    borderRadius: 5,
    padding: "1px 5px",
    fontFamily: "ui-monospace, monospace",
    fontSize: "0.9em",
};
export const PRE_STYLE: CSSProperties = {
    background: MD_BLOCK_BG,
    border: `1px solid ${MD_BLOCK_BORDER}`,
    borderRadius: "var(--notes-radius-block, 10px)",
    padding: 14,
    overflowX: "auto",
    // ⚠️ 防御 flex/网格父容器（min-width:auto 链）：不钳 100% 时 pre 会被
    // 超长行撑开、自身 overflow-x 永不触发（同 cm-content 的坑）。
    maxWidth: "100%",
    margin: `0 0 ${MD_GAP}`,
};
export const CODE_STYLE: CSSProperties = {
    fontFamily: "ui-monospace, monospace",
    fontSize: 13,
    lineHeight: 1.6,
};
export const LIST_STYLE: CSSProperties = { margin: `0 0 ${MD_GAP}`, paddingLeft: 22 };
export const LI_STYLE: CSSProperties = { margin: "2px 0" };
/**
 * 中性色板：非语义类型共用（当前是 `QUOTE`）。
 *
 * 它们都不是**状态语义**色（红黄蓝绿那套在说「这是警告/这是技巧」），只是排版提示，
 * 所以跟着正文走的中性灰才对。提成一个常量也是为了让「同一个色值只写一次」——
 * `tests/hardcodedColorGuard.test.ts` 是按**出现次数**钉 cap 的，复制粘贴一份
 * 同样的 rgba 就会顶破 16 那条线。
 */
const NEUTRAL_CALLOUT = {
    border: "var(--callout-neutral-border, rgba(128,128,128,0.6))",
    bg: "var(--callout-neutral-bg, rgba(128,128,128,0.08))",
    fg: "inherit",
    icon: "❝",
};
/** 内容块配色。深浅色都用半透明色，跟随主题走，不需要单独切 dark 模式。 */
export const CALLOUT_STYLE: Record<CalloutType, { border: string; bg: string; fg: string; icon: string }> = {
    NOTE: { border: "var(--callout-note-border, #3b82f6)", bg: "var(--callout-note-bg, rgba(59,130,246,0.10))", fg: "inherit", icon: "ℹ" },
    TIP: { border: "var(--callout-tip-border, #10b981)", bg: "var(--callout-tip-bg, rgba(16,185,129,0.10))", fg: "inherit", icon: "💡" },
    IMPORTANT: { border: "var(--callout-important-border, #8b5cf6)", bg: "var(--callout-important-bg, rgba(139,92,246,0.10))", fg: "inherit", icon: "❗" },
    WARNING: { border: "var(--callout-warning-border, #f59e0b)", bg: "var(--callout-warning-bg, rgba(245,158,11,0.12))", fg: "inherit", icon: "⚠" },
    QUOTE: NEUTRAL_CALLOUT,
    // FOLD 走 <details> 分支，palette 不会被读到；放这里只为满足类型完整性
    FOLD: { border: "var(--callout-fold-border, rgba(128,128,128,0.6))", bg: "var(--callout-fold-bg, transparent)", fg: "inherit", icon: "▸" },
};

export const QUOTE_STYLE: CSSProperties = {
    borderLeft: "3px solid var(--md-quote-border, rgba(128,128,128,0.45))",
    margin: `0 0 ${MD_GAP}`,
    padding: "2px 0 2px 14px",
    color: "inherit",
    opacity: 0.92,
};
export const HR_STYLE: CSSProperties = {
    border: "none",
    borderTop: "1px solid var(--md-rule, rgba(128,128,128,0.3))",
    margin: "24px 0",
};
/** `***` 的分隔变体：居中三点。`---` 仍是上面那条细线（长文分章用点，切小节用线） */
export const DOTS_RULE_STYLE: CSSProperties = {
    margin: "24px 0",
    textAlign: "center",
    color: "var(--md-rule, rgba(128,128,128,0.55))",
    letterSpacing: "0.7em",
    textIndent: "0.7em",
    fontSize: "0.9em",
    lineHeight: 1,
    userSelect: "none",
};
/** 折叠块（`> [!FOLD]`）：原生 details，展开/收起交给浏览器 */
export const FOLD_STYLE: CSSProperties = {
    margin: `0 0 ${MD_GAP}`,
    padding: "10px 14px",
    borderRadius: "var(--notes-radius-block, 10px)",
    border: `1px solid ${MD_BLOCK_BORDER}`,
    background: MD_BLOCK_BG,
};
export const FOLD_SUMMARY_STYLE: CSSProperties = {
    cursor: "pointer",
    fontSize: 14,
    fontWeight: 600,
    listStyle: "revert",
};

export const TABLE_STYLE: CSSProperties = {
    borderCollapse: "collapse",
    margin: `0 0 ${MD_GAP}`,
    maxWidth: "100%",
    display: "block",
    overflowX: "auto",
};
export const TH_STYLE: CSSProperties = {
    border: `1px solid var(--md-block-border, rgba(128,128,128,0.35))`,
    padding: "6px 10px",
    textAlign: "left",
    background: "var(--md-table-head-bg, rgba(128,128,128,0.12))",
};
export const TD_STYLE: CSSProperties = {
    border: `1px solid var(--md-block-border, rgba(128,128,128,0.35))`,
    padding: "6px 10px",
};
export const TASK_ROW: CSSProperties = { display: "flex", alignItems: "flex-start", gap: 6 };
export const CHECKBOX: CSSProperties = { marginTop: 4, flexShrink: 0 };
