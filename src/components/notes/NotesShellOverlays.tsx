// src/components/notes/NotesShellOverlays.tsx
// 记事本的弹窗 / 浮层集合（2026-12 大文件拆分，从 NotesPageShell.tsx 原样搬出）：
// 分享对话框、设置层（NotesOverlayLayer）、模板菜单、图谱、附件管理器 / 预览、
// 命令面板、快捷键、版本历史、图片灯箱、反向链接菜单。
// ⚠️ 只做搬家，JSX / 文案 / 注释 / 属性一字未改；DOM 锚点（data-lightbox*、
// data-backlinks*）与 a11y 测试照旧命中。
// ⚠️ 无颜色字面量（硬编码色守卫不需要豁免）；弹窗圆角走主题。
import CloseIcon from "@mui/icons-material/Close";
import LinkIcon from "@mui/icons-material/Link";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Typography from "@mui/material/Typography";
import AttachmentManager from "../AttachmentManager";
import AttachmentPreviewDialog from "../AttachmentPreviewDialog";
import NoteGraphDialog from "../NoteGraphDialog";
import NotesCommandPalette from "../NotesCommandPalette";
import NoteShareDialog from "../NoteShareDialog";
import NotesShortcutsDialog from "../NotesShortcutsDialog";
import NoteVersionHistoryDialog from "../NoteVersionHistoryDialog";
import NoteTemplateMenu from "./NoteTemplateMenu";
import NotesOverlayLayer from "./NotesOverlayLayer";
import type { NotesPageCtx } from "./notesPageCtx";
import type { useNotesPageModel } from "./useNotesPageModel";

type ShellModel = ReturnType<typeof useNotesPageModel>;

export type NotesShellOverlaysProps = Pick<
    ShellModel,
    | "active"
    | "activeId"
    | "attachmentRefCounts"
    | "attManagerOpen"
    | "backlinkAnchor"
    | "backlinks"
    | "createFromTemplate"
    | "doRestoreRevision"
    | "draft"
    | "folderTags"
    | "folders"
    | "graphOpen"
    | "imageFailed"
    | "imageScale"
    | "jumpToNote"
    | "lightbox"
    | "lightboxRef"
    | "loadRevisionContent"
    | "noteTags"
    | "notes"
    | "notesCmdOpen"
    | "notesCommands"
    | "onCreate"
    | "onDatasetChanged"
    | "onNotify"
    | "outgoingLinks"
    | "previewTarget"
    | "recentNoteIds"
    | "revisions"
    | "revisionsError"
    | "revisionsOpen"
    | "setActiveFolder"
    | "setActiveTag"
    | "setAttManagerOpen"
    | "setBacklinkAnchor"
    | "setGraphOpen"
    | "setImageFailed"
    | "setImageScale"
    | "setLightbox"
    | "setNotesCmdOpen"
    | "setPreviewTarget"
    | "setRevisions"
    | "setRevisionsOpen"
    | "setShareId"
    | "setShortcutsOpen"
    | "setTemplatePick"
    | "setView"
    | "shareApi"
    | "shareId"
    | "shortcutsOpen"
    | "tags"
    | "templatePick"
    | "uploadApi"
> & {
    /** 页面上下文：设置层（NotesOverlayLayer）整包吃它 */
    paneCtx: NotesPageCtx;
};

