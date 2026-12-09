import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useImperativeHandle, useState, type Ref } from "react";
import { EditorState, StateEffect, StateField, Transaction } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, placeholder, Decoration, type DecorationSet } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxHighlighting, defaultHighlightStyle, HighlightStyle, bracketMatching, indentUnit } from "@codemirror/language";
// ⚠️ `@lezer/highlight` 没写进 package.json，这里**是故意的**：它是 @codemirror/language 的
// 硬运行时依赖（`@codemirror/language/dist/index.d.ts` 第 6 行就 `import ... from '@lezer/highlight'`），
// 所以 `npm ci` 一定会装上、import 一定解析得到。
// 往 package.json 里加它等于必须同步 package-lock.json，而 CI 四个 job 全跑 `npm ci`，
// 锁文件不一致就是整场红 —— 为了一个「本来就已经在依赖树里」的包付这个代价不值。
import { tags as t } from "@lezer/highlight";
import { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { autocompletion, completionKeymap } from "@codemirror/autocomplete";

import { Compartment } from "@codemirror/state";
import { livePreview, type LiveRenderer } from "./NoteEditorLivePreview";
import { editorHandle, type NoteEditorHandle } from "../utils/noteEditorHandle";
import { EDITOR_SHORTCUTS, comboFor, toCodeMirrorKey } from "../utils/editorShortcuts";
import { htmlToMarkdown, looksLikeMarkdown, markdownLink } from "../utils/htmlToMarkdown";
import { moveLineUp, moveLineDown, deleteLine, indentMore, indentLess, undo, redo } from "@codemirror/commands";
import { typewriter, typewriterCompartment } from "./NoteTypewriter";
import {
    codeFenceSource,
    tagSource,
    wikiLinkSource,
    type CompletionSources,
} from "../utils/noteCompletion";

// 字体/字号走 CSS 变量而不是把值写死进 theme：设置面板改字号时不用重建编辑器
//（重建会丢撤销历史）。变量由宿主元素上的 style 提供。
const theme = EditorView.theme({
    "&": {
        height: "100%",
        color: "inherit",
        backgroundColor: "transparent",
        fontSize: "var(--note-editor-font-size, 14px)",
    },
    ".cm-scroller": {
        // ⚠️ overflow-x 也固定成 hidden：横向滚动条一旦来去，同样会挤窄内容、
        // 让 max-width:100% 的图片被等比重新缩放 —— 和「刚出现上下滚轮时抖动」同源。
        overflowX: "hidden",
        overflowY: "auto",
        // ⚠️ **这一条才是「编辑区拖到刚出上下滚动条就抖」的关门一脚**：
        // `overflow:auto` 下滚动条「出现/消失」会让内容宽度变 10px，而图片是
        // `max-width:100%; height:auto`，文字行也会因换行数变化而改总高 → 总高越过
        // 临界 → 滚动条又消失 → 宽度回来 → 高度又回来 → 滚动条又出现……无限循环。
        // `scrollbar-gutter: stable` 让滚动条槽位**恒定预留**，出不出滚动条宽度都不变，
        // 这个回路直接断开（2026-10-09 上一轮只补了 widget 的 ResizeObserver，没断这层）。
        scrollbarGutter: "stable",
        fontFamily: "var(--note-editor-font, ui-monospace, monospace)",
        lineHeight: "1.75",
    },
    ".cm-content": {
        padding: "16px 8px",
        minHeight: "100%",
        // ⚠️ 这里**不设** caretColor：交给 index.css 的 `.cm-editor .cm-content` 钉死。
        // 原因见那边注释 —— `currentColor` 会在光标所在的 token 元素上解析，
        // 于是光标会跟着语法高亮变色（链接 token 里变蓝、浅色 token 里发白到看不见）。
        // ⚠️ 必须钳住宽度（用户报「开启渲染后代码长度过长未出现横向滚轮」）：
        // .cm-scroller 是 flex 容器，cm-content 作为 flex 子项默认 min-width:auto，
        // 会被超长行/渲染块撑到内容宽 —— 即时渲染 widget 里的 <pre>（width:auto）
        // 跟着等宽，内部 overflow-x:auto 永远不触发，长代码被
        // .cm-scroller{overflow-x:hidden} 直接裁掉、无任何滚动条。
        // 钳到 100% 后 pre 以视口宽为界，自己出横向滚动条。
        maxWidth: "100%",
    },
    // ⚠️ 行号（gutter）不要用 opacity 淡化：元素 opacity 会把整块（含边框）当一张图
    //    混到后面的底上，实测亮色下行号只有 **3.69:1**（14px 小字线 4.5）。改成直接
    //    用 --text-muted 一个旋钮表达「淡」：亮色 rgba(15,23,42,.6) 压白 4.70、
    //    暗色 rgba(255,255,255,.5) 压深底 6.5 左右，两态都过线。
    //    （同一条规矩见 BuildBadge：别在 token 之外再叠第二层透明度。）
    ".cm-gutters": { backgroundColor: "transparent", color: "var(--text-muted)", borderRight: "1px solid var(--neutral-hairline)" },
    ".cm-activeLine": { backgroundColor: "var(--neutral-wash)" },
    "&.cm-focused": { outline: "none" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "var(--editor-selection)" },
});

/**
 * 编辑器内查找/替换面板（@codemirror/search）的样式。
 * 走 `currentColor` + 半透明底：文字色跟随宿主（亮/暗色都自动对），
 * 背景是「当前文字色 10%  tint」的毛玻璃，跟应用其它弹层一个调性。
 * 不写死亮/暗 —— 编辑器不在 MUI 主题树里，拿不到 darkMode。
 */
const searchPanelTheme = EditorView.theme({
    ".cm-panel.cm-search": {
        backgroundColor: "color-mix(in srgb, currentColor 9%, transparent)",
        color: "inherit",
        border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
        borderRadius: "10px",
        padding: "6px 8px",
        margin: "6px",
        backdropFilter: "blur(8px)",
        WebkitBackdropFilter: "blur(8px)",
        boxShadow: "var(--shadow-float)",
    },
    ".cm-search .cm-textfield": {
        backgroundColor: "color-mix(in srgb, currentColor 12%, transparent)",
        color: "inherit",
        border: "1px solid color-mix(in srgb, currentColor 20%, transparent)",
        borderRadius: "6px",
        padding: "4px 8px",
        fontFamily: "inherit",
        outline: "none",
    },
    ".cm-search .cm-textfield:focus": {
        borderColor: "var(--accent, #5b8def)",
    },
    ".cm-search .cm-button": {
        backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)",
        color: "inherit",
        border: "1px solid color-mix(in srgb, currentColor 20%, transparent)",
        borderRadius: "6px",
        padding: "3px 10px",
        fontFamily: "inherit",
        cursor: "pointer",
    },
    ".cm-search .cm-button:hover": {
        backgroundColor: "color-mix(in srgb, currentColor 22%, transparent)",
    },
    ".cm-search .cm-button[aria-disabled='true']": {
        opacity: ".45",
        cursor: "default",
    },
    // 命中高亮：普通命中 + 当前命中，都用同色系但不同浓度，亮/暗都看得见
    ".cm-searchMatch": {
        backgroundColor: "var(--editor-match)",
        outline: "1px solid var(--editor-match-active)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
        backgroundColor: "var(--editor-match-active)",
        outline: "1px solid var(--editor-match-ring)",
    },
});

