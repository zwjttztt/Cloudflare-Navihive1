// src/hooks/useNotes.ts
// 记事本这个域的状态与请求：从 App.tsx 抽出来，和 useSiteCreator 同一分工 ——
// 这里只管「拿到列表 / 增删改 / 提示」，不碰渲染。
//
// 一个刻意的取舍：**乐观更新 + 失败回滚**，而不是等服务端回来再改界面。
// 记事本是「想到就写」的场景，保存要是有 200ms 的延迟，手感会立刻变差；
// 而失败时回滚到旧值 + 提示，代价远小于「每敲一个字都等一下」。
import { useCallback, useEffect, useRef, useState } from "react";
import { useNotesTrash } from "./useNotesTrash";
import { useNotesRevisions } from "./useNotesRevisions";
import { useNotesTaxonomy } from "./useNotesTaxonomy";
import { readActiveAccount } from "../utils/accountScope";
import type {
    Note,
    NoteAttachment,
    NoteFolder,
    NoteRevision,
    NoteSearchResult,
    NoteTag,
    NotesChangesResult,
    NotesImportPayload,
    WebDavResult,
} from "../API/http";
import type { NoteBatchDeleteResult, WebDavErrorCode } from "../API/types";
import { reportError } from "../utils/errorReporter";
import { isNoteConflict } from "../utils/noteConflict";
import {
    loadNotesSyncCursor,
    loadNotesSyncPrefs,
    saveNotesSyncCursor,
} from "../utils/notesSync";
import type { NotifySeverity } from "./useNotify";

/**
 * 记事本列表的模块级 SWR 缓存（2026-10-17）。
 *
 * 为什么放模块级：NotesOverlay 是「关掉即卸载」的，组件级状态活不过一次关闭；
 * 模块级缓存跨挂载存活，第二次打开记事本时先把上次的列表渲染出来（0 等待），
 * 挂载后的 reload() 照常在后台校准 —— 语义仍是「每次都向服务端对表」，
 * 只是「先给看旧的、再换成新的」，不再让用户干等 1 个 RTT。
 *
 * ⚠️ 按账号分桶（readActiveAccount()）：切账号不会串数据。只在内存里、
 * 不进 localStorage —— 刷新页面后自然失效，不为低频场景增加复杂度。
 */
interface NotesSwrEntry {
    notes: Note[];
    folders: NoteFolder[];
    tags: NoteTag[];
    noteTags: Record<number, number[]>;
    /** 缓存列表当时走的摘要档（?fields=list），下次打开直接沿用 */
    summary: boolean;
}
const notesSwrCache = new Map<string, NotesSwrEntry>();

/** 测试用：清空 SWR 缓存（跨用例隔离；登录/登出不需要调 —— 按账号分桶已隔离） */
export function clearNotesSwrCache(): void {
    notesSwrCache.clear();
}

/** 回收站里的一条（阶段三：只把 kind='note' 的拎出来给记事本用） */
export interface TrashedNote {
    /** recycle_bin.id —— 还原 / 彻底删除都用它，不是 notes.id */
    recycleId: number;
    title: string;
    /** 删除时间（毫秒时间戳） */
    deletedAt: number;
}