export default function NotesShellOverlays({ paneCtx, ...rest }: NotesShellOverlaysProps) {
    const {
        active,
        activeId,
        attachmentRefCounts,
        attManagerOpen,
        backlinkAnchor,
        backlinks,
        createFromTemplate,
        doRestoreRevision,
        draft,
        folderTags,
        folders,
        graphOpen,
        imageFailed,
        imageScale,
        jumpToNote,
        lightbox,
        lightboxRef,
        loadRevisionContent,
        noteTags,
        notes,
        notesCmdOpen,
        notesCommands,
        onCreate,
        onDatasetChanged,
        onNotify,
        outgoingLinks,
        previewTarget,
        recentNoteIds,
        revisions,
        revisionsError,
        revisionsOpen,
        setActiveFolder,
        setActiveTag,
        setAttManagerOpen,
        setBacklinkAnchor,
        setGraphOpen,
        setImageFailed,
        setImageScale,
        setLightbox,
        setNotesCmdOpen,
        setPreviewTarget,
        setRevisions,
        setRevisionsOpen,
        setShareId,
        setShortcutsOpen,
        setTemplatePick,
        setView,
        shareApi,
        shareId,
        shortcutsOpen,
        tags,
        templatePick,
        uploadApi,
    } = rest;
    return (
        <>
        {shareId !== null && shareApi && (
            <NoteShareDialog
                key={shareId}
                id={shareId}
                api={shareApi}
                noteTitle={notes.find(n => n.id === shareId)?.title}
                onClose={() => setShareId(null)}
            />
        )}
        {/* 设置：记事本自己的外观 / 编辑器设置（不是导航站那个弹窗） */}
        <NotesOverlayLayer {...paneCtx} />
        {/* 「新建笔记」的模板选择（B3）：中栏头部 / 空态 / 左栏文件夹标题旁
        三处按钮都开这一个菜单，落点用当前选中文件夹。 */}
        <NoteTemplateMenu
            open={templatePick !== null}
            anchorEl={templatePick?.el ?? null}
            onPick={id => void createFromTemplate(id)}
            onClose={() => setTemplatePick(null)}
        />
        <NoteGraphDialog
            folders={folders}
            tags={tags}
            noteTags={noteTags}
            open={graphOpen}
            onCreateNote={title => { void onCreate({ title }); setGraphOpen(false); }}
            notes={notes}
            activeId={activeId}
            onOpenNote={id => {
                setGraphOpen(false);
                void jumpToNote(id);
            }}
            onClose={() => setGraphOpen(false)}
        />

        {/* 全库待办面板已按用户要求彻底去掉（2026-10-19）；正文里的
        `- [ ]` 勾选能力不受影响（预览 / 源码两处照旧）。 */}

        {/* 附件管理器（2026-10-19 从设置 → 数据搬到这里常驻）：
        右下角滑出的抽屉（anchor='right'），列表 / 预览 / 重命名 / 删除 /
        清理都在里面自持。数据源与设置页那处**同一个** uploadApi，
        引用计数也共用 attachmentRefCounts，两处口径不会各算各的。
        ⚠️ 只在三个方法都齐时才挂：老部署没有对应端点时不该出现入口
        （上面那行 NavRow 已经用 listAttachments 做过门控，这里再兜一次）。 */}
        {attManagerOpen && uploadApi?.listAttachments && uploadApi?.deleteAttachment && (
            <AttachmentManager
                open
                onClose={() => setAttManagerOpen(false)}
                mgr={{
                    list: () => uploadApi.listAttachments!(),
                    remove: async id => {
                        await uploadApi.deleteAttachment!(id);
                    },
                    prune: uploadApi.pruneAttachments
                        ? () => uploadApi.pruneAttachments!()
                        : undefined,
                    upload: uploadApi.uploadAttachment
                        ? (file: File) => uploadApi.uploadAttachment(file).then(() => undefined)
                        : undefined,
                }}
                countRefs={id => attachmentRefCounts.get(id) ?? 0}
                onNotify={onNotify}
                onPreview={file => setPreviewTarget({ id: file.id, filename: file.filename, mime: file.mime })}
            />
        )}

        {/* 附件预览 / 编辑弹窗（2026-10-19）：正文点链接与附件管理器点文件名
        共用这一个。能力按「有没有方法」降级 —— 老部署只有只读预览。 */}
        <AttachmentPreviewDialog
            target={previewTarget}
            onClose={() => setPreviewTarget(null)}
            onNotify={onNotify}
            onSaveContent={
                uploadApi?.updateAttachmentContent
                    ? (id, text) => uploadApi.updateAttachmentContent!(id, text).then(r => ({ size: r.size }))
                    : undefined
            }
            onRename={
                uploadApi?.renameAttachment
                    ? (id, filename) => uploadApi.renameAttachment!(id, filename)
                    : undefined
            }
            // 重命名会改正文里的链接文字 → 本地 notes 还是旧的，必须重拉，
            // 否则用户在这条笔记里再保存一次就把服务端的新名字覆盖回去了。
            onChanged={reason => {
                if (reason === "rename") void onDatasetChanged?.();
            }}
        />

        {/* 记事本命令面板（N1）：⌘K 打开。搜笔记/文件夹/标签 + 执行命令；
        远端 /search 命中带摘要并上浮；空查询给最近打开；无结果用输入建笔记。 */}
        <NotesCommandPalette
            open={notesCmdOpen}
            onClose={() => setNotesCmdOpen(false)}
            notes={notes}
            folders={folderTags?.folders ?? []}
            tags={folderTags?.tags ?? []}
            commands={notesCommands}
            recentNoteIds={recentNoteIds}
            onSearchRemote={folderTags?.onSearchRemote}
            onOpenNote={note => {
                if (note.id == null) return;
                void jumpToNote(note.id).then(switched => {
                    if (!switched) return;
                    setView("all");
                    setActiveFolder(null);
                    setActiveTag(null);
                });
            }}
            onOpenFolder={id => {
                setActiveFolder(id);
                setActiveTag(null);
                setView("all");
            }}
            onOpenTag={id => {
                setActiveTag(id);
                setActiveFolder(null);
                setView("all");
            }}
            onCreateNote={title => void onCreate({ title })}
        />
        <NotesShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        <NoteVersionHistoryDialog
            open={revisionsOpen}
            noteTitle={active?.title || ""}
            revisions={revisions}
            error={revisionsError}
            currentContent={draft?.content ?? active?.content ?? ""}
            onLoad={loadRevisionContent}
            onRestore={doRestoreRevision}
            onClose={() => {
                setRevisionsOpen(false);
                setRevisions(null);
            }}
        />

        {/* 图片灯箱（inkstone 的 Lightbox）：点预览里的图片放大看。
        ⚠️ Esc 关闭走 keydown 监听 —— 它是一个 portal 之外的 overlay，
        MUI Dialog 的 onClose 拿不到这里；点空白处也关（inkstone 同款）。 */}
        {lightbox && (
            <Box
                ref={lightboxRef}
                // tabIndex=-1：只能由脚本聚焦（焦点由脚本送进来 ≠ 它自己排队等 Tab）
                tabIndex={-1}
                data-lightbox='1'
                onWheel={e => {
                    if (e.ctrlKey || e.metaKey) {
                        e.preventDefault();
                        setImageScale(s => Math.max(0.3, Math.min(6, s - e.deltaY * 0.002)));
                    }
                }}
                role='dialog'
                aria-modal='true'
                aria-label={lightbox.alt || "图片预览"}
                onClick={() => setLightbox(null)}
                sx={{
                    position: "fixed",
                    inset: 0,
                    zIndex: 1300,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    p: 3,
                    bgcolor: "var(--scrim)",
                    cursor: "zoom-out",
                }}
            >
                <Box
                    component='img'
                    src={lightbox.src}
                    alt={lightbox.alt}
                    onError={() => setImageFailed(true)}
                    onClick={e => e.stopPropagation()}
                    onDoubleClick={() => setImageScale(s => s === 1 ? 2 : 1)}
                    style={{ transform: `scale(${imageScale})` }}
                    data-lightbox-img='1'
                    sx={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: 1 }}
                />
                <Box onClick={e => e.stopPropagation()} sx={{ position: "absolute", top: 12, left: 12, bgcolor: "background.paper", borderRadius: 1, p: 1 }}>
                    <Button disabled={imageFailed || imageScale <= 0.3} onClick={() => setImageScale(s => Math.max(0.3, s - 0.25))}>缩小</Button>
                    <Typography component='span' aria-live='polite'>{Math.round(imageScale * 100)}%</Typography>
                    <Button disabled={imageFailed || imageScale >= 6} onClick={() => setImageScale(s => Math.min(6, s + 0.25))}>放大</Button>
                    <Button component='a' href={lightbox.src} download target='_blank' rel='noreferrer'>下载原图</Button>
                    {imageFailed && <Typography role='status'>图片加载失败</Typography>}
                </Box>
                <Typography sx={{ position: "absolute", bottom: 16, color: "var(--on-scrim)", maxWidth: "80%" }} noWrap>{lightbox.alt}</Typography>
                <IconButton
                    aria-label='关闭图片预览'
                    data-lightbox-close='1'
                    onClick={e => {
                        e.stopPropagation();
                        setLightbox(null);
                    }}
                    sx={{ position: "absolute", top: 12, right: 12, color: "var(--on-scrim)" }}
                >
                    <CloseIcon fontSize='small' />
                </IconButton>
            </Box>
        )}

        {/* 反向链接面板：谁引用了这条笔记。上半是「链出去的」，
        下半是「链进来的」—— 两者都是纯前端算的，不查库。 */}
        <Menu
            open={Boolean(backlinkAnchor)}
            anchorEl={backlinkAnchor}
            onClose={() => setBacklinkAnchor(null)}
            slotProps={{ paper: { sx: { maxHeight: "min(380px, 45dvh)", overflowY: "auto", minWidth: 240 } } }}
        >
            <MenuItem disabled data-backlinks='outgoing-label'>
                链出去的笔记（{outgoingLinks.length}）
            </MenuItem>
            {outgoingLinks.length === 0 ? (
                <MenuItem disabled data-backlinks='outgoing-empty'>
                    正文里用 [[标题]] 链到别的笔记，就会出现在这里
                </MenuItem>
            ) : (
                outgoingLinks.map(n => (
                    <MenuItem
                        key={`out-${n.id}`}
                        data-backlink-target={n.id}
                        onClick={() => {
                            setBacklinkAnchor(null);
                            void jumpToNote(n.id);
                        }}
                    >
                        <LinkIcon fontSize='small' sx={{ mr: 1, fontSize: 16, opacity: 0.6 }} />
                        {n.title || "未命名笔记"}
                    </MenuItem>
                ))
            )}
            <Divider />
            <MenuItem disabled data-backlinks='incoming-label'>
                引用了这里的笔记（{backlinks.length}）
            </MenuItem>
            {backlinks.length === 0 ? (
                <MenuItem disabled data-backlinks='incoming-empty'>
                    还没有笔记链接到这里
                </MenuItem>
            ) : (
                backlinks.map(n => (
                    <MenuItem
                        key={`in-${n.id}`}
                        data-backlink-source={n.id}
                        onClick={() => {
                            setBacklinkAnchor(null);
                            void jumpToNote(n.id);
                        }}
                    >
                        <LinkOffIcon fontSize='small' sx={{ mr: 1, fontSize: 16, opacity: 0.6 }} />
                        {n.title || "未命名笔记"}
                    </MenuItem>
                ))
            )}
        </Menu>
        </>
    );
}
