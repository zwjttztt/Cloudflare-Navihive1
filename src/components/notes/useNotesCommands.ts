// src/components/notes/useNotesCommands.ts
// 记事本命令面板的命令表 + 版本历史读取 / 恢复（2026-12 大文件拆分，从 useNotesPageModel.tsx 原样搬出）。
// ⚠️ 只做搬家：命令的 label / keywords / 过滤条件、恢复前的草稿落库守卫一字未改。
import { useCallback, useMemo } from "react";
import type { Note, NoteRevision } from "../../API/types";
import type { NoteEditorHandle } from "../../utils/noteEditorHandle";
import { exportNoteAsMarkdown } from "../../utils/noteExport";
import { exportNoteAsHtml } from "../../utils/noteHtmlExport";
import type { CommandItem } from "../CommandPalette";
import type { Pane } from "./notesPageCtx";

/** 当前打开的笔记（active）：列表行，字段按需读取 */
type ActiveNote = Note & { id?: number };

export interface NotesCommandsDeps {
    active: ActiveNote | null | undefined;
    pane: Pane;
    shareApi?: { importNotes?: unknown } | null;
    folderTags?: {
        onGetRevision?: (noteId: number, revisionId: number) => Promise<NoteRevision | null>;
        onRestoreRevision?: (noteId: number, revisionId: number) => Promise<Partial<Note> | null>;
    };
    onCreate: (draft?: Partial<Note>) => Promise<Note | null>;
    onTogglePin: (note: Note) => Promise<void>;
    onToggleStar?: (note: Note) => Promise<void>;
    onToggleArchive: (note: Note) => Promise<void>;
    onDelete: (note: Note) => Promise<void>;
    onNotify?: (message: string, severity?: "success" | "error" | "info") => void;
    setShareId: (id: number | null) => void;
    setRevisions: (list: NoteRevision[] | null) => void;
    setDraft: (draft: { title: string; content: string } | null) => void;
    setShortcutsOpen: (open: boolean) => void;
    setGraphOpen: (open: boolean) => void;
    setPane: (pane: Pane) => void;
    openRevisions: () => Promise<void>;
    exportTarget: () => { title: string; content: string };
    textareaRef: React.RefObject<NoteEditorHandle | null>;
    tools: {
        onInsertFrontMatter: () => void;
        onInsertWikiLink: () => void;
    };
    /** 未保存草稿的状态镜像：恢复版本前要先把草稿落库 */
    overlayKeyState: React.RefObject<{
        dirty: boolean;
        save: null | (() => Promise<boolean>);
        blocking: boolean;
    }>;
}