/** 本域用到的后端方法，单测里可以塞假实现 */
export type NotesApiLike = {
    listNotes(opts?: { summary?: boolean }): Promise<Note[]>;
    /** 笔记总数（2026-10-17 性能排查）。可选：老部署没有 notes/count。
     *  ⚠️ useNotes 里已经不再用它探摘要阈值了（摘要现在是默认档，见 summaryRef），
     *  但老部署的 api 对象确实可能没有这个方法，所以保持可选。 */
    countNotes?(): Promise<number>;
    getNote(id: number): Promise<Note | null>;
    createNote(draft: Partial<Note>): Promise<Note>;
    updateNote(id: number, patch: Partial<Note>): Promise<Note | null>;
    deleteNote(id: number): Promise<{ success: boolean; recycleId?: number }>;
    /** 批量删除（2026-11）：一次请求 + 一个事务，返回成功项与未删项。
     *  ⚠️ 可选：老部署 / 老 mock 没有 notes/batch-delete 时退化成逐条 deleteNote。 */
    deleteNotes?(ids: number[]): Promise<NoteBatchDeleteResult>;
    // 阶段三：回收站。⚠️ 这几个是**可选**的 —— 老 mock / 老调用方没实现时，
    // 记事本要能优雅降级成「回收站视图不可用」，而不是整个页面崩。
    getRecycleBin?(scope?: "nav" | "note"): Promise<{
        items?: Array<{ id: number; kind: "site" | "group" | "note"; name: string; deletedAt: number }>;
    }>;
    restoreRecycleItem?(id: number): Promise<{ success: boolean }>;
    purgeRecycleItem?(id: number): Promise<{ success: boolean }>;
    emptyRecycleBin?(scope?: "nav" | "note"): Promise<{ success: boolean }>;
    // ---------- 阶段三收尾：文件夹 / 标签 ----------
    // 同样全部可选：老部署 / 老 mock 上没这几个方法时，界面退化成「没有文件夹、没有标签」，
    // 而不是整个记事本打不开。
    listFolders?(): Promise<NoteFolder[]>;
    createFolder?(name: string, parentId?: number | null): Promise<NoteFolder>;
    updateFolder?(id: number, patch: Partial<NoteFolder>): Promise<NoteFolder | null>;
    deleteFolder?(id: number): Promise<{ success: boolean; orphaned: number }>;
    listTags?(): Promise<NoteTag[]>;
    createTag?(name: string, color?: string | null): Promise<NoteTag>;
    updateTag?(id: number, patch: Partial<NoteTag>): Promise<NoteTag | null>;
    deleteTag?(id: number): Promise<{ success: boolean }>;
    setNoteTags?(noteId: number, tagIds: number[]): Promise<NoteTag[]>;
    /** 全量标签关联：{ [noteId]: tagId[] } */
    listNoteTags?(): Promise<Record<number, number[]>>;
    /** 版本历史：列表 / 取全文 / 恢复 */
    listNoteRevisions?(noteId: number): Promise<NoteRevision[]>;
    getNoteRevision?(noteId: number, revisionId: number): Promise<NoteRevision | null>;
    restoreNoteRevision?(noteId: number, revisionId: number): Promise<Note | null>;
    /** 服务端全文检索（2026-10-09）。可选：老部署没有 notes/search 时前端退回本地搜 */
    notesSearch?(query: string, limit?: number): Promise<NoteSearchResult>;

    // ---------- 图片附件（2026-07）----------
    // 同样**可选**：后端没配存储（R2 / KV 都没绑）时这个方法不存在，
    // 界面退化成「上传图片不可用」并置灰，而不是整个记事本打不开。
    uploadAttachment?(
        file: File,
        noteId?: number | null
    ): Promise<{ id: string; url: string; filename: string; mime: string; size: number }>;
    listAttachments?(): Promise<NoteAttachment[]>;
    deleteAttachment?(id: string): Promise<{ ok: boolean }>;
    /** 设置→数据→维护：清理未引用附件（2026-10-08）。可选：老部署没有 */
    pruneAttachments?(): Promise<{ removed: number; freedBytes: number }>;
    /** 附件重命名（2026-10-19）：只改 filename，id 不变，正文链接不失效 */
    renameAttachment?(
        id: string,
        filename: string
    ): Promise<{ id: string; filename: string; updatedNotes: number }>;
    /** 原地改写 txt / json 附件内容（2026-10-19 预览弹窗的编辑） */
    updateAttachmentContent?(
        id: string,
        text: string
    ): Promise<{ id: string; size: number; mime: string }>;

    // ---------- 记事本备份（2026-10-09 照 inkstone 的 BackupSettings）----------
    // 同样**可选**：老部署没有 notesBackup 端点 / 配置读写时，设置→备份页自动降级。
    notesBackupTest?(): Promise<WebDavResult>;
    notesBackupUpload?(): Promise<WebDavResult<{ filename: string; size: number }>>;
    /** 列出网盘备份目录里的笔记备份文件（2026-10-09，备份闭环的「取回」一半）。
     *  ⚠️ 返回顶层 `files`：`request()` 不包 data 层。 */
    notesBackupListRemote?(): Promise<{
        success: boolean;
        message?: string;
        code?: WebDavErrorCode;
        files?: { name: string; size: number; lastModified: string }[];
    }>;
    /** 下载一份网盘备份并解密（加密备份要口令）。⚠️ 返回顶层 `payload`；ZIP 备份回顶层 `zipBase64`。 */
    notesBackupDownload?(
        filename: string,
        password?: string
    ): Promise<{
        success: boolean;
        code?: WebDavErrorCode;
        message?: string;
        payload?: NotesImportPayload;
        zipBase64?: string;
    }>;
    /** 删除网盘上的一份记事本备份（2026-10-10，最近备份的删除按钮）。可选：老部署没有 */
    notesBackupDeleteRemote?(filename: string): Promise<WebDavResult>;
    /** 备份页的配置读写（notesBackup.* 是账号私有配置，与导航页 webdav.* 同一机制） */
    getConfig?(key: string): Promise<string | null>;
    setConfig?(key: string, value: string): Promise<boolean>;
    /** 跨设备变更轮询（2026-10-11）。可选：老部署没有 notes/changes 时不轮询。
     *  `fingerprint`（2026-10-28）：上一轮的快照指纹，服务端据此跳过重复快照。
     *  ⚠️ 第二个参数是可选的：只实现 `(since)` 的老 mock / 老后端照样能赋值，行为退化成全量轮询。 */
    notesChanges?(since?: string, fingerprint?: string): Promise<NotesChangesResult>;
};

type UseNotesParams = {
    api: NotesApiLike;
    onError: (message: string) => void;
    onNotify: (message: string, level?: NotifySeverity) => void;
    /**
     * 乐观并发冲突（2026-10-09）：保存时服务端回 409（这条笔记在别处被改过）。
     * 上层据此弹框让用户选「用我的覆盖 / 重新加载」；不传就退化成普通的保存失败提示。
     */
    onNoteConflict?: (
        current: Note,
        retry: () => Promise<void>
    ) => Promise<void>;
    /** 首轮轮询延迟（毫秒），默认 5 秒 —— 测试注入小值用 */
    firstDelayMs?: number;
    /**
     * 轮询间隔 override（毫秒）。不传按用户配置（loadNotesSyncPrefs，最小 30s）。
     * 只为测试注入小值：生产路径永远走 prefs，别传这个。
     */
    pollIntervalMs?: number;
};

