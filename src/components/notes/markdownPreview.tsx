// src/components/notes/markdownPreview.tsx
// Markdown 预览组件（从 markdownToolbar.tsx 拆出，2026-12-17 P3）。
//
// 拆出理由：它本就是纯 props 驱动的独立组件，与工具栏没有共享状态；
// 留在 markdownToolbar.tsx 里让那个文件同时承担「工具栏 / 预览 / 上传 / 摘要」四件事。
// 现有引用仍从 markdownToolbar 导入（那边 re-export），行为与懒加载边界不变。

import { useEffect, useState, ReactNode } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import type { NoteEmbedTarget } from "../NoteEmbedNode";
import { renderMarkdownToReact, type RenderFeatures } from "../../utils/markdownToReact";

/**
 * Markdown 预览。
 *
 * 渲染是**异步**的：markdown-it 走动态 import（必须 lazy，否则进首屏）。
 * 所以先渲染一个占位，解析完再替换 —— 免得每次输入都闪一下。
 *
 * ⚠️ 这里**刻意不加 `useDeferredValue`**（2026-10-28 评估过，结论是不该加，别再"顺手优化"）：
 *
 *   1. **上游已经合并过了**。正文回传走 `NoteEditor` 的 `emit`，它在
 *      `updateListener` 里把 docChanged 合并成「150ms 内只留最后一次全文」再上抛
 *      `onChange` → `setDraft`（见 NoteEditor.tsx 里 emit 的注释）。所以这里的
 *      `source` **本来就不是每次按键都变**，一秒最多约 6.7 次。再叠一层
 *      `useDeferredValue` 只是把同一份工作往后挪几十毫秒，合并率没变 ——
 *      纯延迟，不减少任何计算。
 *   2. **真正贵的那段延迟不了**。开销在 markdown-it 的 parse + 造 React 元素树，
 *      它跑在 `useEffect` 里 `await loadParser()` 之后的**同步续段**。
 *      `useDeferredValue` 只能推迟 React 的 render，而这里 render 本身是空的
 *      （一个 Box 包着已算好的 node）。它既不能把那段同步解析切时间片，
 *      也不能在更"新"的源到来时把它掐掉 —— 掐不掉，所以省不下一次解析。
 *   3. 输入手感靠的是「编辑器自己跟手」：CodeMirror 的文本更新与这里无关，
 *      预览慢只会让右栏晚一点刷新，不会卡住打字。
 *
 * 想让长文预览更快的话，正确的方向是**降低解析成本**（缓存 token / 只重解析改动
 * 的段落）或**延长合并窗口**，而不是在这里加一层延迟。要动先量：拿一篇 5 万字
 * 的笔记，在 Performance 面板里看 `renderMarkdownToReact` 的耗时是不是真的到了
 * 一帧以上，再决定。
 */
export function MarkdownPreview({
    source,
    resolveNote,
    onOpenNote,
    features,
    onToggleTask,
}: {
    source: string;
    /** 笔记嵌入 `![[标题]]` 按标题找目标 */
    resolveNote?: (title: string) => NoteEmbedTarget | null;
    /** 点嵌入标题跳到那篇笔记 */
    onOpenNote?: (title: string) => void;
    /** 预览功能开关（公式 / 图表 / 折叠代码块），来自设置面板 */
    features?: RenderFeatures;
    /** 预览里点任务复选框 → 回写那篇源码（0 基行号）。不传 = 只读 */
    onToggleTask?: (line: number, checked: boolean) => void;
}) {
    const [node, setNode] = useState<ReactNode>(null);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        let cancelled = false;
        if (!source) {
            setNode(null);
            return;
        }
        void renderMarkdownToReact(source, { resolveNote, onOpenNote, features, onToggleTask }).then(result => {
            if (cancelled) return;
            setNode(result);
            setReady(true);
        });
        return () => {
            // 输入很快时，旧的解析结果要丢掉，否则会闪回上一版内容
            cancelled = true;
        };
    }, [source, resolveNote, onOpenNote, features, onToggleTask]);

    if (!source) {
        return (
            <Typography variant='body2' color='text.disabled'>
                （空）
            </Typography>
        );
    }
    if (!ready) {
        return (
            <Typography variant='body2' color='text.disabled'>
                解析中…
            </Typography>
        );
    }
    // ⚠️ `overflowWrap: "anywhere"` 不是 `wordBreak: "break-word"`（2026-10-07 用户报
    // 「分栏时右侧内容超出屏幕」）。两者差别就在中文长句上：
    //   break-word  只在**词边界**断行 —— 而中文没有空格，
    //                 于是「## 引用内容引用内容…」这种一整串 CJK 被当成一个超长单词，
    //                 撑到 1000px 宽也不断，直接把预览层顶出屏幕且**没有滚动条**
    //                 （真机 1080 宽复现：预览层 377px，标题被切掉半个字）。
    //   anywhere     必要时在任意字符间断行 —— 正是 inkstone 用的
    //                 （prose.css:429/435/897/960 全是 `overflow-wrap: anywhere`）。
    // 源码区（CodeMirror）早就配了 `overflowWrap: "anywhere"`，只有预览层漏了。
    return (
        <Box sx={{ overflowWrap: "anywhere", wordBreak: "break-word", lineHeight: 1.7 }}>
            {node}
        </Box>
    );
}
