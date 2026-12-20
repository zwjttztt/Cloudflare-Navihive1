// src/utils/markdownCallout.ts
// 内容块 / callout：`> [!NOTE] 正文` 渲染成带图标与配色的提示框。
//
// inkstone 工具栏有「内容块」这一项，本项目原来只有普通引用块。
// 刻意**不用 markdown-it 插件**：插件走 `renderer.rules.*` 输出 HTML 字符串，
// 在 `require-trusted-types-for 'script'`（enforce）下会白屏 —— 理由与
// markdownToReact.tsx 头注释一致。这里只出 token，渲染层映射成 React。
//
// 语法（与 GitHub / Obsidian 一致，便于迁移）：
//   > [!NOTE]      提示（蓝）
//   > [!TIP]       技巧（绿）
//   > [!IMPORTANT] 重要（紫）
//   > [!WARNING]   警告（橙）
//   > [!QUOTE]     引用（灰）
//   没写类型、或类型不认识时，就是普通引用块。
//
// ⚠️ 实现方式：**core 规则（后处理 token 流）**，不是 block 规则。
// 先试过 block 规则（在 blockquote 之前拦截并手工 tokenize 整块）——
// 那条路要跟着 markdown-it 的 silent 模式、行号推进和 token 插入时机周旋，
// 实测一个 callout_open 都产不出来（探针：四种输入的 token 流与普通引用完全一致）。
// core 规则在 block 解析**之后**跑，直接看现成的 blockquote_open/close，
// 只需要「查首行文本 → 摘掉标记 → 包一层」，可靠得多。
import type MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";

/**
 * 支持的类型（与工具栏下拉一一对应）
 *
 * `FOLD` 是折叠内容：语法同为 `> [!FOLD] 标题`，但渲染成 `<details>`
 * —— 可展开收起。放进这个枚举而不是另写一套块规则，是因为折叠块的**解析**
 * （首段首行摘标记、包一层）与内容块完全一致，只有渲染层的表现不同。
 *
 * ⚠️ `COPY` 已**彻底移除**（v31 复制能力下线后，语法本身也一并清掉）。
 * 历史笔记里残留的 `> [!COPY]` 标记行由数据迁移
 * `notes-copy-callout-marker`（见 `API/methods/migration.ts`）一次性删掉，
 * 正文一字不动；迁移之后不会再有任何 `[!COPY]` 源码需要解析。
 * 因此这里**不要**再加回 `"COPY"` —— 加回来等于把已下线功能死灰复燃。
 */
export const CALLOUT_TYPES = ["NOTE", "TIP", "IMPORTANT", "WARNING", "QUOTE", "FOLD"] as const;
export type CalloutType = (typeof CALLOUT_TYPES)[number];

/** 折叠块（`> [!FOLD]`）：标题之外的正文默认收起来 */
export function isFoldType(type: CalloutType): boolean {
    return type === "FOLD";
}


/**
 * 不区分大小写地解析 `[!note]`；不是这几种就返回 null（当普通引用处理）。
 *
 * ⚠️ 必须**完整匹配** `[!XXX]`：用「剥前缀再比后半段」的话，
 * `[!FAQ` 这种残缺写法会漏过去（`replace(/]$/, "")` 对它不生效），
 * 碰巧命中某个类型就出错了。
 */
export function parseCalloutType(marker: string): CalloutType | null {
    const match = /^\[!([A-Za-z]+)\]$/.exec(marker.trim());
    if (!match) return null;
    const normalized = (match[1] ?? "").toUpperCase();
    return (CALLOUT_TYPES as readonly string[]).includes(normalized)
        ? (normalized as CalloutType)
        : null;
}

/** 摘标记的结果：类型 + 折叠块那一行的标题 */
interface Marker {
    type: CalloutType;
    /** 只有 FOLD 会用到：`> [!FOLD] 标题` 里「标题」那几个字 */
    title: string;
    /**
     * 摘掉标记后首段是不是**彻底空了**。
     *
     * 只在「标记独占一行、下一行直接是列表/标题」时发生（`> [!QUOTE]` 换行后接
     * `> 1. xxx`）—— 那时 `[!QUOTE]` 自己是一个段落，摘完标记剩空串，
     * 渲染出来块顶部会多出一段 MD_GAP 的空白。调用方据此把这三个 token 一起丢掉。
     */
    emptyHead?: boolean;
}

/**
 * 把一个 inline token 的 children 拼回「人看到的文字」（软换行算一个 `\n`）。
 *
 * ⚠️ 不能只看 `children[0].content`：markdown-it 的 inline 解析会把段内换行
 * 拆成独立的 `softbreak` 子节点，所以 `> [!QUOTE]\n> 第一行` 的 children 是
 * `[text "[!QUOTE]", softbreak, text "第一行"]` —— 只看第一个 text 会以为
 * 摘完标记「整段空了」，进而把**带着正文的**段落删掉（踩过：正文凭空消失）。
 */
function inlineText(inline: Token): string {
    return (inline.children ?? [])
        .map(ch => (ch.type === "softbreak" || ch.type === "hardbreak" ? "\n" : (ch.content ?? "")))
        .join("");
}

