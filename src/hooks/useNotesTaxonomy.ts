// src/hooks/useNotesTaxonomy.ts
// 记事本「文件夹 / 标签」这一域（原 useNotes.ts 的「阶段三收尾」段）。
//
// 左栏第一列要用的三份清单（folders / tags / noteTags）与它们的增删改：
// 全部方法都**可选** —— 老部署 / 老 mock 上没有时退化成「没有文件夹、没有标签」，
// 而不是整个记事本打不开（与回收站同一套降级口径）。
import { useCallback, useEffect, useState } from "react";
import type { NoteFolder, NoteTag } from "../API/http";
import { reportError } from "../utils/errorReporter";
import type { NotesApiLike } from "./useNotes";

/** 文件夹排序：先按 order_num，再按名字（和后端 listFolders 的 ORDER BY 一致） */
function sortFolders(a: NoteFolder, b: NoteFolder): number {
    return (a.order_num ?? 0) - (b.order_num ?? 0) || a.name.localeCompare(b.name);
}
/**
 * 标签排序：按名字（后端 listTags 也是 ORDER BY name）。
 *
 * ⚠️ 两边都兜一层空串：`createTag` 会 `[...prev, tag].sort(sortTags)`，
 * 后端要是回了一条没有 name 的记录（桩接口/老数据都可能），`undefined.localeCompare`
 * 会当场把整个左栏渲染打挂（白屏），比多一个空行严重得多。
 */
function sortTags(a: NoteTag, b: NoteTag): number {
    return (a.name || "").localeCompare(b.name || "");
}

export interface NotesTaxonomyArgs {
    api: NotesApiLike;
    /** SWR 缓存命中时用来铺初值（未命中传 null） */
    swrHit: { folders: NoteFolder[]; tags: NoteTag[]; noteTags: Record<number, number[]> } | null | undefined;
    /** 数据集变更广播（跨标签页） */
    broadcast: () => void;
    /** 文件夹被删后笔记被挪到「未归类」，要整表重拉 */
    reload: () => Promise<unknown>;
    onNotify: (message: string, level?: "success" | "error" | "info") => void;
    onError: (message: string) => void;
}

