// src/hooks/useNotesTrash.ts
// 记事本「回收站 + 归档」这一域（原 useNotes.ts 的「阶段三」段）。
//
// 只服务「回收站视图」与右键归档：不碰笔记列表的其它写入路径。
// 还原会插回一条新 id 的笔记，所以要整表重拉（reload）；归档走 updateNote
// 的乐观更新，与置顶 / 收藏同一条写队列。
import { useCallback, useState, type RefObject } from "react";
import type { Note } from "../API/http";
import { reportError } from "../utils/errorReporter";
import type { TrashedNote } from "./useNotes";
import type { NotesApiLike } from "./useNotes";

export interface NotesTrashArgs {
    api: NotesApiLike;
    /** 数据集变更广播（跨标签页） */
    broadcast: () => void;
    /** 最新笔记列表（归档取反必须按最新状态算） */
    notesRef: RefObject<Note[]>;
    /** 归档 / 取回归档走同一条写队列 */
    updateNote: (id: number, patch: Partial<Note>, opts?: { force?: boolean }) => Promise<boolean>;
    /** 还原后整表重拉 */
    reload: () => Promise<Note[] | undefined>;
    onNotify: (message: string, level?: "success" | "error" | "info") => void;
    onError: (message: string) => void;
}

export interface NotesTrashResult {
    trash: TrashedNote[];
    loadTrash: () => Promise<void>;
    restoreTrashed: (recycleId: number) => Promise<void>;
    purgeTrashed: (recycleId: number) => Promise<void>;
    emptyTrash: () => Promise<void>;
    toggleArchive: (note: Note) => Promise<void>;
}

export function useNotesTrash({
    api,
    broadcast,
    notesRef,
    updateNote,
    reload,
    onNotify,
    onError,
}: NotesTrashArgs): NotesTrashResult {
    /** 阶段三：回收站里的笔记（懒加载，进「回收站」视图时才拉） */
    const [trash, setTrash] = useState<TrashedNote[]>([]);

    /**
     * 拉回收站里的笔记。
     *
     * 只留 `kind === "note"`：同一个回收站还放着被删的卡片和分组，
     * 那是主站那边的界面管的事，记事本不该把它们列进来。
     */
    const loadTrash = useCallback(async () => {
        if (typeof api.getRecycleBin !== "function") {
            setTrash([]);
            return;
        }
        try {
            // 只取笔记（scope=note）：导航站回收站与记事本回收站已分家
            const res = await api.getRecycleBin("note");
            setTrash(
                (res?.items || [])
                    .filter(i => i.kind === "note")
                    .map(i => ({ recycleId: i.id, title: i.name, deletedAt: i.deletedAt }))
            );
        } catch (error) {
            reportError(error, { source: "notes-trash-list" });
            setTrash([]);
            onError("读取回收站失败: " + (error instanceof Error ? error.message : "未知错误"));
        }
    }, [api, onError]);

    /** 从回收站还原一条：服务端会插回一条**新 id** 的笔记，所以要整表重拉 */
    const restoreTrashed = useCallback(
        async (recycleId: number) => {
            if (typeof api.restoreRecycleItem !== "function") return;
            try {
                await api.restoreRecycleItem(recycleId);
                broadcast();
                onNotify("已还原到全部笔记", "success");
                await loadTrash();
                await reload();
            } catch (error) {
                reportError(error, { source: "notes-trash-restore" });
                onError("还原失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [api, broadcast, onNotify, onError, loadTrash, reload]
    );

    /** 彻底删除：这一下就找不回来了，所以按钮要跟「还原」分开放 */
    const purgeTrashed = useCallback(
        async (recycleId: number) => {
            if (typeof api.purgeRecycleItem !== "function") return;
            try {
                await api.purgeRecycleItem(recycleId);
                broadcast();
                onNotify("已彻底删除", "success");
                await loadTrash();
            } catch (error) {
                reportError(error, { source: "notes-trash-purge" });
                onError("彻底删除失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [api, broadcast, onNotify, onError, loadTrash]
    );

    /** 清空回收站（只清笔记，不动卡片和分组 —— scope=note，服务端分家） */
    const emptyTrash = useCallback(async () => {
        if (typeof api.emptyRecycleBin !== "function") return;
        try {
            await api.emptyRecycleBin("note");
            broadcast();
            onNotify("回收站已清空", "success");
            await loadTrash();
        } catch (error) {
            reportError(error, { source: "notes-trash-empty" });
            onError("清空回收站失败: " + (error instanceof Error ? error.message : "未知错误"));
        }
    }, [api, broadcast, onNotify, onError, loadTrash]);

    /** 归档 / 取回归档：乐观更新走 updateNote，归档后不在「全部」里露面 */
    const toggleArchive = useCallback(
        async (note: Note) => {
            const id = note.id!;
            const cur = notesRef.current.find(n => n.id === id) ?? note;
            await updateNote(id, { archived: !cur.archived });
        },
        [notesRef, updateNote]
    );

    return { trash, loadTrash, restoreTrashed, purgeTrashed, emptyTrash, toggleArchive };
}