/** 摘完标记后，把紧跟着的软换行/空白文本节点去掉（否则段首会多一个空行） */
function dropLeadingBreaks(inline: Token): void {
    const kids = inline.children ?? [];
    while (kids.length > 0) {
        const first = kids[0];
        if (!first) break;
        if (first.type === "softbreak" || first.type === "hardbreak") {
            kids.shift();
            continue;
        }
        if (first.type === "text" && first.content.trim() === "") {
            kids.shift();
            continue;
        }
        break;
    }
}

/** 首段首行开头是不是 `[!TYPE]`；是则摘掉标记并返回类型与标题 */
function takeMarker(tokens: Token[]): Marker | null {
    const firstInline = tokens.find(t => t.type === "inline");
    if (!firstInline) return null;
    const children = firstInline.children;
    if (!children || children.length === 0) return null;
    const head = children[0];
    if (!head || head.type !== "text") return null;
    const match = /^\s*\[!([A-Za-z]+)\]/.exec(head.content);
    if (!match) return null;
    const type = parseCalloutType(match[0]);
    // 不认识的类型：标记留在正文里（`[!FAQ]` 当普通文字），不吞掉
    if (!type) return null;
    const rest = head.content.slice(match[0].length);
    if (isFoldType(type)) {
        // 折叠块的首行是标题，摘下来单独渲染（否则标题会混在正文第一行里）。
        // ⚠️ 必须按**原始长度**切，不能拿 trim 过的标题去 slice：
        // `> [!FOLD] 细节` 摘完标记后 head.content 是 " 细节"（还带前导空格），
        // 用 title.length(=2) 去切会从「细」字中间切 —— 正文变成一个「节」字，
        // 页面上就是「标题写对了但下面少半个词」。
        const nl = rest.indexOf("\n");
        const title = (nl < 0 ? rest : rest.slice(0, nl)).trim();
        const consumed = (nl < 0 ? rest : rest.slice(0, nl)).length;
        head.content = rest.slice(consumed);
        dropLeadingBreaks(firstInline);
        return { type, title, emptyHead: inlineText(firstInline).trim() === "" };
    }
    head.content = rest;
    dropLeadingBreaks(firstInline);
    // 非折叠类型没有标题概念：标记后面那截就是正文。
    // 「标记独占一行且下一行直接是列表/标题」（`> [!QUOTE]` 换行接 `> 1. 甲`）时，
    // 整段真的空了 —— 标出来让调用方把这三个 token 一起丢掉。
    return { type, title: "", emptyHead: inlineText(firstInline).trim() === "" };
}


/** 在 token 流里把 callout 引用块标出来，并插上 callout_open / callout_close */
export function registerCallout(md: MarkdownIt): void {
    md.core.ruler.push("callout_wrap", (state) => {
        const tokens = state.tokens;
        for (let i = 0; i < tokens.length; i++) {
            const openTok = tokens[i];
            if (!openTok || openTok.type !== "blockquote_open") continue;
            // 先按深度找配对的 blockquote_close
            let depth = 0;
            let close = -1;
            for (let j = i; j < tokens.length; j++) {
                const inner = tokens[j];
                if (!inner) continue;
                if (inner.type === "blockquote_open") depth++;
                else if (inner.type === "blockquote_close") {
                    depth--;
                    if (depth === 0) {
                        close = j;
                        break;
                    }
                }
            }
            if (close < 0) continue;
            const marker = takeMarker(tokens.slice(i + 1, close));
            if (!marker) continue;
            // 标记独占一行时，摘完标记会剩一个空段落 → 连 token 一起摘掉。
            // 只在「open / inline / close」正好是这三兄弟时才动手，别的一概不碰。
            if (
                marker.emptyHead
                && tokens[i + 1]?.type === "paragraph_open"
                && tokens[i + 2]?.type === "inline"
                && tokens[i + 3]?.type === "paragraph_close"
            ) {
                tokens.splice(i + 1, 3);
                close -= 3;
            }
            const meta = { callout: marker.type, foldTitle: marker.title };

            openTok.meta = { ...((openTok.meta ?? {}) as Record<string, unknown>), ...meta };
            const open = new state.Token("callout_open", "div", 1);
            open.meta = meta;
            const closeTok = new state.Token("callout_close", "div", -1);
            closeTok.meta = meta;
            tokens.splice(i, 0, open);
            // +1 是刚插入的 callout_open，原来的 close 往后挪了一位
            tokens.splice(close + 2, 0, closeTok);
            // 跳过刚插入的两个 token，避免把 callout_close 当成新的 blockquote_open
            i = close + 2;
        }
        return true;
    });
}

/** 从 token 的 meta 里读出 callout 类型（渲染层用） */
export function calloutTypeOf(meta: unknown): CalloutType | null {
    return (meta as { callout?: CalloutType } | null)?.callout ?? null;
}

/** 折叠块的标题（`> [!FOLD] 标题` 里的「标题」） */
export function calloutTitleOf(meta: unknown): string {
    return (meta as { foldTitle?: string } | null)?.foldTitle ?? "";
}

