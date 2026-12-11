// src/API/mock/notes.ts
// 演示模式的**笔记主体域**（R-04 按领域拆 mock.ts：notes 第二批）。
//
// 搬的是笔记 CRUD / 搜索 / 统计 / 导入、公开分享（恒不支持）与分组分享（内存 Map）。
// 文件夹 / 标签 / 版本仍在 notesOrg.ts —— 那批的耦合最低，先搬走了。
//
// 依赖全部注入：笔记数组、分组数组（分组分享要判存在）、回收站号序列、
// 父级校验、正文 #标签 同步、版本快照、站点解绑。本文件不反向 import mock.ts。
import type { Group, Note, NoteBatchDeleteResult } from "../http";
import { NOTE_LIST_MAX_LIMIT, needsSummary, summarizeContent } from "../../utils/noteLimits";
// 轮询快照指纹与真机共用同一份实现（真机在 methods/notes/notesBackup.ts 用它）
import { notesSnapshotFingerprint } from "../methods/notes/notesShared";
// 双链计数与真机共用同一份实现（真机在 notesNote.ts 的写路径里用它算 link_count）
import { countWikiLinks } from "../../utils/noteWikiLinkCount";
import { sqlNow } from "../../utils/sqlTime";

export interface NotesDeps {
    notes: Note[];
    groups: Group[];
    /** 删除笔记也要占一个回收站号（界面靠它做撤销） */
    nextRecycleId: () => number;
    validateParent: (parent: number | null, moving?: number) => Promise<void>;
    syncInlineTags: (note: Note) => Promise<void>;
    pushRevision: (noteId: number, title: string, content: string) => Promise<void>;
    releaseSiteBinding: (siteId: number, keepNoteId: number | null) => void;
}