/** 补全面版的样式：与查找面板（searchPanelTheme）同一套调性 —— 「当前文字色 + 半透明底」。 */
const completionTheme = EditorView.theme({
    ".cm-tooltip.cm-tooltip-autocomplete": {
        // ⚠️ tooltip 是**绝对定位在编辑器容器外**的浮层，拿不到 MUI 主题变量，
        // 所以用 currentColor 派生：文字色跟随宿主，背景是它的 9% tint，
        // 亮色/暗色主题都能自动对上（写死白色在暗色下会是一块刺眼的白板）。
        "&": {
            backgroundColor: "color-mix(in srgb, currentColor 9%, transparent)",
            color: "inherit",
            border: "1px solid color-mix(in srgb, currentColor 22%, transparent)",
            borderRadius: "10px",
            backdropFilter: "blur(10px)",
            WebkitBackdropFilter: "blur(10px)",
            boxShadow: "var(--shadow-float)",
            overflow: "hidden",
            maxHeight: "16em",
        },
        "& > ul": {
            fontFamily: "inherit",
            fontSize: "calc(var(--note-editor-font-size, 14px) - 1px)",
            maxHeight: "16em",
        },
        "& > ul > li": {
            padding: "4px 10px",
            lineHeight: 1.5,
            display: "flex",
            alignItems: "baseline",
            gap: 6,
        },
        "& > ul > li:hover": {
            backgroundColor: "color-mix(in srgb, currentColor 16%, transparent)",
        },
        "& > ul > li[aria-selected]": {
            backgroundColor: "color-mix(in srgb, currentColor 26%, transparent)",
            color: "inherit",
        },
        // 右侧的补充说明（笔记摘要 / 「N 篇笔记」）：次级信息，压暗一档
        "& .cm-completionMatchedText": {
            // 命中的字符：下划线比加粗好读，也不改变字形宽度（不会让候选抖动）
            textDecoration: "underline",
            textDecorationThickness: "1px",
        },
    },
    ".cm-completionLabel": { flex: "0 0 auto" },
    ".cm-completionDetail": {
        flex: "1 1 auto",
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontStyle: "normal",
        opacity: 0.62,
        fontSize: ".92em",
        textAlign: "right",
    },
});

/**
 * Markdown 结构记号（`#` / `-` / `>` 这些）的颜色覆盖。
 *
 * 为什么需要：`defaultHighlightStyle` 把 `tags.meta` 钉成 `#404740`，而 Markdown 的
 * `HeaderMark` / `ListMark`（`#`、`-`）标的是 `tags.processingInstruction` ——
 * 它是 `tags.meta` 的**子标签**，于是也吃这条色。亮色下 #404740 压白纸面是 9.4:1（没问题），
 * 暗色下压深纸面只有 **1.7:1**（对比度审计实测 1.55:1）：14px 的 `#` 和 `-` 基本等于看不见
 *（2026-10-31 对比度审计报的那 3 处）。
 *
 * 修法：这里只覆盖「结构记号」这一个 tag，颜色交给 CSS 变量 --notes-mark 随主题走
 * （亮 #404740 = 原值，视觉零变化；暗 #9aa79a 是另挑的，实测见 index.css 的注释）。
 *
 * 🔴 **顺序是这件事的全部技术要点**：同一 tag 上**先注册者优先** ——
 *    本扩展必须排在 `syntaxHighlighting(defaultHighlightStyle)` **之前**。
 *    原因（CodeMirror 内部）：两条高亮规则生成的是两个同特异度的单类选择器，
 *    谁在样式表里靠后谁赢；而 @codemirror/view 挂样式表时是
 *    `StyleModule.mount(root, styleModules.concat(baseTheme).reverse())` —— 反转之后
 *    **facet 里排在前面**的模块反而**最后**插入，于是拿到最高优先级。所以写成
 *    「自定义在前、default 在后」才生效；顺序写反**不会报错、不会有任何提示**，
 *    只是静默失效。TESTS：tests/notesMarkColor.test.ts 钉着这个顺序。
 */
const markHighlight = HighlightStyle.define([
    { tag: t.meta, color: "var(--notes-mark)" },
]);

/**
 * 没传 `completionSources` 时的兜底：补全扩展照样装（钩子和 keymap 都在），
 * 但一个候选都不吐 —— 免得调用方的 null 分支一路判到底。
 */
const EMPTY_SOURCES: CompletionSources = { notes: () => [], tags: () => [] };

/**
 * 取光标所在「段落」的范围：从光标行往上到空行为止、往下到空行为止。
 * 「编辑区实时渲染」与「专注模式」共用这一套判定 —— 两处口径必须一致，
 * 否则会出现「实时渲染的那段正好是被淡化的那段」的怪现象。
 */
function paragraphRange(state: EditorState, pos: number): { from: number; to: number } {
    const doc = state.doc;
    const line = doc.lineAt(pos);
    let start = line;
    while (start.number > 1) {
        const prev = doc.line(start.number - 1);
        if (prev.text.trim() === "") break;
        start = prev;
    }
    let end = line;
    while (end.number < doc.lines) {
        const next = doc.line(end.number + 1);
        if (next.text.trim() === "") break;
        end = next;
    }
    return { from: start.from, to: end.to };
}

/** 在光标处插入文本并把光标移到插入内容之后 */
function insertText(view: EditorView, text: string): void {
    const { from, to } = view.state.selection.main;
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.paste" });
}

/**
 * 粘贴 / 拖拽图片（N3）：先插「上传中…」占位符（独占一行，避免打断当前段），
 * 上传完把占位符里的随机 token 换成最终 url。多张图各自带不同 token，互不干扰。
 * 上传失败则把 token 换成「上传失败」，让用户看得见而不是凭空消失。
 */