export function useNotes({ api, onError, onNotify, onNoteConflict, firstDelayMs = 5_000, pollIntervalMs }: UseNotesParams) {
    const broadcastRef = useRef<BroadcastChannel | null>(null);
    const [externalChange, setExternalChange] = useState(false);
    useEffect(() => {
        if (typeof BroadcastChannel === "undefined") return;
        const channel = new BroadcastChannel(`navihive-notes-changed:${readActiveAccount() ?? "anon"}`);
        broadcastRef.current = channel;
        channel.onmessage = event => {
            // MessageEvent.data 是 any：只读约定字段 type（见 notesSync 广播处）
            const data = event.data as { type?: string } | null;
            if (data?.type === "changed") { setExternalChange(true); onNotify("其他标签页的笔记已更新，请刷新列表后继续编辑", "info"); }
            if (data?.type === "sync-heartbeat") { lastHeartbeatRef.current = Date.now(); }
        };
        return () => { channel.close(); broadcastRef.current = null; };
    }, [onNotify]);

    /**
     * 跨设备变更轮询（2026-10-11，阶段 5）。
     *
     * 口径（重要，别「顺手升级」）：
     *   - 只做「发现变更 → reload() 整表重拉」，**绝不自动改编辑器里的草稿**；
     *     真正的并发保存冲突仍由 rev 守卫（409 + 冲突弹框）兜底。
     *   - 同一账号开多个标签页时只有「主标签」发请求：靠频道上的
     *     sync-heartbeat 判活，主标签关闭后其余标签自然接管。短暂的双发无害
     *     （轮询是幂等读），不做复杂的选举。
     *   - 首次轮询只初始化游标，不报变更 —— 否则每次打开记事本都会白刷一次。
     *   - 页面隐藏时跳过（省 D1 读配额）；回前台后的下一轮自然补上。
     *   - notesChanges 不存在（老部署）时整个 effect 直接退化为空转。
     */
    useEffect(() => {
        if (typeof api.notesChanges !== "function") return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tabId =
            typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());
        const tick = async () => {
            if (stopped) return;
            const prefs = loadNotesSyncPrefs();
            // pollIntervalMs 是测试注入的 override；生产路径永远走 prefs
            const intervalMs = pollIntervalMs ?? Math.max(30, prefs.intervalSec) * 1000;
            try {
                const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
                if (prefs.enabled && !hidden) {
                    // 主标签判活：最近 intervalMs*1.5 内有其它标签的心跳就让位
                    const isLeader = Date.now() - lastHeartbeatRef.current >= intervalMs * 1.5;
                    if (isLeader) {
                        broadcastRef.current?.postMessage({ type: "sync-heartbeat", tabId });
                        const since = loadNotesSyncCursor();
                        // 带上上一轮拿到的快照指纹：服务端发现快照没变就只回
                        // `{unchanged:true}`，不再把文件夹/标签/标签关联整份倒一遍
                        // （2026-10-28）。老后端会忽略这个参数、照旧回全量，不影响。
                        const r = await api.notesChanges!(since || undefined, lastSyncFingerprintRef.current ?? undefined);
                        if (r?.success && r.now && !stopped) {
                            // ⚠️ 指纹要先落下来再判变更：下一轮就靠它。
                            // 服务端没回指纹（老后端）时保持 null —— 那样下一轮仍然传 undefined，
                            // 永远走全量分支，行为与改造前完全一致。
                            if (typeof r.fingerprint === "string" && r.fingerprint.length > 0) {
                                lastSyncFingerprintRef.current = r.fingerprint;
                            }
                            // unchanged = 服务端明确说「快照与上一轮相同」，此时
                            // folders/tags/noteTags 是**空数组而不是真的空了**，
                            // 绝不能拿它去更新形状基线（否则下一轮会把「空 → 满」当成结构性变更，
                            // 每个账号每隔一轮就白刷一次列表）。
                            const unchanged = r.unchanged === true;
                            let structural = false;
                            if (!unchanged) {
                                const shape = JSON.stringify([r.folders, r.tags, r.noteTags]);
                                structural =
                                    lastSyncShapeRef.current !== null &&
                                    shape !== lastSyncShapeRef.current;
                                lastSyncShapeRef.current = shape;
                            }
                            // since 为空 = 首次轮询，只建立基线不触发刷新
                            const shouldReload = Boolean(since) && (r.notesChanged > 0 || structural);
                            saveNotesSyncCursor(r.now);
                            if (shouldReload) {
                                // 本设备已知 rev 快照（2026-10-18 修「每次打开笔记都弹
                                // 『在其他设备被修改』」）：本设备自己保存也会推 updated_at，
                                // 下一轮轮询照样命中窗口 —— 不区分的话，自己刚保存的笔记
                                // 会被当成「其他设备改的」。保存成功时 revById 里记的就是
                                // 服务端新 rev，reload 后 seedRevs 铺的也是同一份 ——
                                // 两边相等 = 本设备已同步的写入；rev 真的变了的才是外部变更。
                                const knownRevs = new Map(revById.current);
                                // 外部删除感知：notesChanged 含墓碑计数，但 changedNoteIds
                                // 只回「改过的」——别的设备删了笔记时它可能为空。用本地
                                // 列表对比：reload 前有、reload 后没了的 id = 外部删除。
                                const idsBefore = new Set(
                                    notesRef.current
                                        .map(n => n.id)
                                        .filter((id): id is number => typeof id === "number")
                                );
                                const nextList = await reloadForSyncRef.current();
                                if (!stopped) {
                                    const idsAfter = new Set(
                                        (nextList ?? [])
                                            .map(n => n.id)
                                            .filter((id): id is number => typeof id === "number")
                                    );
                                    let externallyDeleted = false;
                                    for (const id of idsBefore) {
                                        if (!idsAfter.has(id)) {
                                            externallyDeleted = true;
                                            break;
                                        }
                                    }
                                    const externalIds = (r.changedNoteIds ?? []).filter(id => {
                                        const known = knownRevs.get(id);
                                        const latest = revById.current.get(id);
                                        if (typeof known !== "number" || typeof latest !== "number") return true;
                                        return latest !== known;
                                    });
                                    setLastSyncChangedIds(externalIds);
                                    if (structural || externallyDeleted || externalIds.length > 0) {
                                        onNotify("其他设备的笔记更新已同步到列表", "info");
                                        broadcastRef.current?.postMessage({ type: "changed" });
                                    }
                                }
                            } else {
                                // 每轮都刷新：无变更时清空，避免旧 ids 让上层提示反复触发
                                setLastSyncChangedIds([]);
                            }
                        }
                    }
                }
            } catch (error) {
                // 轮询失败静默：下一轮再试。连续失败也不 toast —— 断网时每分钟弹一次没人受得了
                reportError(error, { source: "notes-sync-poll" });
            }
            if (!stopped) timer = setTimeout(() => { void tick(); }, intervalMs);
        };
        timer = setTimeout(() => { void tick(); }, firstDelayMs);
        return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
        };
    }, [api, onNotify, firstDelayMs, pollIntervalMs]);
    const swrKey = String(readActiveAccount() ?? "anon");
    const swrHit = notesSwrCache.get(swrKey);
    const [notes, setNotes] = useState<Note[]>(swrHit?.notes ?? []);
    const [loaded, setLoaded] = useState(Boolean(swrHit));
    /**
     * 首拉「有没有出结果」（成功或失败都算出结果）—— 列表侧拿它渲染骨架屏。
     *
     * ⚠️ 为什么不直接用 `!loaded`：失败那条路不置 `loaded`（见 reload 的 catch，
     * 一旦置了就会把空列表写进 SWR 缓存，把好数据顶掉），于是失败时
     * `loaded` 永远是 false —— 骨架屏会一直转下去，用户看到的是「卡住」而不是
     * 「没数据」。所以单独记一个「首轮已结束」，它只在**真的拿不到任何数据**
     * 时才是 false。
     */
    const [firstLoadSettled, setFirstLoadSettled] = useState(Boolean(swrHit));
    /**
     * 最近一轮轮询发现的「被其他设备改过的笔记 id」（新的在前，最多 50）。
     * 上层（NotesPage）用它判断「当前打开的这篇是否被改」，给针对性提示。
     */
    const [lastSyncChangedIds, setLastSyncChangedIds] = useState<number[]>([]);
    /**
     * 跨设备轮询的「主标签」判活：最近一次收到其它标签心跳的时间。
     * 放 ref 不放 state —— 它每轮都在变，进 state 会无谓地重渲染整棵树。
     */
    const lastHeartbeatRef = useRef(0);
    /** 上一轮轮询的文件夹/标签快照（JSON 字符串），用来发现结构性变更 */
    const lastSyncShapeRef = useRef<string | null>(null);
    /**
     * 上一轮轮询拿到的**快照指纹**（2026-10-28）。
     *
     * 每轮把它原样带回去，服务端因此能判断「快照变了没有」：没变就只回
     * `{unchanged:true}`，省掉文件夹/标签/标签关联那几十 KB 的死数据，
     * 客户端也省掉一次 `JSON.stringify` 比对。
     *
     * 放 ref（不是 state）：它每轮都变，进 state 会让整棵树重渲染一遍，
     * 而除了「下一轮带回去」没有任何地方要读它。
     * 不持久化：刷新/重开记事本后第一次轮询重新取一份全量 —— 正好是基线的重建时机。
     */
    const lastSyncFingerprintRef = useRef<string | null>(null);
    // 阶段三的 trash 状态已随回收站域搬进 hooks/useNotesTrash.ts（2026-12）。
    // 阶段三收尾的 folders / tags / noteTags 状态已随该域搬进 hooks/useNotesTaxonomy.ts（2026-12）。

    /**
     * 每条笔记**最新已知的版本号**（rev）。
     *
     * ⚠️ 为什么不能只读 notes 里的 rev：React 的状态更新要等渲染 + effect 才落进
     * notesRef，而排队的下一笔写入在**同一轮微任务**里就开跑了（上一笔的网络请求
     * 一 resolve，`.then` 立刻执行）。等它跑的时候 notesRef 里还是旧 rev ——
     * 排队就白排了，第二笔照样带着旧版本号发出去。
     * 所以服务端一回就把新 rev 记在这里，下一笔**同步**就能读到。
     */
    const revById = useRef(new Map<number, number>());
    /**
     * 列表是否走摘要（?fields=list）。**现在永远是 true**：摘要就是默认档，
     * 正文只回开头 NOTE_SUMMARY_CHARS=200 字 + content_truncated 标记。
     *
     * 历史脉络：这里曾经挂过一个 SUMMARY_LIST_THRESHOLD 阈值开关（首拉前先探
     * countNotes，条数超过 200 才敢开摘要），因为列表的 content 一度被五条路径
     * 当「全文」用 —— 本地模糊搜索的检索串、`[[` 补全的预览、附件「引用 N 次」
     * 的正文扫描、设置→数据的总字数、反查/出链。那五条现在都改成「按需补全」：
     * 单条走 ensureFullNote，要看全量的走 loadFullNotes，阈值因此不再需要。
     *
     * ⚠️ 别再退回「首拉全文」：笔记上万条时首屏要多拖几 MB，而用户往往只点开
     * 其中一两条。摘要 + 按需补全才是省流量的正解。
     * 这个 ref 仍兼作 SWR 缓存里的 summary 字段（命中缓存时沿用那一档）。
     */
    const summaryRef = useRef(swrHit?.summary ?? false);
    // mount effect 只在挂载时铺一次底账，用 ref 读 swrHit 而不把它列进 deps
    const swrHitRef = useRef(swrHit);
    swrHitRef.current = swrHit;

