import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import EditIcon from "@mui/icons-material/Edit";
import MenuIcon from "@mui/icons-material/Menu";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Drawer from "@mui/material/Drawer";
import IconButton from "@mui/material/IconButton";
import { useMemo, useRef } from "react";
import { AttachmentPreviewProvider } from "../../utils/attachmentPreview";
import NotesShellOverlays from "./NotesShellOverlays";
import NotesConfirmLayer from "./NotesConfirmLayer";
import NotesEditorPane from "./NotesEditorPane";
import NotesListPane from "./NotesListPane";
import NotesNavPanel from "./NotesNavPanel";
import type { NotesPageCtx } from "./notesPageCtx";
import NotesSidePane from "./NotesSidePane";
import { ColResizeHandle } from "./paneChrome";
import type { useNotesPageModel } from "./useNotesPageModel";

export default function NotesPageShell({
    bindSiteNoteId,
    setBindSiteNoteId,
    accountName,
    active,
    activeFolder,
    activeFolderName,
    activeId,
    activeMenuAnchor,
    activeTag,
    activeTagNames,
    appearanceFolderId,
    askName,
    attManagerOpen,
    attachmentRefCounts,
    backlinks,
    backlinksOpen,
    backupApi,
    boundSite,
    boundSiteMissing,
    bp,
    bulkArchive,
    bulkDelete,
    bulkDeleteOpen,
    charCount,
    checked,
    checkedNotes,
    closeNamePrompt,
    closeRemove,
    closeRowMenu,
    closeSide,
    completionSources,
    copyText,
    dirty,
    draft,
    draggingNoteId,
    emptyArt,
    emptyCopy,
    exitMultiSelect,
    exportAllData,
    exportAllZip,
    exportAnchor,
    exportHtmlOne,
    exportOne,
    exportPdfOne,
    exportPick,
    exportTarget,
    filtered,
    folderCounts,
    folderTags,
    folders,
    handleAttach,
    handleOpenEmbedNote,
    handleSideToggleTask,
    handleToggleTask,
    handleUpload,
    highlightRanges,
    importNotesFile,
    jumpToNote,
    jumpToOffset,
    keyword,
    lazyListGroups,
    listCollapsed,
    listGroups,
    listHidden,
    listW,
    liveRender,
    liveRenderer,
    mainShortcutActions,
    menuClosing,
    moveDrawerNoteId,
    multiSelect,
    namePrompt,
    narrowLayout,
    navW,
    noteLink,
    noteTags,
    noteWordTotal,
    notes,
    notesCommands,
    notesInFolder,
    onClose,
    onCreate,
    onDatasetChanged,
    onDelete,
    onEmptyTrash,
    onNotify,
    onOpenBoundSite,
    onPurgeTrashed,
    onRestoreTrashed,
    onToggleArchive,
    onTogglePin,
    onToggleStar,
    onUpdate,
    openAttachmentFromEditor,
    openInSide,
    openNote,
    openRevisions,
    outgoingLinks,
    outline,
    outlineActiveLine,
    outlineOpen,
    pane,
    pinnedCount,
    previewFeatures,
    previewScrollRef,
    removeTarget,
    renderSearchField,
    replaceDetachedUpload,
    reset,
    resolveNote,
    rowActionsSuppressed,
    rowMenu,
    save,
    saveState,
    savedAt,
    searchRef,
    searchRefNarrow,
    searchSnippets,
    selectAnchorRef,
    setActiveFolder,
    setActiveId,
    setActiveMenuAnchor,
    setActiveTag,
    setAppearanceFolderId,
    setAttManagerOpen,
    setBacklinkAnchor,
    setBacklinksOpen,
    setBulkDeleteOpen,
    setChecked,
    setDraft,
    setDraggingNoteId,
    setExportAnchor,
    setExportPick,
    setGraphOpen,
    setLightbox,
    setListCollapsed,
    setLiveRender,
    setMiddleHidden,
    setMobileDetail,
    setMoveDrawerNoteId,
    setMultiSelect,
    setNavDrawerOpen,
    setOutlineActiveLine,
    setOutlineOpen,
    setPane,
    setRemoveTarget,
    setRowActionsSuppressed,
    setRowMenu,
    setSettingsOpen,
    setShareId,
    setSideDraft,
    setSideLiveRender,
    setSideMode,
    setSideSplitRatio,
    setSortAnchor,
    setSortKey,
    setSplitRatio,
    setTagColorId,
    setTagPick,
    setUiSettings,
    setView,
    settingsOpen,
    shareApi,
    siteLinkApi,
    sideDirty,
    sideDraft,
    sideId,
    sideLiveRender,
    sideMode,
    sideNote,
    sideRef,
    sideSaveState,
    sideSavedAt,
    sideShortcutActions,
    sideSplitBoxRef,
    sideSplitRatio,
    sideSplitRatioRef,
    sideTick,
    sideTools,
    sortAnchor,
    sortKey,
    splitBoxRef,
    splitRatio,
    splitRatioRef,
    startCreateInFolder,
    openTemplatePicker,
    startDrag,
    startSideSplitDrag,
    startSplitDrag,
    submitNamePrompt,
    submitRemove,
    switchTo,
    syncPreviewScroll,
    tagColorByName,
    tagColorId,
    tagCounts,
    tagPick,
    tags,
    textareaRef,
    tick,
    toggleChecked,
    tools,
    trashedNotes,
    uiSettings,
    uploadApi,
    uploadFileForSideEditor,
    uploadImageForEditor,
    userClearedRef,
    view,
    viewCounts,
    visibleIds,
    wordCount,
    zenMode,
    setZenMode,
    previewController,
    pageRef,
    shareId,
    templatePick,
    createFromTemplate,
    setTemplatePick,
    graphOpen,
    setPreviewTarget,
    previewTarget,
    notesCmdOpen,
    setNotesCmdOpen,
    recentNoteIds,
    shortcutsOpen,
    setShortcutsOpen,
    revisionsOpen,
    revisions,
    revisionsError,
    loadRevisionContent,
    doRestoreRevision,
    setRevisionsOpen,
    setRevisions,
    lightbox,
    lightboxRef,
    setImageScale,
    setImageFailed,
    imageScale,
    imageFailed,
    backlinkAnchor,
    mobileDetail,
    middleHidden,
    paneRowRef,
    sideResizing,
    paneRatio,
    startPaneDrag,
    resetPaneRatio,
    nudgePaneRatio,
    navDrawerOpen
}: ReturnType<typeof useNotesPageModel>) {
    const paneBase = useMemo(() => ({
        bindSiteNoteId,
        setBindSiteNoteId,
        accountName,
        active,
        activeFolder,
        activeFolderName,
        activeId,
        activeMenuAnchor,
        activeTag,
        activeTagNames,
        appearanceFolderId,
        askName,
        attManagerOpen,
        attachmentRefCounts,
        backlinks,
        backlinksOpen,
        backupApi,
        // #477 笔记侧反查：这篇绑在哪个站点上（boundSiteMissing = 那张卡片已被删）
        boundSite,
        boundSiteMissing,
        bp,
        bulkArchive,
        bulkDelete,
        bulkDeleteOpen,
        charCount,
        checked,
        checkedNotes,
        closeNamePrompt,
        closeRemove,
        closeRowMenu,
        closeSide,
        completionSources,
        copyText,
        dirty,
        draft,
        draggingNoteId,
        emptyArt,
        emptyCopy,
        exitMultiSelect,
        exportAllData,
        exportAllZip,
        exportAnchor,
        exportHtmlOne,
        exportOne,
        exportPdfOne,
        exportPick,
        exportTarget,
        filtered,
        folderCounts,
        folderTags,
        folders,
        handleAttach,
        handleOpenEmbedNote,
        handleSideToggleTask,
        handleToggleTask,
        handleUpload,
        highlightRanges,
        importNotesFile,
        jumpToNote,
        jumpToOffset,
        keyword,
        lazyListGroups,
        listCollapsed,
        listGroups,
        listHidden,
        listW,
        liveRender,
        liveRenderer,
        mainShortcutActions,
        menuClosing,
        moveDrawerNoteId,
        multiSelect,
        namePrompt,
        narrowLayout,
        navW,
        noteLink,
        noteTags,
        noteWordTotal,
        notes,
        notesCommands,
        notesInFolder,
        onClose,
        onCreate,
        onDatasetChanged,
        onDelete,
        onEmptyTrash,
        onNotify,
        onOpenBoundSite,
        onPurgeTrashed,
        onRestoreTrashed,
        onToggleArchive,
        onTogglePin,
        onToggleStar,
        onUpdate,
        openAttachmentFromEditor,
        openInSide,
        openNote,
        openRevisions,
        outgoingLinks,
        outline,
        outlineActiveLine,
        outlineOpen,
        pane,
        pinnedCount,
        previewFeatures,
        previewScrollRef,
        removeTarget,
        renderSearchField,
        replaceDetachedUpload,
        reset,
        resolveNote,
        rowActionsSuppressed,
        rowMenu,
        save,
        saveState,
        savedAt,
        searchRef,
        searchRefNarrow,
        searchSnippets,
        selectAnchorRef,
        setActiveFolder,
        setActiveId,
        setActiveMenuAnchor,
        setActiveTag,
        setAppearanceFolderId,
        setAttManagerOpen,
        setBacklinkAnchor,
        setBacklinksOpen,
        setBulkDeleteOpen,
        setChecked,
        setDraft,
        setDraggingNoteId,
        setExportAnchor,
        setExportPick,
        setGraphOpen,
        setLightbox,
        setListCollapsed,
        setLiveRender,
        setMiddleHidden,
        setMobileDetail,
        setMoveDrawerNoteId,
        setMultiSelect,
        setNavDrawerOpen,
        setOutlineActiveLine,
        setOutlineOpen,
        setPane,
        setRemoveTarget,
        setRowActionsSuppressed,
        setRowMenu,
        setSettingsOpen,
        setShareId,
        setSideDraft,
        setSideLiveRender,
        setSideMode,
        setSideSplitRatio,
        setSortAnchor,
        setSortKey,
        setSplitRatio,
        setTagColorId,
        setTagPick,
        setUiSettings,
        setView,
        settingsOpen,
        shareApi,
        siteLinkApi,
        sideDirty,
        sideDraft,
        sideId,
        sideLiveRender,
        sideMode,
        sideNote,
        sideRef,
        sideSaveState,
        sideSavedAt,
        sideShortcutActions,
        sideSplitBoxRef,
        sideSplitRatio,
        sideSplitRatioRef,
        sideTick,
        sideTools,
        sortAnchor,
        sortKey,
        splitBoxRef,
        splitRatio,
        splitRatioRef,
        startCreateInFolder,
        openTemplatePicker,
        startDrag,
        startSideSplitDrag,
        startSplitDrag,
        submitNamePrompt,
        submitRemove,
        switchTo,
        syncPreviewScroll,
        tagColorByName,
        tagColorId,
        tagCounts,
        tagPick,
        tags,
        textareaRef,
        tick,
        toggleChecked,
        tools,
        trashedNotes,
        uiSettings,
        uploadApi,
        uploadFileForSideEditor,
        uploadImageForEditor,
        userClearedRef,
        view,
        viewCounts,
        visibleIds,
        wordCount,
        zenMode,
        setZenMode,
    }), [
        bindSiteNoteId,
        setBindSiteNoteId,
        accountName,
        active,
        activeFolder,
        activeFolderName,
        activeId,
        activeMenuAnchor,
        activeTag,
        activeTagNames,
        appearanceFolderId,
        askName,
        attManagerOpen,
        attachmentRefCounts,
        backlinks,
        backlinksOpen,
        backupApi,
        boundSite,
        boundSiteMissing,
        bp,
        bulkArchive,
        bulkDelete,
        bulkDeleteOpen,
        charCount,
        checked,
        checkedNotes,
        closeNamePrompt,
        closeRemove,
        closeRowMenu,
        closeSide,
        completionSources,
        copyText,
        dirty,
        draft,
        draggingNoteId,
        emptyArt,
        emptyCopy,
        exitMultiSelect,
        exportAllData,
        exportAllZip,
        exportAnchor,
        exportHtmlOne,
        exportOne,
        exportPdfOne,
        exportPick,
        exportTarget,
        filtered,
        folderCounts,
        folderTags,
        folders,
        handleAttach,
        handleOpenEmbedNote,
        handleSideToggleTask,
        handleToggleTask,
        handleUpload,
        highlightRanges,
        importNotesFile,
        jumpToNote,
        jumpToOffset,
        keyword,
        lazyListGroups,
        listCollapsed,
        listGroups,
        listHidden,
        listW,
        liveRender,
        liveRenderer,
        mainShortcutActions,
        menuClosing,
        moveDrawerNoteId,
        multiSelect,
        namePrompt,
        narrowLayout,
        navW,
        noteLink,
        noteTags,
        noteWordTotal,
        notes,
        notesCommands,
        notesInFolder,
        onClose,
        onCreate,
        onDatasetChanged,
        onDelete,
        onEmptyTrash,
        onNotify,
        onOpenBoundSite,
        onPurgeTrashed,
        onRestoreTrashed,
        onToggleArchive,
        onTogglePin,
        onToggleStar,
        onUpdate,
        openAttachmentFromEditor,
        openInSide,
        openNote,
        openRevisions,
        outgoingLinks,
        outline,
        outlineActiveLine,
        outlineOpen,
        pane,
        pinnedCount,
        previewFeatures,
        previewScrollRef,
        removeTarget,
        renderSearchField,
        replaceDetachedUpload,
        reset,
        resolveNote,
        rowActionsSuppressed,
        rowMenu,
        save,
        saveState,
        savedAt,
        searchRef,
        searchRefNarrow,
        searchSnippets,
        selectAnchorRef,
        setActiveFolder,
        setActiveId,
        setActiveMenuAnchor,
        setActiveTag,
        setAppearanceFolderId,
        setAttManagerOpen,
        setBacklinkAnchor,
        setBacklinksOpen,
        setBulkDeleteOpen,
        setChecked,
        setDraft,
        setDraggingNoteId,
        setExportAnchor,
        setExportPick,
        setGraphOpen,
        setLightbox,
        setListCollapsed,
        setLiveRender,
        setMiddleHidden,
        setMobileDetail,
        setMoveDrawerNoteId,
        setMultiSelect,
        setNavDrawerOpen,
        setOutlineActiveLine,
        setOutlineOpen,
        setPane,
        setRemoveTarget,
        setRowActionsSuppressed,
        setRowMenu,
        setSettingsOpen,
        setShareId,
        setSideDraft,
        setSideLiveRender,
        setSideMode,
        setSideSplitRatio,
        setSortAnchor,
        setSortKey,
        setSplitRatio,
        setTagColorId,
        setTagPick,
        setUiSettings,
        setView,
        settingsOpen,
        shareApi,
        siteLinkApi,
        sideDirty,
        sideDraft,
        sideId,
        sideLiveRender,
        sideMode,
        sideNote,
        sideRef,
        sideSaveState,
        sideSavedAt,
        sideShortcutActions,
        sideSplitBoxRef,
        sideSplitRatio,
        sideSplitRatioRef,
        sideTick,
        sideTools,
        sortAnchor,
        sortKey,
        splitBoxRef,
        splitRatio,
        splitRatioRef,
        startCreateInFolder,
        openTemplatePicker,
        startDrag,
        startSideSplitDrag,
        startSplitDrag,
        submitNamePrompt,
        submitRemove,
        switchTo,
        syncPreviewScroll,
        tagColorByName,
        tagColorId,
        tagCounts,
        tagPick,
        tags,
        textareaRef,
        tick,
        toggleChecked,
        tools,
        trashedNotes,
        uiSettings,
        uploadApi,
        uploadFileForSideEditor,
        uploadImageForEditor,
        userClearedRef,
        view,
        viewCounts,
        visibleIds,
        wordCount,
        zenMode,
        setZenMode,
    ]);

    // 移动端「左边缘右滑返回列表」：只有编辑屏、起手在左边缘 20px 内才接管，
    // 避免和编辑器正文的横向滚动/选字冲突。桌面和 tablet 不注册。
    const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
    const handleEdgeTouchStart = (event: React.TouchEvent) => {
        if (bp !== "mobile" || !mobileDetail) return;
        const touch = event.touches[0];
        if (!touch || touch.clientX > 20) return;
        swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
    };
    const handleEdgeTouchEnd = (event: React.TouchEvent) => {
        const start = swipeStartRef.current;
        swipeStartRef.current = null;
        if (!start || bp !== "mobile" || !mobileDetail) return;
        const touch = event.changedTouches[0];
        if (!touch) return;
        if (touch.clientX - start.x >= 64 && Math.abs(touch.clientY - start.y) <= 40) {
            setMobileDetail(false);
        }
    };

    const navInner = useMemo(() => <NotesNavPanel accountName={paneBase.accountName} activeFolder={paneBase.activeFolder} activeId={paneBase.activeId} activeTag={paneBase.activeTag} askName={paneBase.askName} attManagerOpen={paneBase.attManagerOpen} exitMultiSelect={paneBase.exitMultiSelect} folderCounts={paneBase.folderCounts} folderTags={paneBase.folderTags} folders={paneBase.folders} jumpToNote={paneBase.jumpToNote} keyword={paneBase.keyword} listCollapsed={paneBase.listCollapsed} narrowLayout={paneBase.narrowLayout} noteTags={paneBase.noteTags} notes={paneBase.notes} notesInFolder={paneBase.notesInFolder} onClose={paneBase.onClose} onCreate={paneBase.onCreate} onUpdate={paneBase.onUpdate} openTemplatePicker={paneBase.openTemplatePicker} renderSearchField={paneBase.renderSearchField} searchRef={paneBase.searchRef} setActiveFolder={paneBase.setActiveFolder} setActiveTag={paneBase.setActiveTag} setAppearanceFolderId={paneBase.setAppearanceFolderId} setAttManagerOpen={paneBase.setAttManagerOpen} setListCollapsed={paneBase.setListCollapsed} setMiddleHidden={paneBase.setMiddleHidden} setNavDrawerOpen={paneBase.setNavDrawerOpen} setRemoveTarget={paneBase.setRemoveTarget} setRowMenu={paneBase.setRowMenu} setSettingsOpen={paneBase.setSettingsOpen} setTagColorId={paneBase.setTagColorId} setView={paneBase.setView} startCreateInFolder={paneBase.startCreateInFolder} tagCounts={paneBase.tagCounts} tags={paneBase.tags} uploadApi={paneBase.uploadApi} view={paneBase.view} viewCounts={paneBase.viewCounts} />, [paneBase]);

    const paneCtx: NotesPageCtx = useMemo(() => ({ ...paneBase, navInner }), [paneBase, navInner]);
    return (
        // 附件预览弹窗的控制器（2026-10-19）：正文渲染层（markdownToReact）隔着好几层，
        // 靠 context 才能「点链接 → 开这里这个弹窗」，不必把回调一路透传下去。
        // ⚠️ value 必须稳定（useMemo 空依赖）：一变就会让整棵预览子树重渲染。
        <AttachmentPreviewProvider value={previewController}>
            <Box
                ref={pageRef}
                data-notes-root=''
                onTouchStart={handleEdgeTouchStart}
                onTouchEnd={handleEdgeTouchEnd}
                sx={{
                    position: "fixed",
                    inset: 0,
                    // ⚠️ 必须显式铺到 100vw，光靠 `inset: 0` 铺不满。
                    // `scrollbar-gutter: stable`（src/index.css）让 html 和 body 各留一条
                    // 恒定 10px 的滚动条槽位；fixed 层的 containing block 是 **html 的内容盒**，
                    // 所以 inset:0 只得到视口宽减 10 —— 剩下那道 10px 的缝里，
                    // 底下还挂着的主界面（极光背景层）就从缝里冒出一条来。
                    // 这就是真机上看到的「右边显示了一点」。100vw 把槽位一起盖住。
                    width: "100vw",
                    // 明确禁止这一层滚动：它是整页，**页面级滚动条本身就是缺陷**
                    //（该滚的是预览区内部）。之前某一层漏了 minHeight: 0，内容顶出视口、
                    // 连带 body 出现滚动条；inset + overflow 才彻底按住。
                    overflow: "hidden",
                    zIndex: (t: { zIndex: { modal: number } }) => t.zIndex.modal,
                    display: "flex",
                    // ⚠️ 2026-10-07 改为**横向**：顶栏只压在最左边的导航列上方（inkstone 布局），
                    // 中栏列表与编辑区各自带头部、直达页面顶部 —— 全宽顶栏会把三栏都压低一截，
                    // 而顶栏上那排按钮实际只对「当前编辑的这篇」有意义，摆在页首纯属浪费纵深。
                    // ⚠️ 2026-10-08：tablet 改成**列**方向 —— 顶部多一条 44px 全宽栏
                    // （「导航栏」按钮 + 搜索，inkstone AppShell 的顶栏同位），下面才是三栏行。
                    // 桌面 / mobile 仍是 row：顶栏只压在最左导航列上方。
                    flexDirection: bp === "tablet" ? "column" : "row",
                    // 「背景色」设置：暖白（纸感）/ 纯白。深色模式下「暖白」不成立，
                    // 照旧走主题默认色 —— 否则会得到一块刺眼的白底配深色文字。
                    bgcolor: (t: { palette: { mode: string; background: { default: string; paper: string } } }) =>
                        uiSettings.bgcolor === "pure"
                            ? t.palette.background.paper
                            : t.palette.mode === "light"
                                ? "#faf8f1"
                                : t.palette.background.default,
                }}
                // 「界面密度」与「强调色」都作用在整个记事本根元素上：
                // 强调色用 --accent（页内选中态/图标），密度用 data 属性（index.css 里收紧行距）
                data-notes-density={uiSettings.density}
                // 光标配色：只把枚举名交给 CSS，色值（含 SVG 指针 URI）全在 index.css。
                // theme 档没有对应规则，自然落回默认蓝（亮/暗自动切换）。
                data-notes-caret={uiSettings.caretColor}
                // 空串 = 跟随主题 → 注入 var(--notes-accent)，由 index.css 按亮/暗分态给值
                //（亮 #a03c32 压亮纸面达标；暗 #d18276 —— 2026-10-31 才达标：
                // 旧暗值 #c96e60 压「列表选中项 12% 淡底」实测 4.25:1，小字线 4.5 没过，
                // 之前暗色扫描主题漂移、量的其实是亮色，这处一直假绿，那次修扫描才暴露）。
                // 这里**不能**写死一个具体色：过去默认的 #b0433a 在暖白底 4.18:1、
                // 暗底 3.19:1，默认外观本身就是不达标的（2026-10-24 扩审计面时抓到）。
                // 用 var() 而不是在 JS 里判断亮暗，是为了让主题切换时不必重渲这一层。
                style={
                    {
                        "--accent": uiSettings.accent || "var(--notes-accent)",
                    } as React.CSSProperties
                }
            >
                {/* 弹窗 / 浮层集合（2026-12 大文件拆分搬进 NotesShellOverlays.tsx）：分享对话框、
                设置层、模板菜单、图谱、附件管理器 / 预览、命令面板、快捷键、版本历史、
                图片灯箱、反向链接菜单。原样搬家，DOM 锚点与文案不变。 */}
                <NotesShellOverlays
                    {...{
                        active, activeId, attachmentRefCounts, attManagerOpen, backlinkAnchor, backlinks,
                        createFromTemplate, doRestoreRevision, draft, folderTags, folders, graphOpen,
                        imageFailed, imageScale, jumpToNote, lightbox, lightboxRef, loadRevisionContent,
                        noteTags, notes, notesCmdOpen, notesCommands, onCreate, onDatasetChanged, onNotify,
                        outgoingLinks, previewTarget, recentNoteIds, revisions, revisionsError, revisionsOpen,
                        setActiveFolder, setActiveTag, setAttManagerOpen, setBacklinkAnchor, setGraphOpen,
                        setImageFailed, setImageScale, setLightbox, setNotesCmdOpen, setPreviewTarget,
                        setRevisions, setRevisionsOpen, setShareId, setShortcutsOpen, setTemplatePick, setView,
                        shareApi, shareId, shortcutsOpen, tags, templatePick, uploadApi,
                    }}
                    paneCtx={paneCtx}
                />

                {/* ⚠️ tablet（768~1180）：44px 全宽顶栏（inkstone AppShell 同款）——
                左边「导航栏」按钮开/关 272px 左侧抽屉（内容与桌面导航列同源），
                右边搜索框（与 mobile 列表列头部那份互斥挂载，共用 searchRefNarrow）。
                专注模式（A9）下整条顶栏也让位：外围一概不露，只留正文。 */}
                {bp === "tablet" && !zenMode && (
                    <Box
                        data-tablet-bar='1'
                        sx={{
                            display: "flex",
                            alignItems: "center",
                            gap: 1,
                            px: 1.5,
                            height: 44,
                            flexShrink: 0,
                            bgcolor: "var(--bg-sunken)",
                            borderBottom: "1px solid var(--neutral-hairline)",
                        }}
                    >
                        <IconButton
                            size='small'
                            aria-label='导航栏'
                            data-tool='nav-drawer'
                            onClick={() => setNavDrawerOpen(o => !o)}
                        >
                            <MenuIcon fontSize='small' />
                        </IconButton>
                        <Box sx={{ width: "min(360px, 60%)", pt: 0.5 }}>
                            {renderSearchField(searchRefNarrow)}
                        </Box>
                        {/* 返回箭头贴**整页右上角**（2026-10-09 用户明确）：
                        不能放在抽屉/最左栏的头部 —— 顶栏最右端才是页面右上角。 */}
                        <IconButton
                            size='small'
                            aria-label='返回导航站'
                            data-tool='back-out'
                            onClick={onClose}
                            sx={{ ml: "auto" }}
                        >
                            {/* ⚠️ 箭头**朝左**（2026-10-09 用户明确）：这是「返回导航站」，
                            用 ArrowBackIcon 原方向，不要 scaleX(-1) 翻成朝右。 */}
                            <ArrowBackIcon fontSize='small' />
                        </IconButton>
                    </Box>
                )}

                {/* 主体：desktop 三栏并排；tablet 收掉导航列；mobile 在「列表 / 编辑」之间切。
                ⚠️ 2026-10-07：原来这里靠 MUI 的 `md:`（900px）做两屏切换，
                但三栏宽度是写死的像素、又没有断点，缩放一放大（CSS 视口 < 900）
                编辑区就被压成 0 宽 —— 整块看不见（用户报「右边内容超出不可见」）。
                现在改成用 usePanelBreakpoint 的三档（1180 / 768），与 inkstone 一致。 */}
                {/* ⚠️ minWidth: 0 不能少（2026-10-07 用户报「编辑区有代码时右边超出范围」）。
                flex 子项的 `min-width` 默认是 `auto`，意思是「至少撑到内容的 min-content」。
                于是一个超长代码块的 `<pre>`（本该自己横向滚动）会把**这一整行**顶宽：
                真机量到 1080 视口下这一行被顶到 **1209px**、编辑区 992px，
                于是工具栏右端、状态栏、「分栏」按钮全被推出屏幕（46 个元素越界）。
                注入 min-width:0 后编辑区立刻回到 863px（= 1080 − 左栏 217），正好。
                inkstone 那边每个 flex 容器都显式写了 min-w-0，就是这个原因。 */}
                <Box sx={{ flex: 1, display: "flex", minHeight: 0, minWidth: 0 }}>
                    {/* 左栏**不能**加 flex:1 —— 它内部已经定宽了（flexShrink:0）。
                    外层再来一个 flex:1，容器会被 flex 撑开，而里面的列表是定宽的，
                    剩下的就是「中间那块空白」。宽度只由内层决定：flex: 0 0 auto。
                    ⚠️ 专注模式（A9）下整块左区（导航列 + 列表列）**不渲染**（条件渲染，
                    不是 display:none —— 卸载掉连里面的副作用都停掉：图标批量请求、
                    搜索防抖、SWR 校准，一样都不该在「只留正文」的时候还活着）。
                    退出即原样恢复，各列宽度/折叠态都没动过。 */}
                    {!zenMode && (
                        <Box
                            sx={{
                                // mobile：两屏切换（列表 ⇄ 编辑）；tablet/desktop：常驻。
                                // ⚠️ tablet 关中栏（middleHidden）后整个左区让位给编辑区
                                // （inkstone 的 showList = !listCollapsed）。导航走顶部栏
                                // 「导航栏」按钮手动开 —— 不要自动弹抽屉（2026-10-09 用户明确）。
                                display:
                                    (bp === "mobile" && mobileDetail) || (bp === "tablet" && middleHidden)
                                        ? "none"
                                        : "flex",
                                flex: "0 0 auto",
                                minWidth: 0,
                                minHeight: 0,
                            }}
                        >
                            <NotesListPane activeFolder={paneCtx.activeFolder} activeId={paneCtx.activeId} activeTag={paneCtx.activeTag} bp={paneCtx.bp} bulkArchive={paneCtx.bulkArchive} checked={paneCtx.checked} checkedNotes={paneCtx.checkedNotes} dirty={paneCtx.dirty} draggingNoteId={paneCtx.draggingNoteId} emptyArt={paneCtx.emptyArt} emptyCopy={paneCtx.emptyCopy} exitMultiSelect={paneCtx.exitMultiSelect} filtered={paneCtx.filtered} highlightRanges={paneCtx.highlightRanges} keyword={paneCtx.keyword} lazyListGroups={paneCtx.lazyListGroups} listCollapsed={paneCtx.listCollapsed} listGroups={paneCtx.listGroups} listHidden={paneCtx.listHidden} listW={paneCtx.listW} menuClosing={paneCtx.menuClosing} multiSelect={paneCtx.multiSelect} narrowLayout={paneCtx.narrowLayout} navInner={paneCtx.navInner} navW={paneCtx.navW} setNavDrawerOpen={paneCtx.setNavDrawerOpen} noteTags={paneCtx.noteTags} notes={paneCtx.notes} notesCommands={paneCtx.notesCommands} onClose={paneCtx.onClose} onEmptyTrash={paneCtx.onEmptyTrash} onPurgeTrashed={paneCtx.onPurgeTrashed} onRestoreTrashed={paneCtx.onRestoreTrashed} openNote={paneCtx.openNote} openTemplatePicker={paneCtx.openTemplatePicker} pinnedCount={paneCtx.pinnedCount} renderSearchField={paneCtx.renderSearchField} reset={paneCtx.reset} rowActionsSuppressed={paneCtx.rowActionsSuppressed} rowMenu={paneCtx.rowMenu} searchRefNarrow={paneCtx.searchRefNarrow} searchSnippets={paneCtx.searchSnippets} selectAnchorRef={paneCtx.selectAnchorRef} setBulkDeleteOpen={paneCtx.setBulkDeleteOpen} setChecked={paneCtx.setChecked} setDraggingNoteId={paneCtx.setDraggingNoteId} setListCollapsed={paneCtx.setListCollapsed} setMiddleHidden={paneCtx.setMiddleHidden} setMultiSelect={paneCtx.setMultiSelect} setRowActionsSuppressed={paneCtx.setRowActionsSuppressed} setRowMenu={paneCtx.setRowMenu} setSortAnchor={paneCtx.setSortAnchor} startDrag={paneCtx.startDrag} switchTo={paneCtx.switchTo} tagColorByName={paneCtx.tagColorByName} tags={paneCtx.tags} toggleChecked={paneCtx.toggleChecked} trashedNotes={paneCtx.trashedNotes} uiSettings={paneCtx.uiSettings} view={paneCtx.view} visibleIds={paneCtx.visibleIds} />
                        </Box>
                    )}
                    {/* 右栏占满剩余空间。minHeight:0 同样要加：缺了它，内部内容会把这层
                    撑高、进而把最外层的 fixed 容器顶出视口 —— 表现就是页面级滚动条。
                    ⚠️ 外层改成了**列**方向：编辑区本体在上，移动端的「回到列表」压在底下
                    （根容器 2026-10-07 起是 row，这条不能再挂在根上，否则会横着排到右边）。 */}
                    <Box
                        sx={{
                            // mobile 且没打开笔记时，右边不占位（否则会把 0 宽的 flex 项
                            // 留在行里，列表被挤窄）。tablet/desktop 永远显示。
                            // ⚠️ 专注模式（A9）下 mobile 也要显示编辑区：zenMode 进得去，
                            // 就得看得见里面的内容（mobileDetail 此时可能还是 false）。
                            display: bp === "mobile" && !mobileDetail && !zenMode ? "none" : "flex",
                            flex: 1,
                            minWidth: 0,
                            minHeight: 0,
                            flexDirection: "column",
                        }}
                    >
                        <Box
                            ref={paneRowRef}
                            data-pane-row={sideResizing ? "resizing" : undefined}
                            sx={{
                                flex: 1,
                                display: "flex",
                                minHeight: 0,
                                minWidth: 0,
                                // 拖动过程中禁掉选中，否则鼠标一划会整片选中文字
                                userSelect: sideResizing ? "none" : undefined,
                            }}
                        >
                            {/* 侧边编辑器打开时主编辑器让出一半（两个文档同时编辑，inkstone 的分屏）
                            ⚠️ 判据用 sideNote（= 侧边那条笔记真的还在），不能用 sideId：
                            侧边那条被删掉/回收后 sideId 还留着，按它分屏会让主编辑区
                            白白让出一半、右边空着一条（2026-10-06）
                            ⚠️ 比例可拖（2026-10-07 用户要求）：默认 50/50，中间那条缝能拖，
                            拖完记住（notes.paneRatio）；双击回 50/50。 */}
                            <Box
                                data-pane-divider={sideNote !== null ? "drag" : undefined}
                                sx={{
                                    // ⚠️ 宽度必须写成 `0 0 auto` + 百分比，**不能**写 `1 1 X%`。
                                    // `1 1 X%` 的两个 flex-basis 加起来正好 100%，再加上中间那条
                                    // 9px 把手就超了 → 浏览器按 shrink 因子回缩两栏，
                                    // 而侧栏里那台编辑器的 min-content 宽度会参与回缩计算，
                                    // 于是「点一下侧边的分栏、内容重排、分割线就跳一下」。
                                    // inkstone 的写法是左栏 `width: X%`、右栏 `flex: 1`：
                                    // 左栏宽度**只由比例决定**，右栏吃剩下的，分割线位置恒定。
                                    ...(sideNote !== null
                                        ? { flex: "0 0 auto", width: `${paneRatio * 100}%` }
                                        : { flex: 1 }),
                                    minWidth: 0,
                                    minHeight: 0,
                                    display: "flex",
                                }}
                            >
                                <NotesEditorPane {...paneCtx} />
                            </Box>
                            {sideNote !== null && !zenMode && (
                                <ColResizeHandle
                                    label='拖动调整两栏的比例（双击回到对半）'
                                    onDrag={startPaneDrag}
                                    onReset={resetPaneRatio}
                                    onNudge={nudgePaneRatio}
                                    ratio={paneRatio}
                                />
                            )}
                            {/* 专注模式（A9）下侧边编辑器也让位：分屏是「两篇对照着改」的
                            场景，与「只留一篇安静写」互斥。sideNote 状态不动，
                            退出专注自然回来。 */}
                            {sideNote && !zenMode ? <NotesSidePane {...paneCtx} /> : null}
                        </Box>
                        {/* 移动端从编辑态回列表。
                        ⚠️ 同样不能用 `md:`（900px）：两屏切换现在由 bp === "mobile"（768）
                        决定，按钮要跟它**同一个判据**，否则会出现「按钮在、列表也在」的矛盾态。
                        ⚠️ 专注模式（A9）下不渲染：列表列整个卸载了，「回到列表」没有去处，
                        要回去先退出专注（Esc 或标题行那颗退出键）。 */}
                        {mobileDetail && bp === "mobile" && !zenMode && (
                            <Box sx={{ display: "flex", p: 1, borderTop: "1px solid var(--neutral-border)", flexShrink: 0 }}>
                                <Button
                                    startIcon={<EditIcon />}
                                    onClick={() => setMobileDetail(false)}
                                    size='small'
                                >
                                    回到列表
                                </Button>
                            </Box>
                        )}
                    </Box>
                </Box>

                {/* 窄屏导航抽屉（inkstone AppShell 同款）：272px 左侧滑出，内容与
                桌面导航列同源（navInner）。tablet 由顶部「导航栏」按钮开；mobile
                （<768）由列表头「笔记导航」按钮开（2026-12-17 补：之前只给 tablet，
                手机用户够不到附件/设置/文件夹/标签）。抽屉里点视图 / 文件夹 / 笔记
                会自带 setNavDrawerOpen(false)。 */}
                <Drawer
                    anchor='left'
                    open={(bp === "tablet" || bp === "mobile") && navDrawerOpen}
                    onClose={() => setNavDrawerOpen(false)}
                    slotProps={{
                        paper: {
                            sx: {
                                width: 272,
                                // ⚠️ 必须用**实底色**，不能用 --bg-sunken：它是 rgba(15,23,42,0.035)
                                // 的近透明色，做内嵌列的背景没问题，做浮层纸面会让整个抽屉
                                // 透明（2026-10-08 用户报「页面透明虚化」）。
                                bgcolor: (t: { palette: { mode: string } }) =>
                                    t.palette.mode === "light" ? "#eef1f5" : "#171b26",
                            },
                        },
                        backdrop: {
                            // 遮罩用深色实色，不用毛玻璃（导航站的全局样式会给浮层加
                            // backdrop-filter，叠在记事本上就成了「透明虚化」）。
                            sx: {
                                backgroundColor: "var(--scrim)",
                                backdropFilter: "none !important",
                            },
                        },
                    }}
                >
                    <Box
                        data-nav-drawer='1'
                        sx={{
                            width: "100%",
                            height: "100%",
                            display: "flex",
                            flexDirection: "column",
                            py: 1,
                            overflow: "hidden",
                            bgcolor: "transparent",
                        }}
                    >
                        <NotesNavPanel accountName={paneCtx.accountName} activeFolder={paneCtx.activeFolder} activeId={paneCtx.activeId} activeTag={paneCtx.activeTag} askName={paneCtx.askName} attManagerOpen={paneCtx.attManagerOpen} exitMultiSelect={paneCtx.exitMultiSelect} folderCounts={paneCtx.folderCounts} folderTags={paneCtx.folderTags} folders={paneCtx.folders} jumpToNote={paneCtx.jumpToNote} keyword={paneCtx.keyword} listCollapsed={paneCtx.listCollapsed} narrowLayout={paneCtx.narrowLayout} noteTags={paneCtx.noteTags} notes={paneCtx.notes} notesInFolder={paneCtx.notesInFolder} onClose={paneCtx.onClose} onCreate={paneCtx.onCreate} onUpdate={paneCtx.onUpdate} openTemplatePicker={paneCtx.openTemplatePicker} renderSearchField={paneCtx.renderSearchField} searchRef={paneCtx.searchRef} setActiveFolder={paneCtx.setActiveFolder} setActiveTag={paneCtx.setActiveTag} setAppearanceFolderId={paneCtx.setAppearanceFolderId} setAttManagerOpen={paneCtx.setAttManagerOpen} setListCollapsed={paneCtx.setListCollapsed} setMiddleHidden={paneCtx.setMiddleHidden} setNavDrawerOpen={paneCtx.setNavDrawerOpen} setRemoveTarget={paneCtx.setRemoveTarget} setRowMenu={paneCtx.setRowMenu} setSettingsOpen={paneCtx.setSettingsOpen} setTagColorId={paneCtx.setTagColorId} setView={paneCtx.setView} startCreateInFolder={paneCtx.startCreateInFolder} tagCounts={paneCtx.tagCounts} tags={paneCtx.tags} uploadApi={paneCtx.uploadApi} view={paneCtx.view} viewCounts={paneCtx.viewCounts} />
                    </Box>
                </Drawer>

                {/* 分类相关的弹窗：新建 / 重命名（NamePromptDialog）与删除二次确认
                （ConfirmDialog）。原来这些走的是 window.prompt / window.confirm ——
                样式突兀，且部分 WebView 直接拦掉，表现为「点了没反应」。 */}
                <NotesConfirmLayer {...paneCtx} />
            </Box>
        </AttachmentPreviewProvider>
    );
}
