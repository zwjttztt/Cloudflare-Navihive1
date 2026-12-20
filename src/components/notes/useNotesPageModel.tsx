import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type EditorDraft } from "../../hooks/useEditorTools";
import { usePanelBreakpoint } from "../../hooks/usePanelBreakpoint";
import { useScrollLock } from "../../hooks/useScrollLock";
import { decideDraftSeed } from "./seedDraft";
import { type AttachmentPreviewRequest } from "../../utils/attachmentPreview";
import {
    seedAttachmentDimensions
} from "../../utils/markdownToReact";
import type { NoteEditorHandle } from "../../utils/noteEditorHandle";
import { extractOutline } from "../../utils/noteOutline";
import {
    loadNotesSettings,
    readNotesPane,
    saveNotesSettings,
    writeNotesPane,
    type NotesUiSettings,
} from "../../utils/notesSettings";
import { readReadingPosition, writeReadingPosition } from "../../utils/readingPosition";
import type { NotesPageProps, Pane } from "./notesPageCtx";
import { MAX_RATIO, MIN_RATIO, readSplitRatio, SIDE_SPLIT_KEY, useColumnResize } from "./paneChrome";
import { EMPTY_TAG_LINKS, tagNamesOf } from "./sidebarSection";
import { useBacklinks } from "./useBacklinks";
import { useNoteAutoSave } from "./useNoteAutoSave";
import { useNotesBulkOps } from "./useNotesBulkOps";
import { useNotesData } from "./useNotesData";
import { useNotesEditor } from "./useNotesEditor";
import { useNotesFilters } from "./useNotesFilters";
import { useNotesEmptyState, useNotesList, useNotesSearch } from "./useNotesList";
import { useNotesPanels } from "./useNotesPanels";
import { useNotesRowActions } from "./useNotesRowActions";
import { useNotesNavigation, useNotesRowMenuActions } from "./useNotesRowMenuActions";
import { useNotesTaxonomy } from "./useNotesTaxonomy";
import { useNotesCommands } from "./useNotesCommands";
import { useNotesExportImport } from "./useNotesExportImport";
import { useNotesLightbox } from "./useNotesLightbox";
import { useNotesSearchField } from "./useNotesSearchField";

const EMPTY_REF_COUNTS: ReadonlyMap<string, number> = new Map();
// RE-C2：正文里的附件引用正则提到模块级，避免在逐笔记循环里反复构造 RegExp。
const ATTACH_REF_RE = /\/api\/notes\/attachments\/([0-9a-zA-Z-]+)/g;