async function uploadAndInsertImage(
    view: EditorView,
    file: File,
    uploadFn: (f: File) => Promise<{ url: string; filename: string }>,
    onDetachedUpload?: (placeholder: string, replacement: string) => Promise<void>
): Promise<void> {
    const token = `uploading-${Math.random().toString(36).slice(2, 8)}`;
    const placeholder = `上传中…<!-- ${token} -->`;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const at = line.to;
    const needsLead = at > 0 && view.state.doc.lineAt(at).length > 0;
    const text = (needsLead ? "\n" : "") + placeholder + "\n";
    view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
    const replaceToken = (replacement: string) => {
        if (!view.dom.isConnected) { void onDetachedUpload?.(placeholder, replacement); return; }
        const doc = view.state.doc.toString();
        const idx = doc.indexOf(placeholder);
        if (idx < 0) return;
        view.dispatch({ changes: { from: idx, to: idx + placeholder.length, insert: replacement }, userEvent: "input.paste" });
    };
    try {
        const { url, filename } = await uploadFn(file);
        replaceToken(markdownLink(filename, url, file.type.startsWith("image/")));
    } catch {
        replaceToken(`<!-- 上传失败：${file.name.replace(/[<>\r\n]/g, " ").replace(/--/g, "—")} -->`);
    }
}

/** 淡化一整行（专注模式用）。用 className 走主题变量，亮/暗色都能看得出层次。 */
const DIMMED_LINE_DECORATION = Decoration.line({ class: "cm-focus-dimmed" });

/** 承载专注模式的装饰集；null = 关闭。 */
const setFocusEffect = StateEffect.define<DecorationSet | null>();

/** 即时渲染的开关用 Compartment 换扩展 —— 重建编辑器会丢撤销历史，不能那么干。 */
const liveCompartment = new Compartment();

/** 行号槽也走 Compartment：它要跟着「即时渲染」开/关热插拔（原因见下面的 effect）。 */
const gutterCompartment = new Compartment();

const focusField = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
        for (const effect of tr.effects) {
            if (effect.is(setFocusEffect)) return effect.value ?? Decoration.none;
        }
        return tr.docChanged || tr.selection ? value.map(tr.changes) : value;
    },
    provide: f => EditorView.decorations.from(f),
});

export interface NoteEditorProps {
    value: string;
    onChange: (value: string) => void;
    editorRef: Ref<NoteEditorHandle>;
    /** 显示行号（设置面板「显示行号」）。默认开。改这项会重建编辑器（key 由调用方拼） */
    lineNumbers?: boolean;
    /** 拼写检查（设置面板「拼写检查」）。默认关 —— 与 CodeMirror 的覆盖层配合不佳 */
    spellcheck?: boolean;
    /** 等宽 / 无衬线（设置面板「编辑器字体」），只换 CSS 变量，不重建 */
    font?: "mono" | "sans";
    /** 编辑器字号（px），只换 CSS 变量，不重建 */
    fontSize?: number;
    /** 缩进宽度（设置面板「缩进宽度」2/4）。是扩展：改了会重建编辑器（key 由调用方拼） */
    indentWidth?: 2 | 4;
    /**
     * 源码滚动时把「滚了多少比例」报出去（设置面板「滚动同步」用）。
     * 报比例而不是像素：预览与源码行高不同，像素对不齐，比例才稳。
     */
    onScrollRatio?: (ratio: number) => void;
    /**
     * 专注模式（inkstone 编辑器页同名功能）：把光标所在段落**以外**的内容淡化，
     * 只留当前这段是正常亮度。段落范围与「即时渲染」用的是同一套计算。
     */
    focusMode?: boolean;
    /**
     * 「即时渲染」：非当前段落整块替换成渲染后的样子（inkstone 同款）。
     * 渲染函数由宿主注入（异步，因为 markdown-it 是动态 import）。
     * 传 null / undefined = 关掉，此时就是纯源码编辑。
     */
    liveRender?: LiveRenderer | null;
    /**
     * 打字机模式（inkstone 同名功能）：光标行始终垂直居中。
     * 走 Compartment 热插拔，不重建编辑器。
     */
    typewriterMode?: boolean;
    /**
     * 快捷键要执行的动作表（id → 执行）。
     *
     * ⚠️ 为什么用 prop 传而不是在编辑器里直接调工具函数：格式动作要作用于
     * **编辑器里真实的选区**，而工具函数走的是 `NoteEditorHandle`（宿主 ref）。
     * 把映射交给宿主注入，编辑器只负责「按到键就调对应 id」，
     * 这样快捷键和工具栏按钮走的是**同一套实现**，不会出现两边行为不一致。
     */
    shortcutActions?: Partial<Record<string, () => void>>;
    /**
     * 粘贴 / 拖拽图片进正文（N3）：有图时先插「上传中…」占位符，上传完替换成 `![](url)`。
     * 不传 = 不走这套（后端没配存储时，粘贴图片就是原生行为）。
     * 返回的是「最终可内嵌的 url」（小图可能已是 data URI，由宿主决定）。
     */
    uploadImage?: (file: File) => Promise<{ url: string; filename: string }>;
    onDetachedUpload?: (placeholder: string, replacement: string) => Promise<void>;
    /**
     * 输入补全（`[[#`/```三类的候选从哪来）。
     *
     * 走 getter 而不是快照：笔记列表与标签会随时增删改，传快照的话
     * 「刚建的笔记补全里没有」，得等下次重建编辑器才出现。
     * 不传 = 不装补全扩展（公开分享页那种只读场景本来也不需要）。
     */
    completionSources?: () => CompletionSources;
    /**
     * 源码态点附件链接时回调（命中 `[名称](/api/notes/attachments/<id>)` 的 URL 部分）。
     * 即时渲染态不需要它——那边链接是真正的 <a>，由 AttachmentLink 的 onClick 接手。
     */
    onOpenAttachmentLink?: (id: string) => void;
}

/**
 * 正文回传给上层的合并窗口（毫秒）。见组件里 `emit` 那段注释 ——
 * 这是「手感」与「不丢字」的折中：短于一次按键间隔没意义，长于人的停顿
 * 就会让「打完字立刻切走」这一段悬着，所以配了失焦 / 切后台 / 卸载 / ⌘S 四个 flush。
 */
const CHANGE_COALESCE_MS = 150;

/**
 * 走「合并窗口」的用户事件：只有键入与退格。
 * 粘贴（input.paste）刻意不在其中 —— 它是一次性大块变更，延迟只会让人以为没生效。
 */