export function useNotesTaxonomy({ api, swrHit, broadcast, reload, onNotify, onError }: NotesTaxonomyArgs) {
    /** 阶段三收尾：笔记文件夹 / 标签（左栏第一列要用，所以状态放在这里而不是组件里） */
    const [folders, setFolders] = useState<NoteFolder[]>(swrHit?.folders ?? []);
    const [tags, setTags] = useState<NoteTag[]>(swrHit?.tags ?? []);
    /** 笔记 → 标签Id：[noteId]: tagId[] */
    const [noteTags, setNoteTags] = useState<Record<number, number[]>>(swrHit?.noteTags ?? {});

    /**
     * 拉文件夹 + 标签 + 标签关联三份清单。
     *
     * 放在同一个 callback 里、一次 mount 只调一次：这两份是小清单（几十条），
     * 分开两个 effect 会让首屏多两次 setState，没必要。
     *
     * ⚠️ 三条**并发**（2026-10-25）：原来写成 `await folders` → `await tags` →
     * `await noteTags` 的串行，而这三份数据之间没有任何依赖 —— 打开记事本就
     * 白白多付 2 个串行 RTT（自托管链路 1~3 秒/RTT ≈ 多等 2~6 秒）。
     */
    const loadMeta = useCallback(async () => {
        const hasFolders = typeof api.listFolders === "function";
        const hasTags = typeof api.listTags === "function";
        const hasLinks = typeof api.listNoteTags === "function";
        // ⚠️ 用 allSettled 而不是 all：错误语义必须和串行时**完全一致** ——
        // 串行时「tags 挂了」只会把 tags 降级成 []，folders / noteTags 照常落地。
        // 换成 all 的话任一 rejected 会让另外两条**已经拿到**的结果一起被丢掉，
        // 一个坏接口就把整个左栏打空；反过来也不能「全成功才算成功」，那是把
        // 「某个失败」粉饰成「全部成功」。
        const [folderRes, tagRes, linkRes] = await Promise.allSettled([
            hasFolders ? api.listFolders!() : null,
            hasTags ? api.listTags!() : null,
            hasLinks ? api.listNoteTags!() : null,
        ] as const);
        // 老部署 / 老 mock 没有某个方法时**保持原值不动**（SWR 命中时那是有数据的），
        // 不能顺手清成 [] —— 那是把「接口不存在」当成「接口返回了空」。
        if (hasFolders) {
            if (folderRes.status === "fulfilled") {
                setFolders(Array.isArray(folderRes.value) ? folderRes.value : []);
            } else {
                reportError(folderRes.reason, { source: "notes-folders-list" });
                setFolders([]);
            }
        }
        if (hasTags) {
            if (tagRes.status === "fulfilled") {
                setTags(Array.isArray(tagRes.value) ? tagRes.value : []);
            } else {
                reportError(tagRes.reason, { source: "notes-tags-list" });
                setTags([]);
            }
        }
        if (hasLinks) {
            if (linkRes.status === "fulfilled") {
                // 必须是对象（Record）才敢用：null / 数组都可能被后端意外返回，
                // 而下面 `noteTags[noteId]` 的写法对 null 会直接抛。
                const links = linkRes.value;
                setNoteTags(links && typeof links === "object" ? links : {});
            } else {
                reportError(linkRes.reason, { source: "notes-tag-links" });
                setNoteTags({});
            }
        }
    }, [api]);

    // 文件夹 / 标签首屏一起拉：左栏第一列要在记事本打开前就有东西，
    // 挂在首屏这次上，和笔记同一个节奏（不多一次往返）。
    // ⚠️ 这个 effect 必须写在 loadMeta **之后**：依赖一个尚未声明的 callback，
    // 就是 TDZ 报错（Block-scoped variable used before its declaration）。
    useEffect(() => {
        void loadMeta();
    }, [loadMeta]);

    /** 笔记增删后文件夹/标签的计数会变，重拉一次最省事（清单就几十条） */
    const createFolder = useCallback(
        async (name: string, parentId: number | null = null) => {
            if (typeof api.createFolder !== "function") return null;
            try {
                const folder = await api.createFolder(name, parentId);
                broadcast();
                setFolders(prev => [...prev, folder].sort(sortFolders));
                onNotify(`已新建文件夹「${folder.name}」`, "success");
                return folder;
            } catch (error) {
                reportError(error, { source: "note-folder-create" });
                onError("新建文件夹失败: " + (error instanceof Error ? error.message : "未知错误"));
                return null;
            }
        },
        [api, onNotify, onError, broadcast]
    );

    const moveFolder = useCallback(async (id: number, parentId: number | null) => {
        if (!api.updateFolder) return;
        try {
            const folder = await api.updateFolder(id, { parent_id: parentId });
            broadcast();
            if (!folder) throw new Error("文件夹不存在");
            setFolders(prev => prev.map(f => f.id === id ? folder : f));
        } catch (error) {
            onError("移动文件夹失败: " + (error instanceof Error ? error.message : "未知错误"));
        }
    }, [api, onError, broadcast]);

    /**
     * 同级内前后挪一位（inkstone 文件夹菜单里的「向前/向后移动」）。
     *
     * 做法是**和相邻兄弟交换 order_num**，不是简单地给 ±1：
     * order_num 是后端 `COALESCE(MAX(order_num)+1, 0)` 累出来的，同级内可能有空洞、
     * 也可能有重复，直接 ±1 会撞车（两个文件夹 order_num 相同，排序就不稳定了）。
     * 交换则永远自洽。
     *
     * 两条 updateFolder 必须**都成功**才算成功：只成功一条会让两个文件夹的
     * order_num 变成同一个值，界面上顺序就乱了 —— 所以失败时整份回退。
     */
    const reorderFolder = useCallback(
        async (id: number, dir: -1 | 1) => {
            if (typeof api.updateFolder !== "function") return;
            const target = folders.find(f => f.id === id);
            if (!target) return;
            const siblings = folders
                .filter(f => (f.parent_id ?? null) === (target.parent_id ?? null))
                .sort((a, b) => (a.order_num ?? 0) - (b.order_num ?? 0));
            const idx = siblings.findIndex(f => f.id === id);
            const swapWith = siblings[idx + dir];
            // 已经在最前 / 最后：不报错也不动（inkstone 同样是把这一项置灰）
            if (idx < 0 || !swapWith) return;
            // ⚠️ order_num 用**同级索引**而不是存量值：存量可能有重复（两次创建
            // 撞同一个值）或空洞，两个一样的话交换完排序还是乱的 —— 用户报
            // 「向前移动向后移动也没用」的一种正是这个。索引必然不同。
            const aOrder = idx;
            const bOrder = idx + dir;
            const before = folders;
            try {
                const [fa, fb] = await Promise.all([
                    api.updateFolder(id, { order_num: bOrder }),
                    api.updateFolder(swapWith.id!, { order_num: aOrder }),
                ]);
                if (!fa || !fb) throw new Error("排序失败");
                // ⚠️ 必须**重排序**：树的渲染按数组顺序 DFS（sidebarSection 的
                // treeItems 不再按 order_num 排），只换 order_num 不重排数组，
                // 界面上位置纹丝不动 —— 用户报「文件夹向前后实际位置没换」的根因。
                setFolders(prev =>
                    prev
                        .map(f => (f.id === id ? fa : f.id === swapWith.id ? fb : f))
                        .sort(sortFolders)
                );
            } catch (error) {
                reportError(error, { source: "note-folder-reorder" });
                setFolders(before);
                onError(
                    "调整文件夹顺序失败: " +
                        (error instanceof Error ? error.message : "未知错误")
                );
            }
        },
        [api, folders, onError]
    );

    const renameFolder = useCallback(
        async (id: number, name: string) => {
            if (typeof api.updateFolder !== "function") return;
            try {
                const folder = await api.updateFolder(id, { name });
                broadcast();
                if (folder) {
                    setFolders(prev => prev.map(f => (f.id === id ? folder : f)));
                }
            } catch (error) {
                reportError(error, { source: "note-folder-update" });
                onError("重命名文件夹失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [api, onError, broadcast]
    );

    /** 文件夹外观（icon / color）：同 updateFolder 一条路，只改这两字段 */
    const styleFolder = useCallback(
        async (id: number, patch: { icon?: string | null; color?: string | null }) => {
            if (typeof api.updateFolder !== "function") return;
            try {
                const folder = await api.updateFolder(id, patch);
                broadcast();
                if (folder) {
                    setFolders(prev => prev.map(f => (f.id === id ? folder : f)));
                }
            } catch (error) {
                reportError(error, { source: "note-folder-style" });
                onError("设置文件夹外观失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [api, onError, broadcast]
    );

    const removeFolder = useCallback(
        async (id: number) => {
            if (typeof api.deleteFolder !== "function") return;
            const before = folders;
            // 先摘掉，失败再放回去：删文件夹不该让左栏卡在一个已经不存在的项上
            setFolders(prev => prev.filter(f => f.id !== id));
            try {
                const res = await api.deleteFolder(id);
                broadcast();
                if (!res.success) throw new Error("删除失败");
                setFolders(prev => prev.map(f => f.parent_id === id ? { ...f, parent_id: null } : f));
                if (res?.orphaned > 0) {
                    onNotify(`${res.orphaned} 条笔记已移到「未归类」`, "success");
                }
                // 笔记被挪走了，本地那份 notes 里的 folder_id 也跟着失效
                await reload();
            } catch (error) {
                reportError(error, { source: "note-folder-delete" });
                setFolders(before);
                onError("删除文件夹失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [api, onError, onNotify, folders, reload, broadcast]
    );

    const createTag = useCallback(
        async (name: string) => {
            if (typeof api.createTag !== "function") return null;
            try {
                const tag = await api.createTag(name);
                broadcast();
                setTags(prev => [...prev, tag].sort(sortTags));
                onNotify(`已新建标签「${tag.name}」`, "success");
                return tag;
            } catch (error) {
                reportError(error, { source: "note-tag-create" });
                onError("新建标签失败: " + (error instanceof Error ? error.message : "未知错误"));
                return null;
            }
        },
        [api, onNotify, onError, broadcast]
    );

    const renameTag = useCallback(
        async (id: number, name: string) => {
            if (typeof api.updateTag !== "function") return;
            try {
                const tag = await api.updateTag(id, { name });
                broadcast();
                if (tag) setTags(prev => prev.map(t => (t.id === id ? tag : t)));
            } catch (error) {
                reportError(error, { source: "note-tag-update" });
                onError("重命名标签失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [api, onError, broadcast]
    );

    /**
     * 标签颜色（`note_tag.color`）：与文件夹外观同一套路，走 updateTag 落库。
     *
     * 为什么单独一个方法而不是复用 renameTag：它只改 color 一个字段，
     * 传 diff 更清楚；而且后端 RETURNING 会把 count 一起带回来，
     * 左栏那条标签的计数顺便就刷新了（省一次 reload）。
     */
    const styleTag = useCallback(
        async (id: number, color: string | null) => {
            if (typeof api.updateTag !== "function") return;
            try {
                const tag = await api.updateTag(id, { color });
                broadcast();
                if (tag) setTags(prev => prev.map(t => (t.id === id ? tag : t)));
            } catch (error) {
                reportError(error, { source: "note-tag-style" });
                onError("设置标签颜色失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [api, onError, broadcast]
    );

    const removeTag = useCallback(
        async (id: number) => {
            if (typeof api.deleteTag !== "function") return;
            const before = tags;
            const noteTagsBefore = noteTags;
            setTags(prev => prev.filter(t => t.id !== id));
            try {
                await api.deleteTag(id);
                broadcast();
                // ⚠️ 关联表也要一起清：tagCounts 是靠 noteTags 里残留的 tagId 统计的，
                // 只摘标签行的话，那个 id 还留在每条笔记的关联里 —— 一旦之后有标签
                // 复用了同一个 id，计数就会串到别的标签上（后端 deleteTag 已在事务里
                // 清了关联，这里只是让本地视图跟上）。
                setNoteTags(prev => {
                    const next: Record<number, number[]> = {};
                    let changed = false;
                    for (const [noteId, ids] of Object.entries(prev)) {
                        const kept = ids.filter(tagId => tagId !== id);
                        if (kept.length !== ids.length) changed = true;
                        if (kept.length) next[Number(noteId)] = kept;
                    }
                    return changed ? next : prev;
                });
            } catch (error) {
                reportError(error, { source: "note-tag-delete" });
                setTags(before);
                setNoteTags(noteTagsBefore);
                onError("删除标签失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [api, onError, tags, noteTags, broadcast]
    );

    /** 改一条笔记的标签：返回最新清单，让界面能直接替换左栏那一份 */
    const assignTags = useCallback(
        async (noteId: number, tagIds: number[]) => {
            if (typeof api.setNoteTags !== "function") return null;
            try {
                const list = await api.setNoteTags(noteId, tagIds);
                broadcast();
                setTags(Array.isArray(list) ? list : []);
                // 关联表也本地更新一份：否则左栏那个「待办 2」还是旧数字，
                // 得等下一次首屏才对得上
                setNoteTags(prev => {
                    const next = { ...prev };
                    if (tagIds.length === 0) delete next[noteId];
                    else next[noteId] = [...tagIds];
                    return next;
                });
                return list;
            } catch (error) {
                reportError(error, { source: "note-tag-assign" });
                onError("保存标签失败: " + (error instanceof Error ? error.message : "未知错误"));
                return null;
            }
        },
        [api, onError, broadcast]
    );


    return {
        folders,
        tags,
        noteTags,
        setTags,
        setNoteTags,
        loadMeta,
        createFolder,
        moveFolder,
        reorderFolder,
        renameFolder,
        styleFolder,
        removeFolder,
        createTag,
        renameTag,
        styleTag,
        removeTag,
        assignTags,
    };
}
