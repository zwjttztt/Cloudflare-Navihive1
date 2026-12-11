// src/API/mock/notesOrg.ts
// 演示模式的**笔记组织域**（R-04 按领域拆 mock.ts：notes 第一批）。
//
// 与 recycle.ts / ops.ts 同一个理由用「工厂 + 依赖注入」：mock.ts 要 import 本文件
// 的方法体混回原型，本文件若反过来 import mock.ts 的模块级数组就成了值循环。
// 文件夹 / 标签 / 关联 / 版本这些可变状态收进 createNotesOrgState()，由装配方传入；
// 笔记数组与「父级校验」「写回笔记」两个回调同样在装配时注入。
//
// ⚠️ 方法体里没有 `this`：本文件产出的是普通对象，靠 Object.assign 混回原型。
//    要调同域的另一个方法就调本文件里的局部函数，别写 this.xxx。
// ⚠️ 混入只能发生在 MockNavigationClient 的构造函数里（见 mock.ts 的注释）：
//    模块顶层 Object.assign 是副作用，会破坏首屏 tree-shaking。
import type { Note, NoteFolder, NoteRevision, NoteTag } from "../http";
import { REVISION_KEEP_PER_NOTE } from "../../utils/noteLimits";
import { sqlNow } from "../../utils/sqlTime";

/** 笔记 ↔ 标签关联。故意不挂 id：关联表本身就是「两列 + 主键」的形状 */
export interface NoteTagLink {
    note_id: number;
    tag_id: number;
}

/**
 * 笔记组织域的可变状态。
 *
 * 数组保持同一份对象引用（装配方传进来后原地 push/splice），seq 是数字、
 * 解构出来会拷贝，所以必须始终走 `state.xxxSeq` 读写。
 */
export interface NotesOrgState {
    folders: NoteFolder[];
    tags: NoteTag[];
    noteTagLinks: NoteTagLink[];
    folderSeq: number;
    tagSeq: number;
    revisions: NoteRevision[];
    revisionSeq: number;
}

/** 初始值与原先写在 mock.ts 模块顶部的那批逐字一致（刷新即重置的演示数据） */
export function createNotesOrgState(): NotesOrgState {
    return {
        folders: [{ id: 1, name: "收集箱", order_num: 0 }],
        tags: [{ id: 1, name: "待办", color: "#f59e0b" }],
        noteTagLinks: [{ note_id: 2, tag_id: 1 }],
        folderSeq: 1,
        tagSeq: 1,
        revisions: [],
        revisionSeq: 0,
    };
}

export interface NotesOrgDeps {
    state: NotesOrgState;
    /** 笔记数组（统计文件夹/标签引用数、删文件夹时把笔记挪到未归类） */
    notes: Note[];
    /** 父级校验留在 mock.ts：那里还要守「真机与 mock 共用 folderTree」的静态契约 */
    validateParent: (parent: number | null, moving?: number) => Promise<void>;
    /** 版本恢复要写回笔记；回调注入，避免反向 import mock.ts */
    updateNote: (id: number, patch: Partial<Note>) => Promise<Note | null>;
}

/**
 * 正文里的 `#标签` 同步进标签表与关联表。
 *
 * 由 mock.ts 的 createNote / updateNote 在写正文后调用 —— 这个函数跟标签状态
 * 住在一起，主文件不再直接摸 tags / noteTagLinks。规则沿用旧实现：
 * 同名标签复用、没有就新建（颜色 null），关联去重。
 */
export async function syncNotesOrgInlineTags(state: NotesOrgState, note: Note): Promise<void> {
    if (note.id === undefined || !note.content.includes("#")) return;
    const { extractNoteTags } = await import("../../utils/markdownNoteTags");
    for (const name of extractNoteTags(note.content)) {
        let tag = state.tags.find(t => t.name === name);
        if (!tag) {
            const id = Math.max(0, ...state.tags.map(t => t.id ?? 0)) + 1;
            tag = { id, name, color: null };
            state.tags.push(tag);
            state.tagSeq = Math.max(state.tagSeq, id + 1);
        }
        const tagId = tag.id;
        if (tagId === undefined) continue;
        if (!state.noteTagLinks.some(l => l.note_id === note.id && l.tag_id === tagId)) {
            state.noteTagLinks.push({ note_id: note.id, tag_id: tagId });
        }
    }
}

