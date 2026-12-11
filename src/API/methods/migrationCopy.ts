// src/API/methods/migrationCopy.ts
// 一次性洗数据：删掉笔记正文里残留的  标记（R-04 拆巨型文件）。
//
// 纯函数、零依赖：迁移步骤只负责搬数据，口径全在这里，测试也直接打这个函数。
// ⚠️ 规则与边界全部写在函数上方注释里，改之前先读完那六条。
/**
 * 一条「整行都是标记」的 COPY 标记行：可以有任意层引用前缀（`> `、`> > `）、
 * 前后可以有空格或制表符，但标记之后**不许有别的字符**。
 */
const COPY_MARKER_LINE = /^[ \t]*(?:>[ \t]*)+\[!COPY\][ \t]*$/i;
/**
 * 「行首是标记、后面还跟着正文」的形态（手写出来的那种：`> [!COPY] 见下`）。
 * 捕获组 1 是引用前缀（含它后面的空格），留给替换时保留。
 */
const COPY_MARKER_PREFIX = /^([ \t]*(?:>[ \t]*)+)\[!COPY\][ \t]*/i;
/** 代码围栏的开合行（``` 或 ~~~，允许挂在引用里） */
const FENCE_LINE = /^[ \t]*(?:>[ \t]*)*(?:`{3,}|~{3,})/;

/**
 * 把笔记正文里残留的 `> [!COPY]` 标记行删掉，**其余字节一律不动**。
 *
 * 背景：复制块（`> [!COPY]`）在 v31 下线了能力、v30→ 这一版连语法一起删了
 * （`CALLOUT_TYPES` 里已经没有 `COPY`）。于是历史笔记里那行源码不再是「被摘掉的
 * 标记」，而是会**原样显示**成 `[!COPY]` 文本。这个函数就是那条一次性洗数据的
 * 实现，也是唯一的口径来源（迁移步骤 `notes-copy-callout-marker` 只负责搬）。
 *
 * 规则（边界都是刻意钉死的）：
 *  1. **只有「整行就是标记」才整行删掉** —— 包含它自己的换行符，
 *     所以删完不会留下空行。首行、末行（末尾没有换行符）、CRLF 都吃得住。
 *  2. 行首是标记、后面还有正文（`> [!COPY] 见下` 这种手写形态）时，
 *     **只删标记本身**、把引用前缀原样留下（`> 见下`）——
 *     整行删掉会把正文一起吃掉，那是数据丢失，不是清理。
 *  3. **行中间的 `[!COPY]` 一个字都不许动**：`这写法来自 [!COPY] 语法` 是一句
 *     正常的话，它在行中没有引用前缀，不会被任何一条规则命中。
 *  4. **代码围栏里的内容不动**：用户可能正在笔记里写一段「COPY 块长这样」的
 *     示例代码，把示例删掉同样是数据丢失。
 *  5. 大小写不敏感、多余空格 / 制表符都认（`  >   [!copy]  ` 也算）。
 *  6. **幂等**：结果里不再有可命中的标记行，跑第二遍一个字节都不变
 *     （迁移步骤重试、或者用户在别的设备上又跑一遍，都必须安全）。
 *
 * 不做的事：不碰 `[!NOTE]` 等其他 callout、不重排空行、不 trim 正文、
 * 不统一换行符（CRLF 原样保留）。洗完之后 `stripCopyCalloutMarkers(x) === x`
 * 是对「其余字节不动」最直接的证据。
 */
export function stripCopyCalloutMarkers(content: string): string {
    // 快路径：整篇连一个标记都没有（绝大多数笔记）时原样返回，
    // 连切行都不做 —— 这是「其余字节不动」最彻底的保证。
    if (!/\[!copy\]/i.test(content)) return content;

    const lines = content.split("\n");
    const kept: string[] = [];
    let inFence = false;
    for (const raw of lines) {
        // ⚠️ CRLF 的 `\r` 属于**这一行的行尾**，不参与匹配；留着它才不会把
        // 一篇 CRLF 笔记洗成混合换行。整行被删时 `\r` 跟着这一行走（连带它的 `\n`）。
        const hasCr = raw.endsWith("\r");
        const line = hasCr ? raw.slice(0, -1) : raw;

        if (FENCE_LINE.test(line)) {
            // 围栏行本身不进任何删除分支（它不可能是标记行），只翻转状态
            inFence = !inFence;
            kept.push(raw);
            continue;
        }
        if (inFence) {
            kept.push(raw);
            continue;
        }
        if (COPY_MARKER_LINE.test(line)) {
            // 整行都是标记：丢掉这一项 = 连它后面的 `\n` 一起丢掉（join 时不留空行）
            continue;
        }
        const prefixed = COPY_MARKER_PREFIX.exec(line);
        if (prefixed) {
            // 只摘标记，正文与引用前缀原样留下
            const rest = line.slice(prefixed[0].length);
            kept.push(`${prefixed[1]}${rest}${hasCr ? "\r" : ""}`);
            continue;
        }
        kept.push(raw);
    }
    return kept.join("\n");
}