/** Compose page state and extracted behavior without adding a rendered wrapper. */
export function useNotesPageModel({
    shareApi,
    uploadApi,
    backupApi,
    onDatasetChanged,
    syncChangedNoteIds,
    notes,
    onClose,
    accountName,
    onCreate,
    onUpdate,
    onDelete,
    onDeleteMany,
    onTogglePin,
    trashedNotes,
    onLoadTrash,
    onRestoreTrashed,
    onPurgeTrashed,
    onEmptyTrash,
    onToggleArchive,
    onToggleStar,
    onNotify,
    folderTags,
    onEnsureFullNote,
    onLoadFullNotes,
    focusNoteId,
    siteLinkApi,
}: NotesPageProps) {
    const filters = useNotesFilters();

    const {
        keyword, setKeyword,
        view, setView,
        sortKey, setSortKey,
        sortAnchor, setSortAnchor,
        activeFolder, setActiveFolder,
        activeTag, setActiveTag,
        remoteSearch, setRemoteSearch,
        recentNoteIds, setRecentNoteIds,
    } = filters;
    const [attManagerOpen, setAttManagerOpen] = useState(false);
    const [previewTarget, setPreviewTarget] = useState<AttachmentPreviewRequest | null>(null);
    const [bindSiteNoteId, setBindSiteNoteId] = useState<number | null>(null);

    const previewController = useMemo(
        () => ({ open: (request: AttachmentPreviewRequest) => setPreviewTarget(request) }),
        []
    );

    const selectAnchorRef = useRef<number | null>(null);
    const [middleHidden, setMiddleHidden] = useState(false);
    const [navDrawerOpen, setNavDrawerOpen] = useState(false);

    const rowActions = useNotesRowActions();

    const {
        multiSelect, setMultiSelect, checked, setChecked,
        exportAnchor, setExportAnchor,
        namePrompt, setNamePrompt,
        removeTarget, setRemoveTarget, closeRemove,
        rowMenu, setRowMenu, menuClosing, setMenuClosing,
        rowActionsSuppressed, setRowActionsSuppressed,
        tagPick, setTagPick, exportPick, setExportPick,
        bulkDeleteOpen, setBulkDeleteOpen, bulkBusy, setBulkBusy,
        exitMultiSelect,
    } = rowActions;
    const { askName, closeNamePrompt, submitNamePrompt, submitRemove } = useNotesTaxonomy({ folderTags, setActiveFolder, setView, setActiveTag, namePrompt, setNamePrompt, removeTarget, setRemoveTarget });
    const [listCollapsed, setListCollapsed] = useState(false);

    const { navW, listW, startDrag, reset } = useColumnResize();

    useEffect(() => {
        if (!menuClosing) return;
        const onFocusIn = (e: Event) => {
            const el = e.target as HTMLElement | null;
            if (el && el.classList.contains("note-row-actions")) el.blur();
        };
        document.addEventListener("focusin", onFocusIn, true);
        const timer = setTimeout(() => setMenuClosing(false), 300);
        return () => {
            document.removeEventListener("focusin", onFocusIn, true);
            clearTimeout(timer);
        };
    }, [menuClosing, setMenuClosing]);
    const [draggingNoteId, setDraggingNoteId] = useState<number | null>(null);
    const [activeId, setActiveId] = useState<number | null>(notes[0]?.id ?? null);
    const [notesCmdOpen, setNotesCmdOpen] = useState(false);

    useEffect(() => {
        if (activeId == null) return;
        setRecentNoteIds(prev =>
            [activeId, ...prev.filter(id => id !== activeId)].slice(0, 8)
        );
    }, [activeId, setRecentNoteIds]);

    const userClearedRef = useRef(false);
    const [pane, setPane] = useState<Pane>(readNotesPane);
    const [splitRatio, setSplitRatio] = useState(readSplitRatio);

    // 档位一变就落盘，刷新页面也不丢。跳过挂载那一次：没动过就别往 localStorage
    // 里写默认值，免得把「用户从没设置过」和「用户选了分栏」混成一回事。
    const lastPaneRef = useRef(pane);
    useEffect(() => {
        if (lastPaneRef.current === pane) return;
        lastPaneRef.current = pane;
        writeNotesPane(pane);
    }, [pane]);

    const splitRatioRef = useRef(splitRatio);

    const splitBoxRef = useRef<HTMLDivElement | null>(null);

    const textareaRef = useRef<NoteEditorHandle | null>(null);
    const [draft, setDraft] = useState<{ title: string; content: string } | null>(null);
    const [mobileDetail, setMobileDetail] = useState(false);
    const [zenMode, setZenMode] = useState(false);

    useEffect(() => {
        if (!zenMode) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            if (document.querySelector('[role="dialog"], [role="menu"], [data-lightbox]')) return;
            e.preventDefault();
            setZenMode(false);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [zenMode]);

    const bp = usePanelBreakpoint();

    const narrowLayout = bp !== "desktop";

    const sideRef = useRef<NoteEditorHandle | null>(null);
    const [sideId, setSideId] = useState<number | null>(null);
    const [sideDraft, setSideDraft] = useState<EditorDraft | null>(null);
    const [sideMode, setSideMode] = useState<"edit" | "split" | "preview">("edit");

    const [sideSplitRatio, setSideSplitRatio] = useState<number>(() => {
        try {
            const raw = globalThis.localStorage?.getItem(SIDE_SPLIT_KEY);
            const n = raw == null ? NaN : Number(raw);
            return Number.isFinite(n) && n >= MIN_RATIO && n <= MAX_RATIO ? n : 0.5;
        } catch {
            return 0.5;
        }
    });

    const sideSplitRatioRef = useRef(sideSplitRatio);

    const sideSplitBoxRef = useRef<HTMLDivElement | null>(null);
    const [sideSaveState, setSideSaveState] = useState<"idle" | "pending" | "saving" | "saved">("idle");
    const [sideSavedAt, setSideSavedAt] = useState<number | null>(null);
    const [sideTick, setSideTick] = useState(() => Date.now());
    const [uiSettings, setUiSettings] = useState<NotesUiSettings>(loadNotesSettings);
    const [settingsOpen, setSettingsOpen] = useState(false);

    useEffect(() => {
        saveNotesSettings(uiSettings);
    }, [uiSettings]);
    const [sideResizing, setSideResizing] = useState(false);

    const previewScrollRef = useRef<HTMLDivElement | null>(null);

    const paneRowRef = useRef<HTMLDivElement | null>(null);
    const { openAttachmentFromEditor, tools, jumpToOffset, sideTools, mainShortcutActions, sideShortcutActions, liveRenderer, liveRender, setLiveRender, sideLiveRender, setSideLiveRender, autosaveMs, previewFeatures, paneRatio, startPaneDrag, resetPaneRatio, nudgePaneRatio, syncPreviewScroll, handleUpload, handleAttach, replaceDetachedUpload, uploadImageForEditor, uploadFileForSideEditor, startSplitDrag, startSideSplitDrag } = useNotesEditor({ textareaRef, sideRef, previewScrollRef, paneRowRef, splitBoxRef, sideSplitBoxRef, uiSettings, setUiSettings, setDraft, setSideDraft, notes, activeId, sideId, pane, splitRatioRef, setSplitRatio, sideSplitRatioRef, setSideSplitRatio, setSideResizing, uploadApi, onUpdate, onNotify, onEnsureFullNote, previewController });

    useScrollLock(true);

    const pageRef = useRef<HTMLDivElement | null>(null);

    // Listeners read current state through this ref, so typing does not rebind them.
    const overlayKeyState = useRef({
        dirty: false,
        save: null as null | (() => Promise<boolean>),
        blocking: false,
    });

    useEffect(() => {
        overlayKeyState.current = {
            dirty,
            save: () => save(),
            blocking: Boolean(namePrompt || removeTarget || rowMenu || backlinkAnchor),
        };
    });

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const { dirty: isDirty, save: doSave, blocking } = overlayKeyState.current;
            if (e.key === "Escape") {
                // 弹窗/菜单开着时让它们自己处理（它们的 onClose 也监听 Escape）
                if (blocking) return;
                e.preventDefault();
                if (isDirty) void doSave?.().finally(() => onClose());
                else onClose();
                return;
            }
            if (e.key !== "Tab") return;
            const root = pageRef.current;
            if (!root) return;
            // ⚠️ 别用 `offsetParent !== null` 过滤可见性：**jsdom 里它恒为 null**，
            // 那样单测会把可聚焦元素全滤掉（0 个 → 循环逻辑整段不执行，测了个空）。
            // 真正要排掉的是 disabled 与 tabindex="-1"，其余一律纳入；
            // 真机上被 display:none 藏起来的按钮本来也不会进 Tab 序列。
            const focusables = [
                ...root.querySelectorAll<HTMLElement>(
                    'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
                ),
            ].filter(el => el.getAttribute("aria-hidden") !== "true");
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (!first || !last) return;
            const active = document.activeElement as HTMLElement | null;
            if (!active || !root.contains(active)) {
                e.preventDefault();
                first.focus();
            } else if (e.shiftKey && active === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && active === last) {
                e.preventDefault();
                first.focus();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    // Each rendered search input needs its own ref: sharing them causes repeated
    // detach/attach cycles when the narrow layout changes (including in jsdom).
    const searchRef = useRef<HTMLInputElement | null>(null);

    const searchRefNarrow = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!e.defaultPrevented && !e.isComposing && !e.repeat && !e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                // N1：⌘K 在记事本上下文打开命令面板（搜笔记/文件夹/标签 + 执行命令），
                // 不再只是聚焦搜索框。面板里也能搜笔记（含远端全文命中），体验更一致。
                setNotesCmdOpen(true);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    const folders = useMemo(() => folderTags?.folders ?? [], [folderTags]);

    const tags = useMemo(() => folderTags?.tags ?? [], [folderTags]);

    const noteTags = useMemo(() => folderTags?.noteTags ?? EMPTY_TAG_LINKS, [folderTags]);

    const { active, folderCounts, tagCounts, tagColorByName, notesByFolder } = useNotesData({
        notes,
        folders,
        tags,
        noteTags,
        activeId,
    });
    const { backlinkAnchor, setBacklinkAnchor, backlinksOpen, setBacklinksOpen, graphOpen, setGraphOpen, backlinks, outgoingLinks } = useBacklinks({ active, draft, notes, onLoadFullNotes });

    const panels = useNotesPanels({ activeId: active?.id, onListRevisions: folderTags?.onListRevisions });

    const {
        appearanceFolderId, setAppearanceFolderId,
        tagColorId, setTagColorId,
        moveDrawerNoteId, setMoveDrawerNoteId,
        outlineOpen, setOutlineOpen,
        activeMenuAnchor, setActiveMenuAnchor,
        revisionsOpen, setRevisionsOpen,
        revisions, setRevisions,
        revisionsError, setRevisionsError,
        openRevisions,
        lightbox, setLightbox,
        imageScale, setImageScale,
        imageFailed, setImageFailed,
        shortcutsOpen, setShortcutsOpen,
        shareId, setShareId,
    } = panels;
    const { toggleChecked, closeRowMenu, boundSite, boundSiteMissing, onOpenBoundSite, exportTarget, completionSources, handleToggleTask, handleSideToggleTask, exportOne, copyText, noteLink, openInSide, closeSide, exportHtmlOne, exportPdfOne } = useNotesRowMenuActions({ notes, activeId, active, draft, sideId, sideDraft, tags, tagCounts, setChecked, setDraft, setSideId, setSideMode, setSideDraft, setActiveId, setMobileDetail, setRowMenu, setRowActionsSuppressed, setMenuClosing, rowMenu, onUpdate, onNotify, onEnsureFullNote, siteLinkApi });

    useEffect(() => {
        if (view === "trash") void onLoadTrash();
    }, [view, onLoadTrash]);

    // Seed only on selection/full-content changes, never on ordinary note refresh.
    const activeForSeedRef = useRef(active);

    activeForSeedRef.current = active;

    // 当前草稿「属于哪条笔记」。用来区分两种 content_truncated：
    //   · 刚切到一条还没补全的笔记 → 必须把草稿清掉（否则 dirty 会把上一条的正文写过去）；
    //   · 同一条笔记保存后、列表刷新回读成摘要态 → **绝不能清**，草稿里就是用户刚打的字。
    // 2026-10-29 线上反馈「笔记写到一半会变成空的」正是后者：PUT 成功 → 列表刷新 →
    // 这一行 content_truncated 变 true → 整篇草稿被清成 null，编辑器空白、字数归零，
    // 而库里其实存得好好的（只是列表一直给摘要，补全文的时机又晚于这次清空）。
    const seededNoteIdRef = useRef<number | null>(null);
    // 草稿的镜像：种子 effect 里要判断「手上有没有正在编辑的草稿」，
    // 但 draft 不能进依赖数组（每敲一个字就重跑，等于每次输入都去抢一次 seed）
    const draftRef = useRef(draft);

    draftRef.current = draft;

    useEffect(() => {
        const cur = activeForSeedRef.current;
        if (!cur) return;
        const decision = decideDraftSeed(cur, seededNoteIdRef.current, draftRef.current);
        if (decision.kind === "clear") setDraft(null);
        else if (decision.kind === "set") setDraft(decision.draft);
        // keep 时没有状态变化，只把「这份草稿属于哪条笔记」记下来供下次判断
        seededNoteIdRef.current = cur.id ?? null;
    }, [active?.id, active?.content_truncated]);

    const readPosAccount = accountName ?? "";

    useEffect(() => {
        if (!uiSettings.rememberPosition || activeId === null) return;
        const handle = textareaRef.current;
        if (!handle) return;
        // 切到新笔记：恢复它上次的位置
        const saved = readReadingPosition(readPosAccount, activeId);
        if (saved !== null && saved > 0) handle.restoreScrollRatio(saved);
        // 离开这一篇：把当前位置存下来
        return () => {
            writeReadingPosition(readPosAccount, activeId, handle.scrollRatio());
        };
    }, [activeId, uiSettings.rememberPosition, readPosAccount]);

    useEffect(() => {
        if (activeId !== null || userClearedRef.current) return;
        const first = notes.find(n => n.id !== undefined && !n.archived) ?? notes.find(n => n.id !== undefined);
        if (first?.id !== undefined) setActiveId(first.id);
    }, [activeId, notes]);

    const { searchableText, searchHits, searchSnippets, highlightRanges } = useNotesSearch({ notes, noteTags, tags, keyword, remoteSearch, setRemoteSearch, folderTags });

    const { filtered, lazyListGroups, listGroups, visibleIds } = useNotesList({
        notes,
        view,
        keyword,
        activeFolder,
        activeTag,
        sortKey,
        noteTags,
        searchHits,
        searchableText,
    });

    const viewCounts = useMemo(() => {
        // RE-C1：以前 six 次 filter（其中 all/recent 逐字相同），一次按键走一遍
        // O(6×N)。这里一次遍历累加全部计数，判据与 filtered 里的视图保持同款。
        let all = 0;
        let starred = 0;
        let archived = 0;
        let uncategorized = 0;
        for (const n of notes) {
            if (n.archived) {
                archived++;
                continue;
            }
            all++;
            if (n.starred) starred++;
            if (n.folder_id === null || n.folder_id === undefined) uncategorized++;
        }
        return {
            all,
            recent: all, // 与 all 同判据：7 天内访问由 filtered 自己筛，计数口径一致
            starred,
            archived,
            uncategorized,
            trash: trashedNotes.length,
        };
    }, [notes, trashedNotes]);

    const sideDirty = useMemo(() => {
        if (sideId === null || sideDraft === null) return false;
        const note = notes.find(n => n.id === sideId);
        if (!note) return false;
        return (
            sideDraft.title !== (note.title || "") ||
            sideDraft.content !== (note.content || "")
        );
    }, [sideId, sideDraft, notes]);

    useEffect(() => {
        if (sideId === null || !sideDraft) return;
        const note = notes.find(n => n.id === sideId);
        if (!note) return;
        // RE-C1：dirty 判据已在上面 sideDirty 里算过，这里复用同一个布尔值，
        // 不再对同一份 notes 做第二次逐字段比较。
        if (!sideDirty) {
            setSideSaveState(cur => (cur === "pending" ? "idle" : cur));
            return;
        }
        setSideSaveState("pending");
        const timer = setTimeout(async () => {
            setSideSaveState("saving");
            await onUpdate(sideId, { title: sideDraft.title, content: sideDraft.content });
            setSideSaveState("saved");
            setSideSavedAt(Date.now());
            setSideTick(Date.now());
        }, autosaveMs);

        // 失焦立即落盘（与主栏那处同理，是防抖放宽到 5 秒的补偿）
        const flush = () => {
            clearTimeout(timer);
            void onUpdate(sideId, { title: sideDraft.title, content: sideDraft.content }).then(() => {
                setSideSaveState("saved");
                setSideSavedAt(Date.now());
                setSideTick(Date.now());
            });
        };
        const onVisibility = () => {
            if (document.visibilityState === "hidden") flush();
        };
        window.addEventListener("blur", flush);
        document.addEventListener("visibilitychange", onVisibility);

        return () => {
            clearTimeout(timer);
            window.removeEventListener("blur", flush);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [sideDraft, sideId, notes, sideDirty, onUpdate, autosaveMs]);

    useEffect(() => {
        if (!syncChangedNoteIds?.length) return;
        if (active?.id === undefined || !syncChangedNoteIds.includes(active.id)) return;
        onNotify?.("当前打开的笔记在其他设备被修改：保存时会提示冲突（覆盖或放弃）", "info");
    }, [syncChangedNoteIds, active?.id, onNotify]);

    useEffect(() => {
        if (!uploadApi?.listAttachments) return;
        let cancelled = false;
        void uploadApi
            .listAttachments()
            .then(list => {
                if (!cancelled && Array.isArray(list)) seedAttachmentDimensions(list);
            })
            .catch(() => {
                // 元数据拉不到就退回纯客户端测量，不是错误
            });
        return () => {
            cancelled = true;
        };
    }, [uploadApi]);

    const attachmentRefCounts = useMemo(() => {
        if (!settingsOpen && !attManagerOpen) return EMPTY_REF_COUNTS;
        const map = new Map<string, number>();
        for (const n of notes) {
            const content = n.content || "";
            if (!content.includes("/api/notes/attachments/")) continue;
            const seen = new Set<string>();
            for (const m of content.matchAll(ATTACH_REF_RE)) {
                const id = m[1];
                if (!id || seen.has(id)) continue;
                seen.add(id);
                map.set(id, (map.get(id) ?? 0) + 1);
            }
        }
        return map;
    }, [notes, settingsOpen, attManagerOpen]);

    const { checkedNotes, bulkArchive, bulkDelete } = useNotesBulkOps({ filtered, checked, onToggleArchive, onDelete, onDeleteMany, onNotify, setChecked, setBulkDeleteOpen, bulkBusy, setBulkBusy });

    // 2026-12 大文件拆分：整库导出 / 导入（JSON / ZIP）搬进 hooks 层 useNotesExportImport.ts，行为不变。
    const { exportAllData, exportAllZip, importNotesFile } = useNotesExportImport({
        notes, onLoadFullNotes, folderTags, uploadApi, onNotify, siteLinkApi, shareApi, onDatasetChanged,
    });

    // 2026-12 大文件拆分：命令面板命令表 + 版本历史读取/恢复搬进 useNotesCommands.ts。
    const { notesCommands, loadRevisionContent, doRestoreRevision } = useNotesCommands({
        active, pane, shareApi, folderTags, onCreate, onTogglePin, onToggleStar, onToggleArchive, onDelete,
        onNotify, setShareId, setRevisions, setDraft, setShortcutsOpen, setGraphOpen, setPane,
        openRevisions, exportTarget, textareaRef, tools, overlayKeyState,
    });
    // 2026-12 大文件拆分：图片灯箱的 Esc/缩放与焦点陷阱 effect 搬进 useNotesLightbox.ts。
    const { lightboxRef } = useNotesLightbox({ lightbox, setLightbox, setImageScale });

    const outline = useMemo(
        () => extractOutline(draft?.content ?? ""),
        [draft?.content]
    );
    const [outlineActiveLine, setOutlineActiveLine] = useState<number | null>(null);

    useEffect(() => {
        if (!outlineOpen) return;
        const scroller = previewScrollRef.current;
        if (!scroller) return;
        let raf = 0;
        const update = () => {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(() => {
                const top = scroller.getBoundingClientRect().top + 60;
                let current: number | null = null;
                for (const heading of outline) {
                    const element = scroller.querySelector<HTMLElement>(`[data-line="${heading.line}"]`);
                    if (element && element.getBoundingClientRect().top <= top) current = heading.line;
                }
                setOutlineActiveLine(current);
            });
        };
        update();
        scroller.addEventListener("scroll", update, { passive: true });
        return () => { cancelAnimationFrame(raf); scroller.removeEventListener("scroll", update); };
    }, [outlineOpen, outline, pane]);

    // ⚠️ 摘要态（content_truncated）下不比：列表给的是开头一段摘要，跟草稿比永远「不相等」，
    // dirty 就会一直为真 → 自动保存每隔几秒往服务端写一次同一条笔记（写完又刷新回摘要态，循环）。
    // 真正的改动不会因此丢掉：补全文回来后 active 变回全文，dirty 会重新算对并照常落盘。
    const dirty =
        !!active &&
        !!draft &&
        !active.content_truncated &&
        (draft.title !== (active.title || "") || draft.content !== (active.content || ""));

    const save = useCallback(async () => {
        if (!active?.id || !draft) return true;
        try {
            return (await onUpdate(active.id, { title: draft.title, content: draft.content })) !== false;
        } catch {
            // ⚠️ 这里**不再**自己弹提示（2026-10-25）：保存失败的通知统一交给
            // 下面的 `onSaveError`。两处都弹的话，一次失败会连着冒 3~4 条
            // 一模一样的通知（这一条 + useNotes 内部的「保存笔记失败」+
            // 自动保存放弃时的那条），用户只会觉得记事本在刷屏。
            // 返回 false 的语义不变：自动保存那边照旧记一次失败、照旧重试。
            return false;
        }
    }, [active, draft, onUpdate]);

    const { saveState, savedAt, tick } = useNoteAutoSave({
        dirty,
        draft,
        noteId: active?.id,
        autosaveMs,
        save,
        // 自动保存「连续失败到上限、已停止重试」时**报一次**（2026-10-25 接通）。
        // 之前这个入参没接，失败只体现在 saveState 的灰点上 —— 状态是对的，
        // 但用户看不到任何提示，关掉记事本就丢了内容。
        onSaveError: msg => onNotify?.(msg, "error"),
    });
    const [templatePick, setTemplatePick] = useState<{ folderId: number | null; el: HTMLElement | null } | null>(null);

    const openTemplatePicker = useCallback((anchor: HTMLElement | null, folderId: number | null) => {
        setTemplatePick({ folderId, el: anchor });
    }, []);
    const { openNote, startCreateInFolder, createFromTemplate, notesInFolder, switchTo, jumpToNote, resolveNote, handleOpenEmbedNote } = useNotesNavigation({ notes, notesByFolder, dirty, save, templatePick, setActiveId, setMobileDetail, setDraft, onCreate });

    const focusedRef = useRef<number | null>(null);

    useEffect(() => {
        if (focusNoteId == null) return;
        if (focusedRef.current === focusNoteId) return;
        if (!notes.some(n => n.id === focusNoteId)) return;
        focusedRef.current = focusNoteId;
        void jumpToNote(focusNoteId);
    }, [focusNoteId, notes, jumpToNote]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "/") {
                const el = textareaRef.current;
                if (!el) return;
                const focused = document.activeElement as HTMLElement | null;
                if (!focused || !focused.closest?.(".cm-editor, textarea")) return;
                e.preventDefault();
                tools.onInsertHiddenComment();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [tools, textareaRef]);

    const charCount = draft ? draft.content.length : 0;

    const wordCount = useMemo(() => {
        const s = draft?.content ?? "";
        return s.replace(/\s+/g, "").length;
    }, [draft?.content]);

    const noteWordTotal = useMemo(
        () =>
            // ⚠️ 同批处理：只在数据面板打开时才扫全部正文（每条笔记都要 replace 出一份
            // 去空白的新字符串 = 按字节数分配一遍内存），置顶/保存时不该付这笔钱。
            settingsOpen
                ? notes.reduce((sum, n) => sum + (n.content ?? "").replace(/\s+/g, "").length, 0)
                : 0,
        [notes, settingsOpen]
    );

    const activeFolderName = useMemo(() => {
        const fid = active?.folder_id;
        if (fid === null || fid === undefined) return "";
        return folders.find(f => f.id === fid)?.name ?? "";
    }, [active?.folder_id, folders]);

    const activeTagNames = useMemo(
        () => (active ? tagNamesOf(active, noteTags, tags) : []),
        [active, noteTags, tags]
    );

    const pinnedCount = notes.filter(n => Boolean(n.pinned)).length;

    const folderFocus = activeFolder !== null;

    const listHidden = folderFocus || middleHidden;

    // 列表被藏起来（X 收起 / 折叠左栏 / 选中文件夹）就退出多选：
    // 组件不卸载，state 会一直留着；集中在一条 effect 里覆盖三条隐藏路径，
    // 免得每个入口各写一遍、漏掉一个就又「幽灵多选」。
    useEffect(() => {
        if (listHidden || listCollapsed) exitMultiSelect();
    }, [listHidden, listCollapsed, exitMultiSelect]);

    const { emptyArt, emptyCopy } = useNotesEmptyState({ view, activeFolder, activeTag, notesLength: notes.length });

    // 2026-12 大文件拆分：三处复用的搜索框渲染函数搬进 useNotesSearchField.tsx（仍在本目录，文本守卫照旧命中）。
    const { renderSearchField } = useNotesSearchField({
        keyword, setKeyword, setView, setActiveFolder, setActiveTag, setMiddleHidden, remoteSearch,
    });

    const sideNote = sideId !== null ? notes.find(n => n.id === sideId) ?? null : null;






    return {
        bindSiteNoteId, setBindSiteNoteId, accountName, active, activeFolder,
        activeFolderName, activeId, activeMenuAnchor, activeTag, activeTagNames, appearanceFolderId,
        askName, attManagerOpen, attachmentRefCounts, backlinks, backlinksOpen, backupApi,
        boundSite, boundSiteMissing, bp, bulkArchive, bulkDelete, bulkDeleteOpen,
        charCount, checked, checkedNotes, closeNamePrompt, closeRemove, closeRowMenu,
        closeSide, completionSources, copyText, dirty, draft, draggingNoteId,
        emptyArt, emptyCopy, exitMultiSelect, exportAllData, exportAllZip, exportAnchor, exportHtmlOne,
        exportOne, exportPdfOne, exportPick, exportTarget, filtered, folderCounts,
        folderTags, folders, handleAttach, handleOpenEmbedNote, handleSideToggleTask, handleToggleTask,
        handleUpload, highlightRanges, importNotesFile, jumpToNote, jumpToOffset, keyword,
        lazyListGroups, listCollapsed, listGroups, listHidden, listW, liveRender,
        liveRenderer, mainShortcutActions, menuClosing, moveDrawerNoteId, multiSelect, namePrompt,
        narrowLayout, navW, noteLink, noteTags, noteWordTotal, notes,
        notesCommands, notesInFolder, onClose, onCreate, onDatasetChanged, onDelete,
        onEmptyTrash, onNotify, onOpenBoundSite, onPurgeTrashed, onRestoreTrashed, onToggleArchive,
        onTogglePin, onToggleStar, onUpdate, openAttachmentFromEditor, openInSide, openNote,
        openRevisions, outgoingLinks, outline, outlineActiveLine, outlineOpen, pane,
        pinnedCount, previewFeatures, previewScrollRef, removeTarget, renderSearchField, replaceDetachedUpload,
        reset, resolveNote, rowActionsSuppressed, rowMenu, save, saveState,
        savedAt, searchRef, searchRefNarrow, searchSnippets, selectAnchorRef, setActiveFolder,
        setActiveId, setActiveMenuAnchor, setActiveTag, setAppearanceFolderId, setAttManagerOpen, setBacklinkAnchor,
        setBacklinksOpen, setBulkDeleteOpen, setChecked, setDraft, setDraggingNoteId, setExportAnchor,
        setExportPick, setGraphOpen, setLightbox, setListCollapsed, setLiveRender, setMiddleHidden,
        setMobileDetail, setMoveDrawerNoteId, setMultiSelect, setNavDrawerOpen, setOutlineActiveLine, setOutlineOpen,
        setPane, setRemoveTarget, setRowActionsSuppressed, setRowMenu, setSettingsOpen, setShareId,
        setSideDraft, setSideLiveRender, setSideMode, setSideSplitRatio, setSortAnchor, setSortKey,
        setSplitRatio, setTagColorId, setTagPick, setUiSettings, setView, settingsOpen,
        shareApi, siteLinkApi, sideDirty, sideDraft, sideId, sideLiveRender,
        sideMode, sideNote, sideRef, sideSaveState, sideSavedAt, sideShortcutActions,
        sideSplitBoxRef, sideSplitRatio, sideSplitRatioRef, sideTick, sideTools, sortAnchor,
        sortKey, splitBoxRef, splitRatio, splitRatioRef, startCreateInFolder, openTemplatePicker,
        startDrag, startSideSplitDrag, startSplitDrag, submitNamePrompt, submitRemove, switchTo,
        syncPreviewScroll, tagColorByName, tagColorId, tagCounts, tagPick, tags,
        textareaRef, tick, toggleChecked, tools, trashedNotes, uiSettings,
        uploadApi, uploadFileForSideEditor, uploadImageForEditor, userClearedRef, view, viewCounts,
        visibleIds, wordCount, zenMode, setZenMode, previewController, pageRef,
        shareId, templatePick, createFromTemplate, setTemplatePick, graphOpen, setPreviewTarget,
        previewTarget, notesCmdOpen, setNotesCmdOpen, recentNoteIds, shortcutsOpen, setShortcutsOpen,
        revisionsOpen, revisions, revisionsError, loadRevisionContent, doRestoreRevision, setRevisionsOpen, setRevisions, setRevisionsError,
        lightbox, lightboxRef, setImageScale, setImageFailed, imageScale, imageFailed,
        backlinkAnchor, mobileDetail, middleHidden, paneRowRef, sideResizing, paneRatio,
        startPaneDrag, resetPaneRatio, nudgePaneRatio, navDrawerOpen,
    };
}