const TYPING_USER_EVENTS = ["input.type", "delete.backward", "delete.forward"] as const;

/**
 * 漏掉 compositionend 的兜底间隔（毫秒）。
 *
 * Android / Safari 会漏 compositionend（CM 自己在 dist/index.js:5378 也有 20ms 兜底）。
 * 若只靠事件，组合期被挂起的外部 value 改动（版本恢复 / 协同写入）会永远灌不进编辑器。
 * 1.2s × 最多 4 轮，比一次正常中文输入长得多，正常组合不会撞上。
 */
const COMPOSITION_WATCHDOG_MS = 1200;

/**
 * 把 CodeMirror 文档对齐到 `next`，但**只改真正不同的那一截**（前后缀 diff）。
 *
 * 算法与 `utils/noteEditorHandle.ts:41-49` 的工具栏写入完全一致 —— 那边的写法是
 * 正确的，而 `[value]` effect 原来用 `from:0 .. doc.length` 整篇替换整棵
 * contenteditable DOM：组合期间足以把 IME 绑定的文本节点换掉、把拼音固化成正文。
 * 这一层比「组合期 guard」更根本：即使不在组合中，整篇重绘也没有任何必要。
 *
 * 保持 `addToHistory.of(false)`：外部灌内容不是用户的一次编辑，不该进撤销栈。
 */