export function createNotesImpl({
    notes,
    groups,
    nextRecycleId,
    validateParent,
    syncInlineTags,
    pushRevision,
    releaseSiteBinding,
}: NotesDeps) {
    // 演示模式的分组分享：内存 Map，一个分组一份（真实实现是 group_share 表）。
    // 放在工厂闭包里 = 每个客户端实例一份，与原先的 private 字段同一个语义。
    const groupShares = new Map<
        number,
        { token: string; expires_at: number | null; password: string | null; views: number }
    >();

    return {
        // ---- 记事本 ----
        // 演示模式没有公开服务，不能生成看似可用但无法打开的分享链接。
        /** 分享列表（演示模式：内存里没有就返回空数组，形状与真实实现一致） */
        async listNoteShares(): Promise<import("../types").NoteShareListItem[]> {
            await new Promise(resolve => setTimeout(resolve, 120));
            return [];
        },

        async getNoteShare(_id: number): Promise<import("../types").NoteShare | null> {
            return null;
        },
        async createNoteShare(
            _id: number,
            _days: number | null,
            _password?: string | null
        ): Promise<import("../types").NoteShare | null> {
            throw new Error("演示模式不支持公开分享，请连接真实账号");
        },
        async revokeNoteShare(_id: number): Promise<{ success: boolean }> {
            return { success: true };
        },
        async updateNoteShare(
            _id: number,
            _days: number | null,
            _password?: string | null
        ): Promise<import("../types").NoteShare | null> {
            throw new Error("演示模式不支持公开分享，请连接真实账号");
        },

        async listNotes(opts?: { summary?: boolean; limit?: number; offset?: number }): Promise<Note[]> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const sorted = [...notes].sort(
                // ⚠️ 尾列 `id` 不能省：真实侧是 `ORDER BY pinned DESC, order_num, id`，
                // 少了它，同一 order_num 的两条笔记在两边可能排出不同顺序 ——
                // 分页一旦顺序不确定，翻页就会重复/漏条目。
                (a, b) =>
                    (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
                    (a.order_num || 0) - (b.order_num || 0) ||
                    (a.id ?? 0) - (b.id ?? 0)
            );
            // 分页（2026-10-28）：夹取口径与真实侧**逐条对齐**
            // （src/API/methods/notes/notesNote.ts 的 listNotes）——
            // 非正整数 = 没传、上限 NOTE_LIST_MAX_LIMIT、只给 offset 时拉到尾。
            const rawLimit = opts?.limit;
            const limit =
                typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit >= 1
                    ? Math.min(Math.floor(rawLimit), NOTE_LIST_MAX_LIMIT)
                    : null;
            const rawOffset = opts?.offset;
            const offset =
                typeof rawOffset === "number" && Number.isFinite(rawOffset) && rawOffset > 0
                    ? Math.floor(rawOffset)
                    : 0;
            const list =
                limit === null && offset === 0
                    ? sorted
                    : sorted.slice(offset, limit === null ? undefined : offset + limit);
            // 与真实服务端的 ?fields=list 对齐：截短正文并打标记，
            // 这样演示模式下也能看出「摘要条目长什么样」。
            if (opts?.summary !== true) return list;
            return list.map(note =>
                // 阈值与标记规则和真机共用（原先这里是 >200 且自己截，真机是 >= 且只打标记）
                needsSummary(note.content)
                    ? { ...note, content: summarizeContent(note.content), content_truncated: true }
                    : note
            );
        },

        async getNote(id: number): Promise<Note | null> {
            await new Promise(resolve => setTimeout(resolve, 200));
            return notes.find(n => n.id === id) || null;
        },

        async createNote(draft: Partial<Note>): Promise<Note> {
            await new Promise(resolve => setTimeout(resolve, 200));
            // 一站一笔记（#477）：与真机 updateNote/createNote 同一约束
            if (typeof draft.site_id === "number") releaseSiteBinding(draft.site_id, null);
            const note: Note = {
                id: Math.max(0, ...notes.map(n => n.id || 0)) + 1,
                uuid: draft.uuid || `m1-${Date.now().toString(36)}`,
                title: draft.title || "",
                content: draft.content || "",
                // 与真机 createNote 同一步：写入时就把双链数算好（数据页统计读它）
                link_count: countWikiLinks(draft.content || ""),
                pinned: draft.pinned || false,
                order_num: Math.max(0, ...notes.map(n => n.order_num || 0)) + 1,
                site_id: draft.site_id ?? null,
            };
            await validateParent(draft.folder_id ?? null);
            note.folder_id = draft.folder_id ?? null;
            notes.push(note);
            await syncInlineTags(note);
            return note;
        },

        async updateNote(id: number, patch: Partial<Note>): Promise<Note | null> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const note = notes.find(n => n.id === id);
            if (!note) return null;
            // 一站一笔记（#477）：换绑先把同一个站点上的别的笔记解绑（与真机同一语义）
            if (typeof patch.site_id === "number") releaseSiteBinding(patch.site_id, id);
            if (patch.folder_id !== undefined) await validateParent(patch.folder_id);
            // 版本历史：改动前先存一份（与后端 updateNote 同一时机与判据）
            if (patch.content !== undefined && patch.content !== note.content) {
                await pushRevision(id, note.title, note.content);
            }
            Object.assign(note, patch, { updated_at: new Date().toISOString() });
            // 正文变了要跟着重算，否则这个数字会停在旧值（真机在 updateNote 里做同一件事）
            if (patch.content !== undefined) note.link_count = countWikiLinks(note.content);
            if (patch.content !== undefined) await syncInlineTags(note);
            return note;
        },

        async deleteNote(id: number): Promise<{ success: boolean; recycleId?: number }> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const idx = notes.findIndex(n => n.id === id);
            if (idx === -1) return { success: false };
            notes.splice(idx, 1);
            return { success: true, recycleId: nextRecycleId() };
        },

        /** 演示模式的多选删除：与 deleteSites 同一套 items / failed 口径（界面一次更新） */
        async deleteNotes(ids: number[]): Promise<NoteBatchDeleteResult> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const items: Array<{ id: number; recycleId?: number }> = [];
            const failed: number[] = [];
            for (const id of ids) {
                const idx = notes.findIndex(n => n.id === id);
                if (idx === -1) {
                    failed.push(id);
                    continue;
                }
                notes.splice(idx, 1);
                items.push({ id, recycleId: nextRecycleId() });
            }
            return { items, failed };
        },

        async updateNoteOrder(orders: { id: number; order_num: number }[]): Promise<boolean> {
            await new Promise(resolve => setTimeout(resolve, 200));
            for (const item of orders) {
                const note = notes.find(n => n.id === item.id);
                if (note) note.order_num = item.order_num;
            }
            return true;
        },

        async countNotes(): Promise<number> {
            await new Promise(resolve => setTimeout(resolve, 200));
            return notes.length;
        },

        /**
         * 重建全文索引：演示模式没有 FTS 表，这里只能是个空操作。
         *
         * 真客户端有这个方法、Mock 以前没有 —— 调用方（NotesSettingsDialog）用
         * `shareApi?.reindexNotes &&` 挡着，所以一直没炸，但那意味着「Mock 少了方法」
         * 这类缺口没有任何东西会报错。现在两侧形状必须一致（见 MockNavigationClient
         * 顶部注释），缺一个 TS 就拦下。
         */
        async reindexNotes(): Promise<{ success: boolean; count: number }> {
            return { success: true, count: 0 };
        },

        async notesStats(): Promise<import("../types").NoteStats> {
            await new Promise(resolve => setTimeout(resolve, 150));
            // Q4 尝试复用 countWikiLinks 会把它依赖的 markdown-it 拖进首屏（+106KB），
            // 已回退：mock 保留本地正则，代价是规则变更时两侧要同步（低风险哑弹）。
            let links = 0;
            for (const n of notes) {
                const re = /\[\[([^\]\n]+)\]\]/g;
                let m: RegExpExecArray | null;
                while ((m = re.exec(n.content)) !== null) {
                    if (m.index > 0 && n.content[m.index - 1] === "!") continue;
                    links += 1;
                }
            }
            // words：与真机 SQL 同一个口径 —— 去掉空格 / 换行 / 制表符后的字符数
            let words = 0;
            for (const n of notes) words += n.content.replace(/[ \n\t]/g, "").length;
            return { versions: 0, links, words };
        },

        async createGroupShare(
            id: number,
            days: number | null,
            password?: string | null
        ): Promise<import("../types").GroupShareConfig | null> {
            await new Promise(resolve => setTimeout(resolve, 120));
            if (!groups.some(g => g.id === id)) return null;
            const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b =>
                b.toString(16).padStart(2, "0")
            ).join("");
            const entry = {
                token,
                expires_at: days === null ? null : Date.now() + days * 86_400_000,
                password: password && password.length > 0 ? password : null,
                views: 0,
            };
            groupShares.set(id, entry);
            return {
                token: entry.token,
                expires_at: entry.expires_at,
                views: entry.views,
                hasPassword: Boolean(entry.password),
            };
        },
        async updateGroupShare(
            id: number,
            days: number | null,
            password?: string | null
        ): Promise<import("../types").GroupShareConfig | null> {
            await new Promise(resolve => setTimeout(resolve, 120));
            const entry = groupShares.get(id);
            if (!entry) return null;
            entry.expires_at = days === null ? null : Date.now() + days * 86_400_000;
            if (password !== undefined) entry.password = password && password.length > 0 ? password : null;
            return {
                token: entry.token,
                expires_at: entry.expires_at,
                views: entry.views,
                hasPassword: Boolean(entry.password),
            };
        },
        async revokeGroupShare(id: number): Promise<{ success: boolean }> {
            await new Promise(resolve => setTimeout(resolve, 100));
            groupShares.delete(id);
            return { success: true };
        },
        async getGroupShareConfig(id: number): Promise<import("../types").GroupShareConfig | null> {
            await new Promise(resolve => setTimeout(resolve, 100));
            const entry = groupShares.get(id);
            if (!entry) return null;
            return {
                token: entry.token,
                expires_at: entry.expires_at,
                views: entry.views,
                hasPassword: Boolean(entry.password),
            };
        },

        /**
         * 演示模式的变更轮询：演示数据只有一个浏览器会话，永远「没有变更」，
         * 只回快照让客户端初始化游标（形状与真实实现一致，前端不用区分）。
         */
        async notesChanges(
            since?: string,
            fingerprint?: string
        ): Promise<import("../types").NotesChangesResult> {
            await new Promise(resolve => setTimeout(resolve, 100));
            void since;
            // 演示模式的快照恒为空（mock 没有跨设备概念），所以指纹是个常数 ——
            // 用**同一把尺子**（notesSnapshotFingerprint）而不是自己编一个常量，
            // 这样真机与 mock 的指纹形状、截断长度、判等语义完全一致。
            const current = notesSnapshotFingerprint([], [], {});
            // 与真实现同一条件：调用方带回来的指纹与本轮相同 → 只回 unchanged。
            if (typeof fingerprint === "string" && fingerprint.length > 0 && fingerprint === current) {
                return {
                    success: true,
                    now: sqlNow(),
                    notesChanged: 0,
                    changedNoteIds: [],
                    folders: [],
                    tags: [],
                    noteTags: {},
                    unchanged: true,
                    fingerprint: current,
                };
            }
            return {
                success: true,
                now: sqlNow(),
                notesChanged: 0,
                changedNoteIds: [],
                folders: [],
                tags: [],
                noteTags: {},
                unchanged: false,
                fingerprint: current,
            };
        },

        /**
         * 演示模式的全文检索：内存里 LIKE 一遍（没有 FTS5，mode 恒为 like）。
         * 形状与真实实现一致，前端不用区分。
         */
        async notesSearch(query: string, limit = 50): Promise<import("../types").NoteSearchResult> {
            const kw = (query || "").trim().toLowerCase();
            if (!kw) return { mode: "like", results: [] };
            const terms = kw.split(/\s+/).filter(Boolean);
            const results = notes
                .map(n => {
                    const title = n.title ?? "";
                    const content = n.content ?? "";
                    const lowerTitle = title.toLowerCase();
                    const lowerContent = content.toLowerCase();
                    let score = 0;
                    for (const term of terms) {
                        if (lowerTitle.includes(term)) score += 10;
                        let at = lowerContent.indexOf(term);
                        while (at >= 0) {
                            score += 1;
                            at = lowerContent.indexOf(term, at + term.length);
                        }
                    }
                    if (score === 0) return null;
                    const at = lowerContent.indexOf(terms[0] ?? "");
                    const start = Math.max(0, at - 40);
                    return {
                        id: n.id ?? 0,
                        title,
                        snippet:
                            at < 0
                                ? content.slice(0, 80)
                                : (start > 0 ? "…" : "") + content.slice(start, start + 80),
                        score,
                        updated_at: n.updated_at,
                    };
                })
                .filter((x): x is NonNullable<typeof x> => x !== null)
                .sort((a, b) => b.score - a.score)
                .slice(0, limit);
            return { mode: "like", results };
        },

        /** 演示模式的导入：按 uuid 合并进内存数组（与真实实现同一套「较新者胜」判据） */
        async importNotes(
            payload: import("../types").NotesImportPayload
        ): Promise<import("../types").NoteImportStats> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const stats = { created: 0, updated: 0, skipped: 0, removed: 0 };
            const incoming = (Array.isArray(payload?.notes) ? payload.notes : []).filter(
                (n): n is Note => !!n && typeof n.title === "string" && typeof n.content === "string"
            );
            const byUuid = new Map(notes.map(n => [n.uuid, n]));
            for (const n of incoming) {
                const local = n.uuid ? byUuid.get(n.uuid) : undefined;
                if (!local) {
                    notes.push({
                        ...n,
                        uuid: n.uuid || `mock-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                    });
                    stats.created += 1;
                } else if (Date.parse(n.updated_at || "") > Date.parse(local.updated_at || "")) {
                    local.title = n.title;
                    local.content = n.content;
                    local.updated_at = n.updated_at;
                    stats.updated += 1;
                } else {
                    stats.skipped += 1;
                }
            }
            return stats;
        },
    };
}

/** 笔记主体域的对外签名（声明合并回 MockNavigationClient 用） */
export type NotesApi = ReturnType<typeof createNotesImpl>;
