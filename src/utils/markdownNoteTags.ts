import MarkdownIt from "markdown-it";
import type { MarkdownIt as MarkdownItInstance } from "markdown-it";

/** 中文、英文、数字、下划线和连字符；代码、链接、转义不识别。 */
export function registerNoteTags(md: MarkdownItInstance): void {
    md.inline.ruler.before("escape", "note_tag", (state, silent) => {
        const start = state.pos;
        if (state.src[start] !== "#" || state.linkLevel > 0) return false;
        if (start > 0 && /[\p{L}\p{N}_#\\/]/u.test(state.src[start - 1] ?? "")) return false;
        const match = /^#([\p{L}\p{N}_][\p{L}\p{N}_-]{0,79})(?![\p{L}\p{N}_-])/u.exec(state.src.slice(start));
        if (!match) return false;
        const tagName = match[1];
        if (!tagName) return false; // 第 1 组必须非空（正则已保证），这里只是类型收窄
        if (!silent) {
            const token = state.push("note_tag", "", 0);
            token.content = tagName;
        }
        state.pos += match[0].length;
        return true;
    });
}

let parser: MarkdownItInstance | undefined;
export function extractNoteTags(source: string): string[] {
    if (!parser) { parser = new MarkdownIt({ html: false, linkify: true }); registerNoteTags(parser); }
    const tags = new Set<string>();
    for (const block of parser.parse(source, {})) {
        for (const token of block.children || []) {
            if (token.type === "note_tag") tags.add(token.content);
        }
    }
    return [...tags];
}