function applyDocDiff(view: EditorView, next: string): void {
    const old = view.state.doc.toString();
    if (old === next) return;
    let from = 0;
    while (from < old.length && from < next.length && old[from] === next[from]) from++;
    let end = old.length, nextEnd = next.length;
    while (end > from && nextEnd > from && old[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
    view.dispatch({
        changes: { from, to: end, insert: next.slice(from, nextEnd) },
        annotations: Transaction.addToHistory.of(false),
    });
}

export default function NoteEditor({
    value,
    onChange,
    editorRef,
    lineNumbers: showLineNumbers = true,
    spellcheck = false,
    font = "mono",
    fontSize = 14,
    indentWidth = 2,
    onScrollRatio,
    liveRender = null,
    focusMode = false,
    typewriterMode = false,
    shortcutActions,
    uploadImage,
    onDetachedUpload,
    completionSources,
    onOpenAttachmentLink,
}: NoteEditorProps) {
    const host = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const changeRef = useRef(onChange);
    /**
     * 最新受控 value 的镜像。`[value]` effect 的闭包只拿到「那一次渲染」的 value，
     * compositionend / 看门狗的定时器回调里必须读 ref，否则会拿旧值去覆盖正文。
     */
    const valueRef = useRef(value);
    valueRef.current = value;
    /**
     * 「组合期间有外部 value 改动等着检查」的 flag —— **只作标记，绝不存 value 快照**。
     * 快照极可能是 150ms 合并窗口上抛的含拼音中间态，回放它等于人为制造一次回写。
     */
    const pendingSyncRef = useRef(false);
    /** 最近一次由本编辑器上抛的正文（回声标记，不是 dispatch 的内容） */
    const lastEmittedRef = useRef<string | null>(null);
    /** syncFromProp 的 stable 入口：domEventHandlers / 定时器都从这里调 */
    const syncRef = useRef<(force?: boolean) => void>(() => {});
    /**
     * 正文回传的**合并窗口**（2026-10-25）。
     *
     * 原来 `updateListener` 里每次 docChanged 都 `doc.toString()` —— 长笔记上一次
     * 就是几万字符的全量拷贝，紧接着往上抛一次 `setDraft`，面板树跟着整棵重渲染。
     * 打字时每敲一个字都来一遍，这就是「发涩」的直接来源。
     * 现在合并成「150ms 内只留最后一次全文，静下来再统一上抛一次」。
     *
     * ⚠️ 合并**必须**配 flush，否则就是丢用户输入。四个时机一律立刻落地：
     *   1. 编辑器失焦（打完字点列表 / 切面板）；
     *   2. 页面切到后台（visibilitychange → hidden）；
     *   3. 卸载 —— 切笔记时组件 key 变了就是卸载，最后那 150ms 靠它补上；
     *   4. ⌘/Ctrl+S 手动保存：监听挂在 window 的**捕获**阶段，保证跑在自动保存
     *      那个冒泡监听**之前**，否则存下去的是合并窗口里还没抛上去的旧草稿。
     *
     * ⚠️ 依赖数组是空的，且这是诚实的：push / flush 只读 ref（`changeRef`、
     * `pendingRef`、`timerRef`），不读任何会变的 props/state —— 没有陈旧闭包。
     */
    const emit = useMemo(() => {
        const pendingRef: { text: string | null } = { text: null };
        const timerRef: { id: ReturnType<typeof setTimeout> | null } = { id: null };
        /** 所有上抛都过这里：记下回声，让 syncFromProp 认得出「这是我自己刚发的旧值」 */
        const notify = (text: string) => {
            lastEmittedRef.current = text;
            // ⚠️ 乐观镜像：父级 onChange → setDraft → 重渲染是异步的，而
            //    compositionend 的补同步定时器就夹在这中间；若等渲染才更新
            //    valueRef，比较时会拿到上一版旧 prop，把刚上屏的中文回灌成拼音。
            //    这里同步跟上「父级马上会变成的 value」，doc 才是权威这一条不变。
            valueRef.current = text;
            changeRef.current(text);
        };
        const flush = () => {
            if (timerRef.id !== null) {
                clearTimeout(timerRef.id);
                timerRef.id = null;
            }
            const text = pendingRef.text;
            if (text === null) return;
            pendingRef.text = null;
            notify(text);
        };
        return {
            push(text: string) {
                pendingRef.text = text;
                if (timerRef.id !== null) return;
                timerRef.id = setTimeout(() => {
                    timerRef.id = null;
                    const t = pendingRef.text;
                    pendingRef.text = null;
                    if (t !== null) notify(t);
                }, CHANGE_COALESCE_MS);
            },
            /**
             * 立刻上抛（不进合并窗口）。
             *
             * 粘贴、上传完成替换占位符、程序化 dispatch 都属于**一次性大块变更**：
             * 它们之后通常没有下一笔，等 150ms 只会让用户觉得"粘完了没反应"，
             * 也让"粘贴后正文应立刻是 X"这类断言失去意义。只有连续键入才需要合并。
             */
            pushImmediate(text: string) {
                if (timerRef.id !== null) {
                    clearTimeout(timerRef.id);
                    timerRef.id = null;
                }
                pendingRef.text = null;
                notify(text);
            },
            flush,
        };
    }, []);

    /**
     * 把「最新 prop」与「CodeMirror 文档」对齐一次。组合期间 / 组合结束 / 看门狗
     * 走的是**同一个**函数，只比较、不回放任何存下来的字符串。
     *
     * @param force 看门狗等满若干轮仍收不到 compositionend 时才置 true，
     *              越过 CM 的组合态判断做一次兜底同步（避免外部改动永久挂起）。
     */
    const syncFromProp = useCallback((force = false) => {
        const view = viewRef.current;
        if (!view) return;
        // 两个 CM getter 都要判：`composing` 只在组合里产生过第一次 change 后为真，
        // `compositionStarted` 覆盖「刚 compositionstart、还没 change」的那段窗口。
        if (!force && (view.composing || view.compositionStarted)) {
            pendingSyncRef.current = true; // 只记 flag，不存 value 快照
            return;
        }
        pendingSyncRef.current = false;
        const target = valueRef.current;   // 最新 prop，不用 effect 闭包里的旧 value
        const current = view.state.doc.toString();
        if (current === target) return;
        // 150ms 合并窗口上抛的拼音是**自己的旧回声**，不是权威：doc 已经往前走了，
        // 等下一次 onChange 收敛即可，绝不回灌（这是「不拿过期 value 覆盖中文」的落点）。
        if (target === lastEmittedRef.current) return;
        applyDocDiff(view, target);
    }, []);
    syncRef.current = syncFromProp;

    /**
     * IME 组合生命周期的补同步通道。
     *   · compositionstart —— 起看门狗（漏 compositionend 的兜底）；
     *   · compositionend   —— 清看门狗，等合并窗口收敛后调 syncFromProp 比较一次。
     *     不能立刻比：CM 的 observer.flush() 是微任务、Chrome 还会在 compositionend
     *     后补发最后一次 input，而且 150ms 合并窗口可能还没把最新 doc 顶进 valueRef。
     * 两者都不 dispatch、不存字符串，只负责「什么时候去比较一次」。
     */
    const compositionSync = useMemo(() => {
        let watchdog: ReturnType<typeof setTimeout> | null = null;
        let deferred: ReturnType<typeof setTimeout> | null = null;
        let attempt = 0;
        const clearWatchdog = () => {
            if (watchdog !== null) { clearTimeout(watchdog); watchdog = null; }
        };
        const clearDeferred = () => {
            if (deferred !== null) { clearTimeout(deferred); deferred = null; }
        };
        const armWatchdog = () => {
            clearWatchdog();
            watchdog = setTimeout(() => {
                watchdog = null;
                const view = viewRef.current;
                if (!view) return;
                const stuck = view.composing || view.compositionStarted;
                if (stuck && attempt < 3) {
                    attempt += 1;
                    armWatchdog();
                    return;
                }
                // 组合已结束，或等满 4 轮仍收不到 compositionend（疑似漏事件）：
                // 有挂起检查需求就按最新 prop 做一次兜底同步，别让外部改动永久失效。
                if (stuck && !pendingSyncRef.current) return;
                syncRef.current(stuck);
            }, COMPOSITION_WATCHDOG_MS);
        };
        return {
            extension: EditorView.domEventHandlers({
                compositionstart() {
                    attempt = 0;
                    clearDeferred();
                    armWatchdog();
                },
                compositionend() {
                    clearWatchdog();
                    clearDeferred();
                    // ⚠️ 不是 setTimeout(0)：组合刚结束时 `valueRef.current` 很可能还是
                    //    150ms 合并窗口**之前**的旧草稿（短组合连一次上抛都没发生过），
                    //    此刻比较会把用户刚上屏的中文回灌成拼音。等合并窗口收敛完，
                    //    onChange 已把最新 doc 顶进 valueRef，比较才会是「零 dispatch」；
                    //    真有外部改动时，这个延迟也只让补同步晚 170ms，不会丢。
                    deferred = setTimeout(() => {
                        deferred = null;
                        syncRef.current();
                    }, CHANGE_COALESCE_MS + 20);
                },
            }),
            dispose() {
                clearWatchdog();
                clearDeferred();
            },
        };
    }, []);

    // 补全数据源走 ref：笔记列表每次增删改都会换一个新函数，
    // 进 extensions 依赖的话，随便编辑一条笔记都要重建编辑器（撤销历史全丢）。
    const completionRef = useRef(completionSources);
    completionRef.current = completionSources;
    // 源码态点附件链接的回调走 ref：换回调不该重建编辑器（撤销历史全丢）。
    const openAttRef = useRef<((id: string) => void) | undefined>(onOpenAttachmentLink);
    openAttRef.current = onOpenAttachmentLink;
    // 上传能力放进 ref：换回调（比如存储从「没配」变「配了」）不该重建编辑器。
    const uploadRef = useRef(uploadImage);
    uploadRef.current = uploadImage;
    const detachedUploadRef = useRef(onDetachedUpload);
    detachedUploadRef.current = onDetachedUpload;
    // 滚动回调放进 ref：换回调不该重建编辑器（会丢撤销历史）
    const scrollRef = useRef(onScrollRatio);
    useLayoutEffect(() => { scrollRef.current = onScrollRatio; }, [onScrollRatio]);
    // 专注模式是**装饰**：它是纯视觉的开关，所以走 ref + 一个重绘 effect，
    // 绝不能进 extensions 依赖（那会让整台编辑器重建、撤销历史清空）。
    const focusRef = useRef(focusMode);
    focusRef.current = focusMode;
    /** 专注模式的重算函数挂到 ref：编辑器**建好后**内容才灌进来（挂载时 doc 是空的），
        之后任何一次 doc 变化都得重算一遍，否则淡化永远算在空文档上（实测 marks=0）。 */
    const focusRebuildRef = useRef<(() => void) | null>(null);
    const [focusTick, setFocusTick] = useState(0);
    useEffect(() => { setFocusTick(t => t + 1); }, [focusMode]);
    useLayoutEffect(() => { changeRef.current = onChange; }, [onChange]);
    // 快捷键动作表同样走 ref：换回调只是换映射，不该重建编辑器。
    const shortcutRef = useRef(shortcutActions);
    shortcutRef.current = shortcutActions;
    useLayoutEffect(() => {
        const view = new EditorView({
            parent: host.current!,
            state: EditorState.create({
                doc: value,
                extensions: [
                    markdown(), history(), bracketMatching(), focusField,
                    // IME 组合结束 / 漏事件兜底 → 调 syncFromProp 做一次「最新 prop vs doc」比较
                    compositionSync.extension,
                    // 编辑器内查找/替换（N2，inkstone 的 mod+f → openSearchPanel）：
                    // `search()` 自带 searchState 字段 + 面板逻辑；`searchKeymap` 提供
                    // Mod-f 开面板 / Mod-g、F3 跳下一个 / Mod-h 替换面板 / Mod-d 选下一个相同词。
                    // 面板 UI 样式在 searchPanelTheme 里（毛玻璃、跟随宿主文字色）。
                    search(), highlightSelectionMatches(),
                    liveCompartment.of([]),
                    typewriterCompartment.of([]),
                    // 缩进宽度（设置面板）：Tab / 自动缩进都认它
                    indentUnit.of(" ".repeat(indentWidth)),
                    // 行号是扩展不是样式：关掉它只能在建编辑器时决定 ——
                    // 所以设置里切这一项由调用方用 key 重建本组件（会丢撤销历史，可接受）
                    // ⚠️ 2026-10-26：包进 gutterCompartment —— 它还要随「即时渲染」开关
                    // 热插拔（即时渲染态不编号，原因见下面那个 effect），
                    // 而即时渲染是随手会切的，不能因为这个就重建编辑器。
                    gutterCompartment.of(showLineNumbers ? [lineNumbers()] : []),
                    highlightActiveLine(),
                    // 语法高亮：**自定义 marks 必须排在 defaultHighlightStyle 之前** ——
                    // 同一 tag「先注册者优先」，排在后面等于没生效（不报错、无提示）。
                    // 完整原因见文件上方 markHighlight 的注释，顺序由 tests/notesMarkColor.test.ts 守着。
                    syntaxHighlighting(markHighlight),
                    syntaxHighlighting(defaultHighlightStyle), EditorView.lineWrapping, theme, searchPanelTheme, completionTheme,
                    // 输入补全（utils/noteCompletion.ts）：`[[` 双链 / `#` 标签 / 围栏语言。
                    // 三个 source 内部都用 fuzzyMatch 自己排好序了，所以设 `filter: false`
                    // —— 再让 CM 过滤一遍会把「没命中子串但模糊命中的候选」吞掉。
                    // `override` 表示**不用** CM 默认的文档单词补全（写 Markdown 不需要）。
                    autocompletion({
                        override: [
                            wikiLinkSource(() => completionRef.current?.() ?? EMPTY_SOURCES),
                            tagSource(() => completionRef.current?.() ?? EMPTY_SOURCES),
                            codeFenceSource,
                        ],
                        activateOnTyping: true,
                        closeOnBlur: true,
                        maxRenderedOptions: 24,
                        icons: false,
                    }),
                    // 粘贴 / 拖拽图片进正文 + 富文本 HTML→MD（N3 + N5）。
                    // 永远挂上：没传 uploadImage 时处理器直接放行（原生行为），
                    // 传了才走「占位符 → 上传 → 回写」；upload 能力走 uploadRef 读最新值。
                    EditorView.domEventHandlers({
                        mousedown(event, view) {
                            // 源码态里附件链接是纯文本 `[名称](/api/notes/attachments/<id>)`，
                            // 没有可点的 <a>，这里在 mousedown 时识别命中并直接开预览弹窗。
                            // 即时渲染态的已渲染链接由 AttachmentLink 的 onClick 接手——
                            // 那是真正的 <a data-attachment-link>，命中就放手交给 React，
                            // 否则会重复打开。只拦 URL 那段，方括号里的文字照常放光标可编辑。
                            if (event.button !== 0) return false;
                            if (event.target instanceof Element && event.target.closest("a[data-attachment-link]")) return false;
                            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
                            if (pos == null) return false;
                            const line = view.state.doc.lineAt(pos);
                            const text = line.text;
                            const re = /\[[^\]]*\]\((\/api\/notes\/attachments\/[0-9a-z-]+)\)/gi;
                            let m: RegExpExecArray | null;
                            while ((m = re.exec(text))) {
                                const urlStart = m.index + m[0].indexOf("(") + 1;
                                const urlEnd = m.index + m[0].length - 1;
                                const col = pos - line.from;
                                if (col >= urlStart && col <= urlEnd) {
                                    const matched = m[1];
                                    if (!matched) continue; // 正则第 1 组必然存在，这里是类型收窄
                                    const id = matched.slice("/api/notes/attachments/".length);
                                    event.preventDefault();
                                    openAttRef.current?.(id);
                                    return true;
                                }
                            }
                            return false;
                        },
                        dragover(event) {
                            if (uploadRef.current && event.dataTransfer?.types.includes("Files")) event.preventDefault();
                            return false;
                        },
                        paste(event, view) {
                            const cdt = event.clipboardData;
                            if (!cdt) return false;
                            // N3：图片分支需要 upload 能力；没传 uploadImage 时放行原生行为
                            const upload = uploadRef.current;
                            const imageFiles = Array.from(cdt.files);
                            if (!imageFiles.length && !cdt.getData("text/html") && !cdt.getData("text/plain")) {
                                for (const item of Array.from(cdt.items ?? [])) {
                                    const file = item.kind === "file" ? item.getAsFile() : null;
                                    if (file) imageFiles.push(file);
                                }
                            }
                            if (upload && imageFiles.length > 0) {
                                event.preventDefault();
                                for (const f of imageFiles) void uploadAndInsertImage(view, f, upload, detachedUploadRef.current);
                                return true;
                            }
                            // N5：没图片、有 HTML、且没纯文本时，把 HTML 转 Markdown 粘进来。
                            // ⚠️ 这一支**不依赖** upload 能力 —— 后端没配存储也能粘 HTML。
                            const html = cdt.getData("text/html");
                            const plain = cdt.getData("text/plain");
                            if (/^https?:\/\/\S+$/i.test(plain.trim()) && !view.state.selection.main.empty) {
                                const range = view.state.selection.main;
                                event.preventDefault();
                                insertText(view, markdownLink(view.state.sliceDoc(range.from, range.to), plain.trim()));
                                return true;
                            }
                            if (html && !looksLikeMarkdown(plain)) {
                                const md = htmlToMarkdown(html);
                                if (md && md !== plain) {
                                    event.preventDefault();
                                    insertText(view, md);
                                    return true;
                                }
                            }
                            return false;
                        },
                        drop(event, view) {
                            const upload = uploadRef.current;
                            if (!upload) return false;
                            const dt = event.dataTransfer;
                            if (!dt) return false;
                            const imageFiles = Array.from(dt.files);
                            if (imageFiles.length > 0) {
                                event.preventDefault();
                                const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
                                if (pos != null) view.dispatch({ selection: { anchor: pos } });
                                for (const f of imageFiles) void uploadAndInsertImage(view, f, upload, detachedUploadRef.current);
                                return true;
                            }
                            return false;
                        },
                    }),
                    placeholder("支持 Markdown：标题、列表、公式和脚注"),
                    // ⚠️ 快捷键 keymap 必须排在 defaultKeymap/historyKeymap **前面**：
                    // CM 的 keymap 是「数组靠前优先级高」，放后面的话 Mod-B 会被
                    // 浏览器/CM 默认行为抢走，我们声明的组合键就成了摆设。
                    // 组合键字符串由 EDITOR_SHORTCUTS 单表生成（inkstone 同款设计），
                    // 所以「菜单上显示的」和「实际按的」永远一致。
                    keymap.of(
                        // ⚠️ 必须先把没绑定键的那些条目滤掉：`combo` 是可选的
                        // （「高亮」这类只声明、没找到不打架的键），只判 run 的存在性的话
                        // toCodeMirrorKey 会拿到 undefined，整张 keymap 就废了。
                        EDITOR_SHORTCUTS.filter(s => s.combo).map(s => ({
                            key: toCodeMirrorKey(s.combo!),
                            preventDefault: true,
                            run: (view: EditorView) => {
                                const fn = shortcutRef.current?.[s.id];
                                if (!fn) return false;
                                fn();
                                view.focus();
                                return true;
                            },
                        }))
                    ),
                    // 查找/替换 keymap：必须排在 defaultKeymap 之前，否则有些键会被
                    // CM 默认行为抢走（Mod-g / F3 在 defaultKeymap 里没有，但放这里更稳）。
                    // 我们的自定义 keymap 在前、不绑 Mod-f/d，所以这些键自然落到这里。
                    keymap.of([
                        { key: toCodeMirrorKey(comboFor("move-line-up")!), run: moveLineUp }, { key: toCodeMirrorKey(comboFor("move-line-down")!), run: moveLineDown },
                        { key: toCodeMirrorKey(comboFor("delete-line")!), run: deleteLine }, { key: toCodeMirrorKey(comboFor("indent")!), run: indentMore },
                        { key: toCodeMirrorKey(comboFor("outdent")!), run: indentLess }, { key: toCodeMirrorKey(comboFor("undo")!), run: undo },
                        { key: toCodeMirrorKey(comboFor("redo")!), run: redo },
                        { key: toCodeMirrorKey(comboFor("task-done")!), run: view => {
                            const line = view.state.doc.lineAt(view.state.selection.main.head);
                            const match = /^\s*[-*+]\s+\[([ xX])\]/.exec(line.text);
                            if (!match) return false;
                            const at = line.from + match[0].lastIndexOf("[") + 1;
                            view.dispatch({ changes: { from: at, to: at + 1, insert: match[1] === " " ? "x" : " " } });
                            return true;
                        } },
                    ]),
                    // ⚠️ completionKeymap 要排在 defaultKeymap **前面**：它接管
                    // ↑↓（换候选）/ Enter（接受）/ Esc（关面板）/ Ctrl-Space（手动唤起），
                    // 面板没打开时这些 `run` 都返回 false，键照旧落到后面的默认行为上。
                    keymap.of(completionKeymap),
                    keymap.of(searchKeymap),
                    keymap.of([...defaultKeymap, ...historyKeymap]),
                    EditorView.contentAttributes.of({
                        "aria-label": "笔记内容",
                        "aria-multiline": "true",
                        role: "textbox",
                        // 浏览器原生拼写检查默认跟随 lang；这里显式受设置控制
                        spellcheck: spellcheck ? "true" : "false",
                    }),
                    EditorView.updateListener.of(update => {
                        if (update.docChanged) {
                            // ⚠️ 只有**连续键入**才走 150ms 合并窗口（见 emit.push）：
                            // 一个字一个字敲是唯一「高频且可以延迟一点点」的来源。
                            // 粘贴（input.paste）、上传替换、程序化 dispatch 都走 pushImmediate，
                            // 否则粘完要等 150ms 才更新字数 / 大纲 / 引用计数。
                            const typing = update.transactions.some(tr =>
                                TYPING_USER_EVENTS.some(ev => tr.isUserEvent(ev))
                            );
                            const text = update.state.doc.toString();
                            if (typing) emit.push(text);
                            else emit.pushImmediate(text);
                            // 正文变了 → 专注模式的「当前段落」可能换了一段，重算淡化
                            if (focusRef.current) focusRebuildRef.current?.();
                        }
                    }),
                ],
            }),
        });
        viewRef.current = view;
        // 滚动同步：报「滚了多少比例」给预览窗（设置面板可关）。
        // 监听挂在 scrollDOM 上而不是外层 div —— scroll 事件不冒泡，挂外面收不到。
        const onScroll = () => {
            const el = view.scrollDOM;
            const max = el.scrollHeight - el.clientHeight;
            scrollRef.current?.(max > 0 ? el.scrollTop / max : 0);
        };
        // 失焦立刻落地合并窗口里的内容（打完字点列表 / 切面板不该等 150ms）。
        // ⚠️ 挂 contentDOM 而不是外层 div：blur 不冒泡。
        const onBlur = () => emit.flush();
        view.contentDOM.addEventListener("blur", onBlur);
        view.scrollDOM.addEventListener("scroll", onScroll);
        return () => {
            // ⚠️ 卸载前把合并窗口里的内容吐出去 —— 切笔记时最后那 150ms 靠这一下，
            // 否则用户刚敲的字会凭空消失（组件 key 变了就是卸载，没有第二次机会）。
            emit.flush();
            compositionSync.dispose();
            view.contentDOM.removeEventListener("blur", onBlur);
            view.scrollDOM.removeEventListener("scroll", onScroll);
            view.destroy();
            viewRef.current = null;
        };
        // 组件由笔记 id + 行号/拼写/缩进开关做 key；输入期间不重建编辑器或丢撤销历史。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showLineNumbers, spellcheck, indentWidth]);

    /**
     * 合并窗口的两个「全局」flush 时机（失焦和卸载已在上面的 effect 里处理）。
     *
     * ⚠️ ⌘/Ctrl+S 这一条挂在 window 的**捕获**阶段：自动保存那个手动保存监听
     * （useNoteAutoSave）是冒泡阶段注册的，捕获先跑 —— 否则它读到的 draft 还是
     * 合并窗口里没抛上去的旧值，用户按了 ⌘S 却存的是上一版。
     */
    useEffect(() => {
        const onVisibility = () => {
            if (document.visibilityState === "hidden") emit.flush();
        };
        const onKeyCapture = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") emit.flush();
        };
        window.addEventListener("keydown", onKeyCapture, true);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("keydown", onKeyCapture, true);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [emit]);

    /**
     * 专注模式：把当前段落之外的行淡化。
     * 实现成 ViewPlugin（每次 doc/selection 变化重算装饰），另有一个 effect 在开关
     * 变化时强制重绘 —— 因为开关本身不是 CM 的 state，不触发 transaction。
     */
    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        if (!focusMode) {
            view.dom.classList.remove("cm-focus-on");
            view.dispatch({ effects: setFocusEffect.of(null) });
            return;
        }
        /**
         * ⚠️ 2026-10-23 用户报「专注模式没效果」—— 只在**即时渲染开着**时复现：
         * 当前段落以外的段落被整块换成 widget（`.note-live-block`），那些行连
         * `.cm-line` 元素都没有了，`Decoration.line` 挂的 `.cm-focus-dimmed`
         * 自然无处可挂。所以这里额外在编辑器根上开一个 `cm-focus-on`，
         * 由 CSS 把 widget 本体一起淡化（同样 0.38，与源码行同一档）。
         * 用 class 而不是给 widget 加装饰：widget 由另一个 StateField 产出，
         * 两者耦合反而更容易漂。 */
        view.dom.classList.add("cm-focus-on");
        const rebuild = () => {
            const range = paragraphRange(view.state, view.state.selection.main.head);
            // ⚠️ 必须用 Decoration.set(...) 造出真正的 **DecorationSet**。
            // 之前用 RangeSetBuilder，它 finish() 出来的是普通 RangeSet ——
            // 类型上勉强能塞进 StateEffect，但 CM6 的 decorations facet 拿到它
            // 不会给任何行加 class，表现为「开关打开了、什么都没变」（实测踩过）。
            const marks: ReturnType<Decoration["range"]>[] = [];
            const total = view.state.doc.lines;
            for (let n = 1; n <= total; n++) {
                const line = view.state.doc.line(n);
                if (n === 1) continue;                        // 第一行始终保持原样（否则标题行一进来就灰的）
                if (line.to >= range.from && line.from <= range.to) continue; // 当前段落
                marks.push(DIMMED_LINE_DECORATION.range(line.from));
            }
            view.dispatch({ effects: setFocusEffect.of(Decoration.set(marks, true)) });
        };
        focusRebuildRef.current = rebuild;
        rebuild();
        const onChange = () => focusRef.current && rebuild();
        view.dom.addEventListener("keyup", onChange);
        view.dom.addEventListener("mouseup", onChange);
        return () => {
            focusRebuildRef.current = null;
            view.dom.classList.remove("cm-focus-on");
            view.dom.removeEventListener("keyup", onChange);
            view.dom.removeEventListener("mouseup", onChange);
        };
    }, [focusMode, focusTick]);

    // 渲染函数用 ref 传给扩展：换函数不重配扩展（重配会重建所有装饰块，代价大）
    const liveRenderRef = useRef(liveRender);
    liveRenderRef.current = liveRender;
    const liveRenderStable = useRef<LiveRenderer | null>(null);
    if (!liveRenderStable.current) {
        // 只建一次：内部按当前 ref 取真正的渲染函数
        const fallback: LiveRenderer = (source, key) => {
            const fn = liveRenderRef.current;
            if (!fn) return Promise.resolve(null);
            return fn(source, key);
        };
        liveRenderStable.current = fallback;
    }
    const wantLive = liveRender ? 1 : 0;
    const [liveApplied, setLiveApplied] = useState(0);
    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        if (liveApplied !== wantLive) {
            view.dispatch({
                effects: liveCompartment.reconfigure(
                    wantLive ? livePreview(liveRenderStable.current!) : []
                ),
            });
            setLiveApplied(wantLive);
        }
    }, [wantLive, liveApplied]);

    /**
     * 行号槽 × 即时渲染：两者互斥（2026-10-26）。
     *
     * 为什么不是「修好编号」而是「收起编号」：即时渲染会把光标所在段落以外的段落
     * **整块**换成 widget（NoteEditorLivePreview 里 `Decoration.replace({ block: true })`），
     * 那些行连 `.cm-line` 都没有了，`lineNumbers()` 只可能给剩下的几行编号 ——
     * 实测一篇 5 行的笔记在即时渲染下只剩「2」「5」两个数字挂在半屏空白里，
     * 看着像行号坏了。只标一部分行比完全不标更让人困惑，所以即时渲染态整列不挂，
     * 回到源码态（或在光标所在段落里）再逐行编号。
     * 走 Compartment 热插拔：即时渲染是随手切的开关，不能为了它重建编辑器（会丢撤销历史）。
     */
    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
            effects: gutterCompartment.reconfigure(
                showLineNumbers && wantLive === 0 ? [lineNumbers()] : []
            ),
        });
    }, [showLineNumbers, wantLive]);

    // 打字机模式：同样走 Compartment 热插拔（重建会丢撤销历史）。
    const wantTypewriter = typewriterMode ? 1 : 0;
    const [typewriterApplied, setTypewriterApplied] = useState(0);
    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        if (typewriterApplied !== wantTypewriter) {
            view.dispatch({
                effects: typewriterCompartment.reconfigure(wantTypewriter ? typewriter() : []),
            });
            setTypewriterApplied(wantTypewriter);
        }
    }, [wantTypewriter, typewriterApplied]);

    useImperativeHandle(editorRef, () => editorHandle(viewRef.current!), []);
    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        // ⚠️ IME：组合期间绝不回写。`value` 是 150ms 合并窗口上抛的旧草稿，
        //    此刻灌回去会重绘整个 contenteditable、取消浏览器 composition，
        //    拼音中间态被当普通字符固化（用户报的 sssss / x'x'x'x'x'x）。
        //    `composing` 与 `compositionStarted` 两个 getter 都要判，见 syncFromProp 注释。
        //    只记 flag、不存 value 快照 —— 快照极可能就是含拼音的中间态。
        if (view.composing || view.compositionStarted) {
            pendingSyncRef.current = true;
            return;
        }
        syncFromProp();
    }, [value, syncFromProp]);
    return (
        <div
            ref={host}
            data-note-editor
            style={{
                height: "100%",
                minHeight: 0,
                overflow: "hidden",
                "--note-editor-font":
                    font === "sans"
                        ? "inherit, system-ui, sans-serif"
                        : "ui-monospace, monospace",
                "--note-editor-font-size": `${fontSize}px`,
            } as React.CSSProperties}
        />
    );
}
