// src/components/notes/noteExcerpt.ts
// 笔记摘要（列表行 / 搜索 / 分享预览共用）。
//
// 2026-12-17（P3）从 markdownToolbar.tsx 拆出：纯函数、零依赖，
// 原文件是「工具栏 + 预览 + 上传 + 摘要」四个职责混在一起的 1648 行大文件。
// 现有引用仍从 markdownToolbar 导入（那边 re-export），行为不变。

/** 去掉 front-matter、Markdown 标记与多余空白，取前 80 字作为摘要 */
export function noteExcerpt(content: string): string {
    const body = content.replace(/^---\n[\s\S]*?\n---\n/, "");
    return body
        .replace(/[#>*`_~[\]()!|-]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
}
