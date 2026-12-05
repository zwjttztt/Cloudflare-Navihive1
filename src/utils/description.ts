// src/utils/description.ts
//
// 卡片描述只放得下两行，长描述直接从半句话里切掉会显得像坏了。
// 这里不改数据、不改卡片高度，只把**展示用**的文字收成一句短摘要：
//   1. 优先取第一个完整句（。！？!?）；
//   2. 句子仍超长 → 退到最近的逗号/顿号/分号；
//   3. 没有标点 → 按字数截断，英文尽量不切在单词中间。
//
// 完整描述仍由卡片 title / Tooltip 提供，设置页和备份里也始终是原文。

const SENTENCE_END = /[。！？!?]/;
const CLAUSE_END = /[，,、；;]/;

/** 默认两行大约能放下的汉字数（14px / 156px 宽，约 11 字一行） */
export const DESCRIPTION_EXCERPT_MAX = 24;

function cutAtWord(text: string, maxChars: number): string {
    const slice = text.slice(0, maxChars);
    // 只在「确实切在英文/数字词中间」时回退到上一个空格，避免 "Cloudflar…"
    if (/[A-Za-z0-9]$/.test(slice)) {
        const space = slice.lastIndexOf(" ");
        if (space >= Math.floor(maxChars * 0.6)) return slice.slice(0, space).trim();
    }
    return slice.trim();
}

export function summarizeDescription(text: string, maxChars = DESCRIPTION_EXCERPT_MAX): string {
    const clean = (text || "").replace(/\s+/g, " ").trim();
    if (!clean) return "暂无描述";

    // 第一个完整句（保留句末标点）；没有句末标点时整段参与后续裁剪
    const firstSentence = clean.split(/(?<=[。！？!?])\s*/)[0] ?? clean;
    if (firstSentence.length <= maxChars) return firstSentence;

    const window = firstSentence.slice(0, maxChars + 1);
    const clause = window.match(/^.*[，,、；;]/)?.[0];
    const candidate =
        clause && clause.replace(CLAUSE_END, "").trim().length >= 8
            ? clause.replace(CLAUSE_END, "").trim()
            : cutAtWord(firstSentence, maxChars);

    const trimmed = candidate.trim();
    if (trimmed.length < clean.length && !SENTENCE_END.test(trimmed) && !trimmed.endsWith("…")) {
        return `${trimmed}…`;
    }
    return trimmed;
}
