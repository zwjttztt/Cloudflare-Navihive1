// src/utils/description.ts
//
// 卡片描述只放得下两行，长描述直接从半句话里切掉会显得像坏了。
// 这里不改数据、不改卡片高度，只把**展示用**的文字收成一句短摘要：
//   1. 取第一个完整句；
//   2. 句子仍长 → 取第一个分句（逗号/顿号/分号）；
//   3. 只有连分句都超长时，才按字数截断并加省略号。
//
// 分句摘要默认**不加省略号**：它是「一句简介」而不是「被切掉的全文」；
// 完整描述由卡片 title / Tooltip 提供，设置页和备份里也始终是原文。

const CLAUSE_END = /[，,、；;]/;

/** 两行大约能放下的汉字数（14px / 约 156px 宽） */
export const DESCRIPTION_EXCERPT_MAX = 24;
/** 允许「完整分句」比目标多出的字数：宁可多几个字，也不要把分句切半 */
const CLAUSE_GRACE = 8;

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

    // 第一个完整句（不保留句末标点）；没有句末标点时整段参与后续裁剪
    const firstSentence = (clean.split(/(?<=[。！？!?])\s*/)[0] ?? clean)
        .replace(/[。！？!?]+$/, "")
        .trim();
    // 第一个完整分句；「一个直播平台，提供多种类型的直播内容」只取「一个直播平台」，
    // 宁可短，也不要把后半句硬切在「包…」这种位置。
    const firstClause = (firstSentence.split(CLAUSE_END)[0] ?? firstSentence).trim() || firstSentence;

    // 完整分句优先：即使比目标多几个字，也不把半句放上卡片；最多容忍 CLAUSE_GRACE 个字。
    if (firstClause.length <= maxChars + CLAUSE_GRACE) return firstClause;

    // 连第一个分句都太长（通常是无标点的长串）：按字数截断，英文不切词。
    return `${cutAtWord(firstClause, maxChars)}…`;
}