export function createNotesOrgImpl({ state, notes, validateParent, updateNote }: NotesOrgDeps) {
    const { folders, tags, noteTagLinks, revisions } = state;

    /** 同域局部函数：setNoteTags 原先写的是 this.listTags()，混回原型后 this 不可靠 */
    async function listTags(): Promise<NoteTag[]> {
        await new Promise(resolve => setTimeout(resolve, 120));
        return tags.map(t => ({
            ...t,
            // 与后端 listTags / 前端 tagCounts 同一口径：归档笔记不算
            count: noteTagLinks.filter(
                l => l.tag_id === t.id && !notes.find(n => n.id === l.note_id)?.archived
            ).length,
        }));
    }

    /** getNoteRevision 的局部版本：restoreNoteRevision 要用，不再借 this */
    async function getRevision(noteId: number, revisionId: number): Promise<NoteRevision | null> {
        await new Promise(resolve => setTimeout(resolve, 120));
        return revisions.find(r => r.note_id === noteId && r.id === revisionId) ?? null;
    }

    return {
        // ---- 阶段三收尾：笔记文件夹 / 标签（演示模式下的内存实现）----
        // 与 client.ts 一一对应：两者的方法集合是对齐的（有契约守卫测试盯着），
        // 少一个 mock 那边就会在演示模式下抛「不是函数」。
        async listFolders(): Promise<NoteFolder[]> {
            await new Promise(resolve => setTimeout(resolve, 120));
            return folders.map(f => ({
                ...f,
                count: notes.filter(n => !n.archived && n.folder_id === f.id).length,
            }));
        },

        async createFolder(name: string, parent_id: number | null = null): Promise<NoteFolder> {
            await new Promise(resolve => setTimeout(resolve, 120));
            await validateParent(parent_id);
            const folder: NoteFolder = {
                id: state.folderSeq++,
                name,
                parent_id,
                order_num: folders.length,
                count: 0,
            };
            folders.push(folder);
            return folder;
        },

        async updateFolder(id: number, patch: Partial<NoteFolder>): Promise<NoteFolder | null> {
            await new Promise(resolve => setTimeout(resolve, 120));
            const folder = folders.find(f => f.id === id);
            if (!folder) return null;
            if (patch.parent_id !== undefined) await validateParent(patch.parent_id, id);
            Object.assign(folder, patch);
            return folder;
        },

        async deleteFolder(id: number): Promise<{ success: boolean; orphaned: number }> {
            await new Promise(resolve => setTimeout(resolve, 120));
            const idx = folders.findIndex(f => f.id === id);
            if (idx === -1) return { success: false, orphaned: 0 };
            folders.splice(idx, 1);
            for (const folder of folders) if (folder.parent_id === id) folder.parent_id = null;
            // 笔记不跟着删：只把它们挪到未归类，和后端 deleteFolder 一个语义
            const orphaned = notes.filter(n => n.folder_id === id).length;
            for (const note of notes) {
                if (note.folder_id === id) note.folder_id = null;
            }
            return { success: true, orphaned };
        },

        listTags,

        async createTag(name: string, color?: string | null): Promise<NoteTag> {
            await new Promise(resolve => setTimeout(resolve, 120));
            const tag: NoteTag = { id: state.tagSeq++, name, color: color ?? null, count: 0 };
            tags.push(tag);
            return tag;
        },

        async updateTag(id: number, patch: Partial<NoteTag>): Promise<NoteTag | null> {
            await new Promise(resolve => setTimeout(resolve, 120));
            const tag = tags.find(t => t.id === id);
            if (!tag) return null;
            Object.assign(tag, patch);
            return tag;
        },

        async deleteTag(id: number): Promise<{ success: boolean }> {
            await new Promise(resolve => setTimeout(resolve, 120));
            const idx = tags.findIndex(t => t.id === id);
            if (idx === -1) return { success: false };
            tags.splice(idx, 1);
            // 只删关联，笔记留着
            for (let i = noteTagLinks.length - 1; i >= 0; i -= 1) {
                if (noteTagLinks[i]?.tag_id === id) noteTagLinks.splice(i, 1);
            }
            return { success: true };
        },

        async listNoteTags(): Promise<Record<number, number[]>> {
            await new Promise(resolve => setTimeout(resolve, 120));
            return noteTagLinks.reduce<Record<number, number[]>>((acc, link) => {
                (acc[link.note_id] ||= []).push(link.tag_id);
                return acc;
            }, {});
        },

        async setNoteTags(noteId: number, tagIds: number[]): Promise<NoteTag[]> {
            await new Promise(resolve => setTimeout(resolve, 120));
            const kept = new Set(tagIds.filter(n => Number.isInteger(n) && n > 0));
            for (let i = noteTagLinks.length - 1; i >= 0; i -= 1) {
                if (noteTagLinks[i]?.note_id === noteId) noteTagLinks.splice(i, 1);
            }
            for (const tagId of kept) noteTagLinks.push({ note_id: noteId, tag_id: tagId });
            return listTags();
        },

        // ---- 版本历史（与后端同一套语义：存改动前的内容 + 只留 N 条）----
        async pushRevision(noteId: number, title: string, content: string): Promise<void> {
            await new Promise(resolve => setTimeout(resolve, 60));
            revisions.push({
                id: ++state.revisionSeq,
                note_id: noteId,
                title,
                content,
                created_at: sqlNow(),
            });
            const mine = revisions.filter(r => r.note_id === noteId);
            // 与后端 REVISION_KEEP_PER_NOTE 一致：超出的从最旧开始裁
            // 上限与真机共用同一个常量（原先这里硬编码 60，只靠注释维系一致）
            for (const old of mine.slice(0, Math.max(0, mine.length - REVISION_KEEP_PER_NOTE))) {
                const at = revisions.indexOf(old);
                if (at >= 0) revisions.splice(at, 1);
            }
        },

        async listNoteRevisions(noteId: number): Promise<NoteRevision[]> {
            await new Promise(resolve => setTimeout(resolve, 120));
            // 与后端一致：列表**不带正文**，只给长度
            return revisions
                .filter(r => r.note_id === noteId)
                .sort((a, b) => b.id - a.id)
                .map(({ content, ...rest }) => ({ ...rest, content: "", size: content.length }));
        },

        getNoteRevision: getRevision,

        async restoreNoteRevision(noteId: number, revisionId: number): Promise<Note | null> {
            const revision = await getRevision(noteId, revisionId);
            if (!revision) return null;
            return updateNote(noteId, { title: revision.title, content: revision.content });
        },
    };
}

/** 笔记组织域的对外签名（声明合并回 MockNavigationClient 用） */
export type NotesOrgApi = ReturnType<typeof createNotesOrgImpl>;
