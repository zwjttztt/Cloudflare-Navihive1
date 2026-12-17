// src/components/notes/markdownToolbarSpec.tsx
// 格式工具栏的纯数据 / 样式常量（从 markdownToolbar.tsx 拆出，2026-12-17 P3）。
//
// 拆出理由：TOOL_GROUPS、标题下拉、代码语言、菜单行样式都是静态配置，
// 与工具栏的状态机（锚点、上传、附件）无关；放在一起让主组件只剩交互逻辑。
// 现有引用仍从 markdownToolbar 走，行为与渲染顺序不变。

import { ReactNode } from "react";
import ChecklistIcon from "@mui/icons-material/Checklist";
import CodeIcon from "@mui/icons-material/Code";
import FormatBoldIcon from "@mui/icons-material/FormatBold";
import FormatColorTextIcon from "@mui/icons-material/FormatColorText";
import FormatItalicIcon from "@mui/icons-material/FormatItalic";
import FormatListBulletedIcon from "@mui/icons-material/FormatListBulleted";
import FormatListNumberedIcon from "@mui/icons-material/FormatListNumbered";
import FormatQuoteIcon from "@mui/icons-material/FormatQuote";
import StrikethroughIcon from "@mui/icons-material/StrikethroughS";

/** 表格菜单里的常用尺寸：给几个现成的，不逼用户先想行列数 */
export const TABLE_PRESETS: { label: string; rows: number; cols: number }[] = [
    { label: "2 行 × 3 列", rows: 2, cols: 3 },
    { label: "3 行 × 4 列", rows: 3, cols: 4 },
    { label: "4 行 × 5 列", rows: 4, cols: 5 },
];

export interface ToolSpec {
    key: string;
    icon?: ReactNode;
    label?: string;
    title: string;
    before: string;
    after?: string;
    placeholder?: string;
    /**
     * 对应 `EDITOR_SHORTCUTS` 的 id。有绑定 → tooltip 显示快捷键；
     * 没有（留空）→ 只显示名称，不显示一个按了没反应的键。
     */
    shortcutId?: string;
    /**
     * 这是**行首前缀**（引用 / 列表），不是「在光标处包一段」。
     * 必须走 toggleLinePrefix —— 否则光标停在行尾时前缀会掉在行中间。
     */
    linePrefix?: boolean;
}

/**
 * 工具栏分组：参照 inkstone 收成「强调 | 列表」两段独立图标。
 *
 * ⚠️ `shortcutId` 指向 `EDITOR_SHORTCUTS` 里的条目（不是快捷键字符串本身）。
 * 渲染时用 `comboFor(id)` 反查 —— 这样平台差异（mac ⌘ / 其它 Ctrl）只在一处处理，
 * 加新快捷键时也永远不会出现「菜单上写的和实际按的不一致」。
 */
export const TOOL_GROUPS: { name: string; tools: ToolSpec[] }[] = [
    {
        name: "强调",
        tools: [
            {
                key: "bold",
                icon: <FormatBoldIcon fontSize='small' />,
                title: "加粗",
                before: "**",
                after: "**",
                placeholder: "粗体",
                shortcutId: "bold",
            },
            {
                key: "italic",
                icon: <FormatItalicIcon fontSize='small' />,
                title: "斜体",
                before: "*",
                after: "*",
                placeholder: "斜体",
                shortcutId: "italic",
            },
            {
                key: "strike",
                icon: <StrikethroughIcon fontSize='small' />,
                title: "删除线",
                before: "~~",
                after: "~~",
                placeholder: "删除",
                shortcutId: "strikethrough",
            },
            {
                key: "highlight",
                icon: <FormatColorTextIcon fontSize='small' />,
                title: "高亮",
                before: "==",
                after: "==",
                placeholder: "高亮",
            },
            {
                key: "code",
                icon: <CodeIcon fontSize='small' />,
                title: "行内代码",
                before: "`",
                after: "`",
                placeholder: "code",
                shortcutId: "inline-code",
            },
        ],
    },
    {
        name: "列表",
        tools: [
            {
                key: "ul",
                icon: <FormatListBulletedIcon fontSize='small' />,
                title: "无序列表",
                before: "- ",
                placeholder: "列表项",
                shortcutId: "bullet-list",
                linePrefix: true,
            },
            {
                key: "ol",
                icon: <FormatListNumberedIcon fontSize='small' />,
                title: "有序列表",
                before: "1. ",
                placeholder: "列表项",
                shortcutId: "ordered-list",
                linePrefix: true,
            },
            {
                key: "task",
                icon: <ChecklistIcon fontSize='small' />,
                title: "任务列表",
                before: "- [ ] ",
                placeholder: "要做的事",
                shortcutId: "task-list",
                linePrefix: true,
            },
            {
                key: "quote",
                icon: <FormatQuoteIcon fontSize='small' />,
                title: "引用",
                before: "> ",
                placeholder: "引用",
                shortcutId: "quote",
                linePrefix: true,
            },
        ],
    },
];