export function useNotesCommands({
    active,
    pane,
    shareApi,
    folderTags,
    onCreate,
    onTogglePin,
    onToggleStar,
    onToggleArchive,
    onDelete,
    onNotify,
    setShareId,
    setRevisions,
    setDraft,
    setShortcutsOpen,
    setGraphOpen,
    setPane,
    openRevisions,
    exportTarget,
    textareaRef,
    tools,
    overlayKeyState,
}: NotesCommandsDeps) {
    const notesCommands = useMemo<CommandItem[]>(() => {
        const list: CommandItem[] = [
            { id: "shortcuts", label: "键盘快捷键帮助", section: "帮助", run: () => setShortcutsOpen(true) },
            { id: "new", label: "新建笔记", section: "笔记", keywords: "new create 新建", run: () => void onCreate() },
            { id: "welcome", label: "创建欢迎示例笔记", section: "笔记", keywords: "welcome 教程 示例 帮助", run: () => void onCreate({ title: "欢迎使用记事本", content: "# 从这里开始\n\n用 Markdown 记录想法，编辑与预览会同步滚动。\n\n## 常用语法\n\n- **粗体**与 *斜体*\n- [ ] 点击预览中的复选框完成任务\n- [[我的第一条笔记]] 创建双链，使用图谱查看关系\n- 行内输入 #标签 可以补全标签\n\n## 快捷操作\n\nCtrl/⌘K 打开命令面板；Ctrl/⌘S 保存；图片可以粘贴或上传。\n\n## 数据安全\n\n在设置中导出 ZIP（包含附件），也可配置 WebDAV 备份。" }) },
            { id: "find", label: "查找 / 替换", section: "编辑", keywords: "find search 查找 替换", run: () => textareaRef.current?.openSearch() },
            { id: "insert-frontmatter", label: "插入 front-matter", section: "编辑", keywords: "frontmatter 属性 yaml", run: () => tools.onInsertFrontMatter() },
            { id: "insert-wikilink", label: "插入双链", section: "编辑", keywords: "wikilink 双链 链接", run: () => tools.onInsertWikiLink() },
            { id: "pane-edit", label: "布局：仅编辑", section: "视图", keywords: "edit 编辑", run: () => setPane("edit") },
            { id: "pane-split", label: "布局：分栏", section: "视图", keywords: "split 分栏", run: () => setPane("split") },
            { id: "pane-preview", label: "布局：仅预览", section: "视图", keywords: "preview 预览", run: () => setPane("preview") },
        ];
        if (active) {
            list.push(
                { id: "pin", label: "置顶当前笔记", section: "当前笔记", keywords: "pin 置顶", run: () => void onTogglePin(active) },
                { id: "star", label: "收藏当前笔记", section: "当前笔记", keywords: "star 收藏", run: () => void onToggleStar?.(active) },
                { id: "archive", label: "归档当前笔记", section: "当前笔记", keywords: "archive 归档", run: () => void onToggleArchive(active) },
                { id: "share", label: "分享当前笔记", section: "当前笔记", keywords: "share 分享", run: () => active.id != null && setShareId(active.id) },
                { id: "revisions", label: "版本历史", section: "当前笔记", keywords: "history 版本", run: () => void openRevisions() },
                { id: "graph", label: "关系图谱", section: "当前笔记", keywords: "graph 图谱 双链", run: () => setGraphOpen(true) },
                { id: "export-md", label: "导出 Markdown", section: "当前笔记", keywords: "export md markdown", run: () => { const t = exportTarget(); void exportNoteAsMarkdown(t.title, t.content); } },
                // 只放命令面板：这是「归档 / 再导回来」的少数派需求，进右键菜单会白白多一行
                { id: "export-md-raw", label: "导出 Markdown（保留胶囊语法）", section: "当前笔记", keywords: "export md raw keep chip 胶囊 round-trip 归档", run: () => { const t = exportTarget(); void exportNoteAsMarkdown(t.title, t.content, { keepChips: true }); } },
                { id: "export-html", label: "导出 HTML", section: "当前笔记", keywords: "export html", run: () => { const t = exportTarget(); void exportNoteAsHtml(t.title, t.content); } },
                { id: "delete", label: "删除当前笔记", section: "当前笔记", keywords: "delete 删除", run: () => void onDelete(active) },
            );
        }
        return list.filter(command => {
            if (["find", "insert-frontmatter", "insert-wikilink"].includes(command.id)) return !!active && pane !== "preview";
            if (command.id === "star") return !!onToggleStar;
            if (command.id === "share") return !!shareApi;
            if (command.id === "revisions") return !!folderTags?.onGetRevision;
            return true;
        });
    }, [onCreate, tools, active, pane, shareApi, folderTags, onTogglePin, onToggleStar, onToggleArchive, onDelete, setShareId, openRevisions, setGraphOpen, exportTarget, setShortcutsOpen, setPane, textareaRef]);

    const loadRevisionContent = useCallback(
        async (revisionId: number): Promise<string | null> => {
            const noteId = active?.id;
            if (noteId === undefined || !folderTags?.onGetRevision) return null;
            const rev = await folderTags.onGetRevision(noteId, revisionId);
            return rev ? rev.content : null;
        },
        [active?.id, folderTags]
    );

    const doRestoreRevision = useCallback(
        async (revisionId: number): Promise<boolean> => {
            const noteId = active?.id;
            if (noteId === undefined || !folderTags?.onRestoreRevision) return false;
            // 恢复前先把未保存草稿落库：否则 updateNote 只把「服务端旧正文」存成快照，
            // 用户刚敲的字既没进版本，也会被 setDraft(restored) 覆盖掉。
            if (overlayKeyState.current.dirty) {
                const flushed = await overlayKeyState.current.save?.();
                if (flushed === false || flushed === undefined) {
                    onNotify?.("当前修改还没保存，已取消恢复；请等保存完成后再试", "error");
                    return false;
                }
            }
            const restored = await folderTags.onRestoreRevision(noteId, revisionId);
            if (!restored) return false;
            setRevisions(null);
            // ⚠️ 必须显式写回草稿：草稿只在「换了笔记」（active.id 变化）时重置，
            // 而版本恢复 id 是一样的 —— 不塞回去的话界面还停在恢复前的内容，
            // 看着像「点了没反应」。
            setDraft({ title: restored.title || "", content: restored.content || "" });
            onNotify?.("已恢复到该版本（恢复前的内容也存了一份快照）", "success");
            return true;
        },
        [active?.id, folderTags, onNotify, setRevisions, setDraft, overlayKeyState]
    );

    return { notesCommands, loadRevisionContent, doRestoreRevision };
}