/** 拉列表 / 重建状态时把 rev 的底账重铺一遍 */
    const seedRevs = useCallback((list: Note[]) => {
        const map = new Map<number, number>();
        for (const item of list) {
            if (typeof item.id === "number" && typeof item.rev === "number") map.set(item.id, item.rev);
        }
        revById.current = map;
    }, []);

    // SWR 命中时先把缓存列表的 rev 底账铺好：用户可能在 mount 的 reload 完成前
    // 就开始编辑，没有底账的话第一笔保存拿不到 rev（走 baseRev=快照的旧路径）。
    // 必须在声明顺序上早于 mount-reload 那个 effect：先铺底账、再后台校准。
    useEffect(() => {
        const hit = swrHitRef.current;
        if (hit) seedRevs(hit.notes);
        // 只在挂载时铺一次；之后由 reload / 写入回填维护
    }, [seedRevs]);

    const reload = useCallback(async () => {
        try {
            // 摘要永远是默认档（见上面 summaryRef 的说明）：列表只回正文开头，
            // 需要全文的地方各自走 ensureFullNote（单条）/ loadFullNotes（全量）补。
            const list = await api.listNotes({ summary: true });
            const next = Array.isArray(list) ? list : [];
            summaryRef.current = true;
            seedRevs(next);
            setNotes(next);
            setLoaded(true);
            setFirstLoadSettled(true);
            setExternalChange(false);
            // 返回新列表：轮询用它做「外部删除」感知（reload 原有调用方都不用返回值，无破坏）
            return next;
        } catch (error) {
            reportError(error, { source: "notes-list" });
            // 失败也算「首轮有结果了」：不然列表的骨架屏会一直转（见 firstLoadSettled）。
            // ⚠️ 这里**不能**置 loaded —— loaded 是 SWR 回写缓存的闸门，置了会把
            // 空列表当成有效数据缓存掉，把上一次的好数据顶掉。
            setFirstLoadSettled(true);
            // SWR 命中时列表已经可见（旧数据），「加载失败」的提示反而误导 ——
            // 后续轮询 / 手动刷新会再试。只有真的一无所有时才弹。
            if (notesRef.current.length === 0) {
                onError("加载记事本失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        }
    }, [api, onError, seedRevs]);

    /**
     * 摘要模式下补全文：列表里那条只有开头 200 字，点开前必须换成真的正文。
     * 未截断时直接返回本地那份（不发请求）。
     */
    const ensureFullNote = useCallback(
        async (id: number): Promise<Note | null> => {
            const current = notesRef.current.find(n => n.id === id);
            if (!current) return null;
            if (!current.content_truncated) return current;
            try {
                const full = await api.getNote(id);
                if (full) {
                    setNotes(prev => prev.map(n => (n.id === id ? full : n)));
                    if (typeof full.rev === "number") revById.current.set(id, full.rev);
                    return full;
                }
            } catch (error) {
                reportError(error, { source: "note-full" });
                onError("加载笔记正文失败，请重试");
            }
            return current;
        },
        [api, onError]
    );

    /**
     * 一次把所有「摘要态」的笔记补成全文，返回补全后的完整列表。
     *
     * 给「要看全量正文」的功能用：整库导出（JSON / ZIP）、反向链接与关系图、总字数兜底。
     * 未截断的笔记一条请求都不发；并发 6 路，几百篇也不会把浏览器连接池打满。
     * 补完顺手把结果写回 notes 状态 —— 之后这些笔记在列表里就是全文了，不必再补第二次。
     */
    const loadFullNotes = useCallback(async (): Promise<Note[]> => {
        const current = notesRef.current;
        const pending = current.filter(n => n.content_truncated && typeof n.id === "number");
        if (pending.length === 0) return current;
        const hydrated = new Map<number, Note>();
        const queue = [...pending];
        const lane = async () => {
            for (;;) {
                const item = queue.shift();
                if (!item || typeof item.id !== "number") return;
                try {
                    const full = await api.getNote(item.id);
                    if (full) hydrated.set(item.id, full);
                } catch (error) {
                    reportError(error, { source: "note-full-all" });
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(6, pending.length) }, lane));
        if (hydrated.size === 0) return current;
        const next = current.map(n =>
            typeof n.id === "number" ? hydrated.get(n.id) ?? n : n
        );
        for (const n of next) {
            if (typeof n.id === "number" && typeof n.rev === "number") revById.current.set(n.id, n.rev);
        }
        setNotes(next);
        return next;
    }, [api]);

    /** 数据集级变更广播（跨标签页）：常规 CRUD 成功后都要喊一声 */
    const broadcastChange = useCallback(() => {
        broadcastRef.current?.postMessage({ type: "changed" });
    }, []);

    /** 把一条笔记的最新快照替换进列表（版本恢复后用） */
    const replaceNote = useCallback((id: number, note: Note) => {
        setNotes(prev => prev.map(n => (n.id === id ? note : n)));
    }, []);

    // ---------- 阶段三收尾：文件夹 / 标签 ----------
    // 这一域（三份清单 + 增删改 + 首拉 effect）整体搬进 hooks/useNotesTaxonomy.ts（2026-12）。
    // 它要持有 folders/tags/noteTags 三个 state（SWR 缓存回写与 createNote/runUpdate 的
    // 标签刷新仍用这里的 setTags/setNoteTags），所以调用点在 swrHit 之后、reload 之前。
    const taxonomy = useNotesTaxonomy({
        api,
        swrHit,
        broadcast: broadcastChange,
        reload,
        onNotify,
        onError,
    });
    const {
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
    } = taxonomy;

    // 首屏拉一次：笔记条数要显示在顶栏按钮上，不能等用户点开面板才加载
    useEffect(() => {
        void reload();
    }, [reload]);

    /** 轮询 effect 里用 ref 读 reload，避免把整条 useNotes 依赖链拖进轮询的依赖数组 */
    const reloadForSyncRef = useRef<() => Promise<Note[] | undefined>>(reload);
    useEffect(() => {
        reloadForSyncRef.current = reload;
    }, [reload]);

    const createNote = useCallback(
        async (draft: Partial<Note> = {}) => {
            try {
                const created = await api.createNote(draft);
                broadcastRef.current?.postMessage({ type: "changed" });
                setNotes(prev => [...prev, created]);
                if (draft.content && api.listTags && api.listNoteTags) {
                    try {
                        const [nextTags, nextLinks] = await Promise.all([api.listTags(), api.listNoteTags()]);
                        setTags(nextTags); setNoteTags(nextLinks);
                    } catch (error) {
                        reportError(error, { source: "notes-tags-refresh" });
                        onError("笔记已创建，但标签刷新失败，请重新打开记事本");
                    }
                }
                return created;
            } catch (error) {
                reportError(error, { source: "note-create" });
                onError("新建笔记失败: " + (error instanceof Error ? error.message : "未知错误"));
                return null;
            }
        },
        [api, onError, setTags, setNoteTags]
    );

    /**
     * 最新的 notes。排队中的那笔写入必须**真正执行时**再读它，
     * 不能拿调用那一刻的快照 —— 快照里的 rev 是上一次保存的版本号，
     * 拿它去保存就会被并发守卫当成「别处改过」（见下面的 writeQueue）。
     */
    const notesRef = useRef(notes);
    useEffect(() => {
        notesRef.current = notes;
    }, [notes]);

    /**
     * SWR 缓存回写：任何一轮真实数据落地后（reload / 乐观更新 / 增删），
     * 把当前状态镜像进缓存。放 effect 而不是塞进 reload —— reload 拿不到
     * folders/tags 的最新值，而乐观更新后的列表同样值得缓存。
     * loaded 为 false 时绝不写（不把「还没拿到过服务端数据」的空态当缓存）。
     */
    useEffect(() => {
        if (!loaded) return;
        notesSwrCache.set(swrKey, {
            notes,
            folders,
            tags,
            noteTags,
            summary: summaryRef.current,
        });
    }, [loaded, notes, folders, tags, noteTags, swrKey]);

    /**
     * 同一条笔记的写入队列：noteId → 「上一笔写完」的 promise。
     *
     * ⚠️ 没有它的时候，「连点两下置顶」会稳定弹出冲突框：
     * 第二下点击发生在第一笔保存的**请求还在路上**时，`before.rev` 读到的还是
     * 上一次的版本号，于是带着同一个 rev 又发一笔 —— 服务端第一笔已经把 rev
     * +1，第二笔命中 `AND rev = 旧值` 一条都改不到，回 409 → 弹「别处被修改过」。
     * 那个框本意是防**别的设备/标签页**抢写，结果自己把自己撞下去了。
     *
     * 排队之后：第二笔等第一笔**落地、并把响应里新的 rev 回填进 notes** 之后才开始，
     * 带的是新版本号，不会误判；真有别处抢写时才弹框。
     */
    const writeQueue = useRef(new Map<number, Promise<void>>());

    /**
     * runUpdate 与 updateNote 之间是**互相引用**：
     *   · updateNote 的实现是「排进写队列后再调 runUpdate」；
     *   · runUpdate 的冲突覆盖路径又要调 updateNote（走同一套队列，不能绕开 ——
     *     绕开就等于和排队中的那一笔并发写同一条笔记，冲突框会立刻再弹一次）。
     *
     * 把它俩塞进彼此的依赖数组就是循环依赖：任一身份变化都会让另一条 useCallback
     * 重建，整条链每次渲染都变，下游 useMemo/useEffect 跟着全量重算。
     * 所以用 ref 持有最新一版 —— 与同文件 reloadForSyncRef 同一手法。
     *
     * `ensureFullNote` 不需要 ref：它定义在 runUpdate 之前，直接列进依赖即可。
     */
    const updateNoteRef = useRef<
        ((id: number, patch: Partial<Note>, opts?: { force?: boolean }) => Promise<boolean>) | null
    >(null);

    /** 乐观更新：先把界面上改掉，失败再回滚到旧值并提示 */
    const runUpdate = useCallback(
        async (id: number, patch: Partial<Note>, opts: { force?: boolean } = {}): Promise<boolean> => {
            const before = notesRef.current.find(n => n.id === id);
            if (!before) return false;
            // ⚠️ 摘要模式的安全闸：正文还是「开头 200 字」就写回库，等于把笔记砍成一段。
            // 宁可先取全文、让用户再保存一次，也绝不允许截断内容落库。
            if (patch.content !== undefined && before.content_truncated) {
                const full = await ensureFullNote(id);
                if (!full || full.content_truncated) {
                    onError("笔记正文还没加载完整，已重新获取，请再保存一次");
                    return false;
                }
            }
            setNotes(prev => prev.map(n => (n.id === id ? { ...n, ...patch } : n)));
            try {
                // 乐观并发：带上「我改的是哪一版」（force = 用户已确认要覆盖，不校验）
                // ⚠️ rev 以 revById 为准（上一笔保存刚记下的），notesRef 里的可能还没刷新
                const known = revById.current.get(id);
                const baseRev = typeof known === "number" ? known : before.rev;
                const withRev =
                    !opts.force && typeof baseRev === "number"
                        ? { ...patch, rev: baseRev }
                        : patch;
                const saved = await api.updateNote(id, withRev);
                if (saved) {
                    broadcastRef.current?.postMessage({ type: "changed" });
                    // 服务端给的新版本号**立刻**记账，下一笔排队写入就能带上它
                    if (typeof saved.rev === "number") revById.current.set(id, saved.rev);
                    else revById.current.delete(id);
                    setNotes(prev => prev.map(n => (n.id === id ? saved : n)));
                    if (patch.content !== undefined && api.listTags && api.listNoteTags) {
                        try {
                            const [nextTags, nextLinks] = await Promise.all([api.listTags(), api.listNoteTags()]);
                            setTags(nextTags); setNoteTags(nextLinks);
                        } catch (error) {
                            // 保存已成功，元数据读取失败不能把正文回滚成旧版本。
                            reportError(error, { source: "notes-tags-refresh" });
                            onError("笔记已保存，但标签刷新失败，请重新打开记事本");
                        }
                    }
                } else {
                    throw new Error("笔记不存在或保存失败");
                }
            } catch (error) {
                // 乐观并发冲突：不是「保存失败」，是「要先问用户一句」。
                // 交给上层弹框（覆盖 / 重新加载）；上层没接就退化成老的错误提示。
                if (isNoteConflict(error) && onNoteConflict) {
                    setNotes(prev => prev.map(n => (n.id === id ? before : n)));
                    await onNoteConflict(
                        error.note ?? before,
                        async () => {
                            // 走 updateNote（队列）而不是直接 runUpdate：
                            // 覆盖也要排在已经排队的那几笔后面，否则同一瞬间两条并发写。
                            await updateNoteRef.current?.(id, patch, { force: true });
                        }
                    );
                    return false;
                }
                reportError(error, { source: "note-update" });
                setNotes(prev => prev.map(n => (n.id === id ? before : n)));
                onError("保存笔记失败: " + (error instanceof Error ? error.message : "未知错误"));
                return false;
            }
            return true;
        },
        // ensureFullNote 必须列进来：它依赖 [api, onError]，身份会变。
        // 不列的话 runUpdate 会一直捕获首次渲染那份 —— 而它内部读的是 notesRef，
        // 短期内看不出问题，一旦它的实现改动（比如开始读别的状态）就是过期闭包。
        // updateNote 用 ref（见上面的说明，直接列会形成循环依赖）。
        [api, ensureFullNote, onError, onNoteConflict, setTags, setNoteTags]
    );

    /**
     * 对外那一个 updateNote：**同一条笔记的写入串行化**。
     * 新来的一笔排到上一笔后面，且真正轮到它时才去读 rev（见 notesRef 的说明）。
     * 返回的是这一笔自己的结果（不是队列的），调用方语义不变。
     */
    const updateNote = useCallback(
        (id: number, patch: Partial<Note>, opts: { force?: boolean } = {}): Promise<boolean> => {
            const queue = writeQueue.current;
            const prev = queue.get(id) ?? Promise.resolve();
            const run = prev.then(() => runUpdate(id, patch, opts));
            // 队列里存的是「吞掉结果」的尾巴：任何一笔失败都不能让后续的写入
            // 永远卡在 rejected 的 promise 上（那会变成「保存彻底不动了」）。
            const tail = run.then(
                () => undefined,
                () => undefined
            );
            queue.set(id, tail);
            void tail.then(() => {
                if (queue.get(id) === tail) queue.delete(id);
            });
            return run;
        },
        [runUpdate]
    );

    // updateNote 每次随 runUpdate 重建时更新 ref —— runUpdate 的冲突覆盖路径
    // 通过它调到最新这一版（见 updateNoteRef 声明的说明）。
    useEffect(() => {
        updateNoteRef.current = updateNote;
    }, [updateNote]);

    /**
     * 置顶：走同一个 updateNote（服务端白名单里有 pinned）。
     *
     * ⚠️ 取反必须**按最新状态**算，不能按传进来的那份 note 快照算：
     * 连点两下时第二下拿到的还是旧快照（第一笔刚发出去、界面上的乐观更新有可能
     * 还没回到这一行），按快照取反会得到和第一下一样的值 —— 于是「点两下」净效果是
     * 停在置顶状态、外加一次带着旧 rev 的写入（那就是冲突框的来源）。
     */
    const togglePin = useCallback(
        async (note: Note) => {
            const id = note.id!;
            const cur = notesRef.current.find(n => n.id === id) ?? note;
            await updateNote(id, { pinned: !cur.pinned });
        },
        [updateNote]
    );

    /** 收藏（与置顶分离，2026-10-09）：置顶管排序、收藏管筛选（取反同上按最新状态） */
    const toggleStar = useCallback(
        async (note: Note) => {
            const id = note.id!;
            const cur = notesRef.current.find(n => n.id === id) ?? note;
            await updateNote(id, { starred: !cur.starred });
        },
        [updateNote]
    );

    const deleteNote = useCallback(
        async (note: Note) => {
            const before = notes;
            // 先从列表里拿掉，用户点删除就该马上看到它消失
            setNotes(prev => prev.filter(n => n.id !== note.id));
            try {
                const res = await api.deleteNote(note.id!);
                broadcastRef.current?.postMessage({ type: "changed" });
                onNotify(
                    res.recycleId
                        ? "笔记已移到回收站，可在「回收站」里还原"
                        : "笔记已删除",
                    "success"
                );
            } catch (error) {
                reportError(error, { source: "note-delete" });
                setNotes(before);
                onError("删除笔记失败: " + (error instanceof Error ? error.message : "未知错误"));
            }
        },
        [notes, api, onNotify, onError]
    );

    /**
     * 批量删除（2026-11）：一次乐观移除 + 一次 api.deleteNotes 请求。
     *
     * 与单条 deleteNote 的区别不是「循环调用」，而是：
     *   · 界面只 setState 一次（SWR 镜像 effect 也只回写一次）；
     *   · 服务端一个 batch 里把回收站 / 标签 / 分享 / 墓碑一起落库；
     *   · 部分失败时按 before 快照把**没删掉的**放回列表，勾选保留在 failed 上。
     */
    const deleteNotes = useCallback(
        async (targets: Note[]): Promise<{ deleted: number[]; failed: number[] }> => {
            const ids = targets
                .map(n => n.id)
                .filter((id): id is number => typeof id === "number");
            if (ids.length === 0) return { deleted: [], failed: [] };
            const idSet = new Set(ids);
            const before = notesRef.current;
            // 一次把全部勾选项从列表里拿掉
            setNotes(prev => prev.filter(n => n.id === undefined || !idSet.has(n.id)));
            try {
                let res: NoteBatchDeleteResult;
                if (typeof api.deleteNotes === "function") {
                    res = await api.deleteNotes(ids);
                } else {
                    // 老部署没有批量端点：退化成逐条，不让多选删除整个崩掉
                    const outcomes = await Promise.all(
                        ids.map(async id => {
                            try {
                                await api.deleteNote(id);
                                return id;
                            } catch {
                                return null;
                            }
                        })
                    );
                    const ok = new Set(outcomes.filter((id): id is number => id !== null));
                    res = {
                        items: [...ok].map(id => ({ id })),
                        failed: ids.filter(id => !ok.has(id)),
                    };
                }
                const failed = new Set(Array.isArray(res.failed) ? res.failed : []);
                const succeeded = new Set((res.items ?? []).map(item => item.id));
                const notDeleted = ids.filter(id => failed.has(id) || !succeeded.has(id));
                if (notDeleted.length > 0) {
                    // 用 before 快照按 id 复原没删掉的，别把已删的又插回去
                    const restoreIds = new Set(notDeleted);
                    setNotes(prev => {
                        const present = new Set(prev.map(n => n.id));
                        const restored = before.filter(
                            n => typeof n.id === "number" && restoreIds.has(n.id) && !present.has(n.id)
                        );
                        return restored.length > 0 ? [...prev, ...restored] : prev;
                    });
                }
                const deleted = ids.filter(id => !notDeleted.includes(id));
                // 一次广播 + 一次回执
                broadcastRef.current?.postMessage({ type: "changed" });
                onNotify(
                    deleted.length > 0
                        ? `已删除 ${deleted.length} 条（可在回收站里还原）`
                        : "没有笔记被删除",
                    "success"
                );
                return { deleted, failed: notDeleted };
            } catch (error) {
                reportError(error, { source: "note-batch-delete" });
                setNotes(before);
                onError("批量删除笔记失败: " + (error instanceof Error ? error.message : "未知错误"));
                return { deleted: [], failed: ids };
            }
        },
        [api, onNotify, onError]
    );

    /** 拖拽排序后把新顺序写回去；失败不重排（服务端是唯一真相） */
    const saveOrder = useCallback(
        async (ordered: Note[]) => {
            setNotes(ordered);
            try {
                await (api as unknown as {
                    updateNoteOrder(o: { id: number; order_num: number }[]): Promise<boolean>;
                }).updateNoteOrder(
                    ordered.map((n, i) => ({ id: n.id!, order_num: i }))
                );
                // 排序也是一次数据集变更（2026-10-11）：其它标签页 / 同步轮询都要能看见
                broadcastRef.current?.postMessage({ type: "changed" });
            } catch (error) {
                reportError(error, { source: "note-order" });
                onError("保存排序失败，正在重新加载");
                void reload();
            }
        },
        [api, onError, reload]
    );

    // ---------- 阶段三：回收站 + 归档 ----------
    // 回收站与归档这一域整体搬进 hooks/useNotesTrash.ts（2026-12）；引用点名字保持原样。
    const { trash, loadTrash, restoreTrashed, purgeTrashed, emptyTrash, toggleArchive } = useNotesTrash({
        api,
        broadcast: broadcastChange,
        notesRef,
        updateNote,
        reload,
        onNotify,
        onError,
    });

    // ---------- 阶段三收尾：文件夹 / 标签 ----------
    // 这一域（三份清单 + 增删改 + 首拉 effect）整体搬进 hooks/useNotesTaxonomy.ts（2026-12）；
    // 调用点已上移到 reload 定义之后（SWR 缓存回写 effect 要读 folders/tags/noteTags）。

    // ---------- 版本历史（inkstone 顶栏「版本历史」）----------
    // 版本历史这一域整体搬进 hooks/useNotesRevisions.ts（2026-12）；引用点名字保持原样。
    const { listRevisions, restoreRevision, getRevision } = useNotesRevisions({
        api,
        broadcast: broadcastChange,
        revById,
        writeQueue,
        replaceNote,
        onError,
    });

    /**
     * 服务端全文检索（2026-10-09）。
     *
     * 失败一律回 `null` 而不是抛：老部署没有 notes/search 端点、或者 FTS 表
     * 建不出来时，前端退回本地模糊搜索（它本来就持有全文，结果一致）。
     */
    const searchRemote = useCallback(
        async (query: string, limit = 50): Promise<NoteSearchResult | null> => {
            if (typeof api.notesSearch !== "function") return null;
            try {
                const res = await api.notesSearch(query, limit);
                return res && Array.isArray(res.results) ? res : null;
            } catch (error) {
                reportError(error, { source: "notes-search" });
                return null;
            }
        },
        [api]
    );

    return {
        notes,
        loaded,
        /**
         * 首拉进行中（列表侧用它渲染骨架屏）。只新增、不动 `loaded` 的语义：
         * 它是「有没有来自服务端的数据」，这个是「首轮请求有没有出结果」。
         * SWR 命中缓存时直接是 false（列表立刻可见，不需要骨架屏）。
         */
        loading: !firstLoadSettled,
        externalChange,
        reload,
        ensureFullNote,
        loadFullNotes,
        /**
         * 数据集级变更广播（2026-10-11）：导入 / 恢复这类不走单个 create/update
         * 方法的路径成功后手动喊一声，让其它标签页能提示刷新。跨标签页基础
         * 通道与常规 CRUD 用的是同一条，这里只是把它暴露给上层。
         */
        broadcastChange,
        createNote,
        updateNote,
        deleteNote,
        deleteNotes,
        togglePin,
        toggleStar,
        saveOrder,
        trash,
        loadTrash,
        restoreTrashed,
        purgeTrashed,
        emptyTrash,
        toggleArchive,
        // ---------- 阶段三收尾 ----------
        folders,
        tags,
        noteTags,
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
        listRevisions,
        restoreRevision,
        getRevision,
        // 服务端全文检索（本地 fuzzy 是它的兜底，不是替代）
        searchRemote,
        lastSyncChangedIds,
    };
}