/**
 * 窄屏（`narrow`）第一行只留这 6 个图标按钮：加粗 / 斜体 / 删除线 + 无序 / 有序 / 任务。
 * 加上「标题层级」「链接」正好 8 个 —— 都是**写字时就地要用**的。
 *
 * 为什么不按整组留：强调组里的「高亮」、列表组里的「引用」都是一天用不了两次的，
 * 留在第一行只会把 390px 的工具栏从 1 行顶成 3 行（P2-1 的原始问题）。
 * 它们收进「插入」下拉后仍是两次点击可达，功能一个不丢。
 */
export const NARROW_INLINE_KEYS = new Set(["bold", "italic", "strike", "ul", "ol", "task"]);

/**
 * 代码块语言下拉（阶段四第 12 条）。
 *
 * 预览层（markdown-it）本来就会把 ```js 渲染成 `<code class="language-js">`
 * —— 差的一直只是「怎么把语言标上去」这个入口，所以这里只做选择，不碰渲染。
 * 第一项留空 = 纯文本：不标语言时预览就是普通 <pre>，别逼用户非选一个。
 */
export const CODE_LANGUAGES: { label: string; value: string }[] = [
    { label: "纯文本", value: "" },
    { label: "JavaScript", value: "js" },
    { label: "TypeScript", value: "ts" },
    { label: "Python", value: "python" },
    { label: "Bash / Shell", value: "bash" },
    { label: "JSON", value: "json" },
    { label: "HTML", value: "html" },
    { label: "CSS", value: "css" },
    { label: "SQL", value: "sql" },
    { label: "Java", value: "java" },
    { label: "Go", value: "go" },
    { label: "Rust", value: "rust" },
    { label: "C / C++", value: "cpp" },
    { label: "YAML", value: "yaml" },
    { label: "Markdown", value: "markdown" },
    { label: "Mermaid 图表", value: "mermaid" },
    { label: "Diff", value: "diff" },
];

/**
 * 下拉菜单项里「左边名字、右边快捷键」那套排版。
 *
 * ⚠️ 只能走 `sx`，**不能**写 `slotProps={{ root: { style: … } }}` ——
 * MUI v9 的 MenuItem 压根没有 slotProps 这个 prop（它不是 ButtonBase），
 * 写了 tsc -b 直接报 TS2769。之前 10 个菜单项各写一遍，也是同一个错。
 */
export const menuRowSx = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 2,
} as const;

/** 标题层级下拉（H1/H2/H3）—— 标题是「行首加前缀」，走另一条路径 */
/**
 * 标题下拉的 7 档（inkstone 的 `setHeading(0..6)`）。
 * `shortcutId` 用来查快捷键显示在菜单项右侧 —— 别在这里硬写 "Ctrl+Alt+2"，
 * 平台差异（mac 是 ⌘）由 editorShortcuts 统一处理。
 */
export const HEADING_LEVELS: { level: string; label: string; prefix: string; value: number; shortcutId: string }[] = [
    // ⚠️ 2026-07 文案对齐 inkstone zh-CN：
    //   workspace.paragraph      = "正文"
    //   workspace.heading_value0 = "{value0} 级标题"
    // 之前写的是「正文（去掉标题）」「H1 一级标题」—— 那个 H1 冗余（菜单项在标题组里，
    // 「1 级标题」已经够了），而解释性文案该放 Tooltip 不该占菜单项文字。
    { level: "0", label: "正文", prefix: "", value: 0, shortcutId: "paragraph" },
    { level: "1", label: "1 级标题", prefix: "# ", value: 1, shortcutId: "h1" },
    { level: "2", label: "2 级标题", prefix: "## ", value: 2, shortcutId: "h2" },
    { level: "3", label: "3 级标题", prefix: "### ", value: 3, shortcutId: "h3" },
    { level: "4", label: "4 级标题", prefix: "#### ", value: 4, shortcutId: "h4" },
    { level: "5", label: "5 级标题", prefix: "##### ", value: 5, shortcutId: "h5" },
    { level: "6", label: "6 级标题", prefix: "###### ", value: 6, shortcutId: "h6" },
];
