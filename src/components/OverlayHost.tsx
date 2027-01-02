// src/components/OverlayHost.tsx
// 浮层与弹窗的挂载区：移动端底栏、命令面板、批量操作条、两处确认框、标签管理。
// 原来内联在 App.tsx 里 124 行。
//
// 这里全是「开关状态 + 对应回调」的接线，不含业务逻辑——每个被挂的东西本身
// 已经是独立组件了。抽出来的好处是 App 的渲染树能一眼看到主体，而不是被一堆
// 挂载点淹没。
import { lazy } from "react";
import { Menu, MenuItem, ListItemText } from "@mui/material";
import MobileTabBar from "./MobileTabBar";
import ConfirmDialog from "./ConfirmDialogGate";
// 下面六个都是「触发了才用得到」的浮层，所以走 lazy —— 它们外面已经套了 <Suspense>，
// 静态 import 会让那个 Suspense 永远不触发、包照样进首屏。
//
// BulkActionsGate 连同 useBulkActions / 批量条 / 批量删除确认一起按需下载：
// 平时首屏根本用不到它们，只有进入多选模式或确认批量删除时才挂载。
// 类型只用得到这几条，单独走 import type（编译期擦除，不会把组件本体拖回主包）。
import type { BulkActionsGateProps } from "./BulkActionsGate";
import type { BulkActionsParams } from "../hooks/useBulkActions";
import type { CommandPaletteGateProps } from "./CommandPaletteGate";
import type { BookmarkImportDialogGateProps } from "./BookmarkImportDialogGate";
import type { TagManagerDialogGateProps } from "./TagManagerDialogGate";
import type { AiConfigClient as AiConfigClientLike } from "./AiAssistantDialog";
import type { AiAssistant } from "../hooks/useAiAssistant";
import type { GroupWithSites } from "../types";
import type { DuplicateHit } from "../utils/duplicate";
import ChunkBoundary from "./ChunkBoundary";

// 命令面板连同它的 324 行命令表 / 笔记跳转来源整块下沉到懒块（阶段 1）：
// 只有 Ctrl/Cmd + K 打开时才下载与计算，首屏不再为它付字节。
const CommandPaletteGate = lazy(() => import("./CommandPaletteGate"));
const BookmarkImportDialogGate = lazy(() => import("./BookmarkImportDialogGate"));
const AiSuggestDialog = lazy(() => import("./AiSuggestDialog"));
const AiAssistantDialog = lazy(() => import("./AiAssistantDialog"));
const TagManagerDialogGate = lazy(() => import("./TagManagerDialogGate"));
const BulkActionsGate = lazy(() => import("./BulkActionsGate"));

export interface OverlayHostProps {
    /** 移动端底栏：搜索 / 分组 / 新增 / 更多 / 星标 */
    mobile: {
        onSearch: () => void;
        onGroups: (event: React.MouseEvent<HTMLElement>) => void;
        onAdd: () => void;
        onMore: () => void;
        /** 打开记事本（窄屏唯一入口：顶栏那个 md 以下不显示） */
        onNotes?: () => void;
        notesBadge?: number;
        onToggleStar: () => void;
        starActive: boolean;
        badge: number;
        /** 底栏退场（视口跨过 1344px）时收掉挂在底栏按钮上的弹层 */
        onExitViewport?: () => void;
        /** 「分组」菜单（窄屏底栏与窄桌面顶栏共用） */
        groupsAnchor: HTMLElement | null;
        /** 锚点在上方（顶栏）时菜单往下展开，在下方（底栏）时往上展开 */
        groupsPlacement?: "top" | "bottom";
        onCloseGroups: () => void;
        groups: GroupWithSites[];
        onJumpGroup: (groupId: number) => void;
        activeGroupId: number | null;
    };
    commandPalette: CommandPaletteGateProps;
    bookmarkImport: BookmarkImportDialogGateProps;
    /** 批量动作的窄接口依赖：动作与批量条在 BulkActionsGate 里装配 */
    bulkActions: BulkActionsParams;
    /** 批量操作条：只在多选且非排序模式时出现 */
    bulkBar: BulkActionsGateProps["bulkBar"];
    /** 批量删除确认是否打开 */
    bulkDeleteOpen: boolean;
    /** 重复网址确认：撞车时先问一句 */
    dupPrompt: {
        url: string;
        hit: DuplicateHit;
        run: () => void | Promise<void>;
    } | null;
    onDupConfirm: () => void;
    onDupCancel: () => void;
    onJumpToSite: (siteId: number) => void;
    aiSuggest: {
        open: boolean;
        onClose: () => void;
        ai: AiAssistant;
        sites: { id: number; name: string; url: string; description?: string }[];
        groups: string[];
        allTags: string[];
        onApply: (picked: { id: number; tags: string[] }[]) => void;
    };
    tagManager: TagManagerDialogGateProps;
    /** 「设置 → AI 设置」：开关、模型服务、凭据与测试连接 */
    aiAssistant: {
        open: boolean;
        onClose: () => void;
        ai: AiAssistant;
        /** 读写 ai.* 配置（只用到 getConfigs / setConfigs） */
        api: AiConfigClientLike;
        /** 保存成功后刷新 /api/ai/status */
        onSaved?: () => void;
        statusText?: string;
    };
}

export default function OverlayHost({
    mobile,
    commandPalette,
    bookmarkImport,
    bulkActions,
    bulkBar,
    bulkDeleteOpen,
    dupPrompt,
    onDupConfirm,
    onDupCancel,
    onJumpToSite,
    aiSuggest,
    tagManager,
    aiAssistant,
}: OverlayHostProps) {
    return (
        <>
            <MobileTabBar
                onSearch={mobile.onSearch}
                onGroups={mobile.onGroups}
                onAdd={mobile.onAdd}
                onMore={mobile.onMore}
                onNotes={mobile.onNotes}
                notesBadge={mobile.notesBadge}
                onToggleStar={mobile.onToggleStar}
                starActive={mobile.starActive}
                badge={mobile.badge}
                onExitViewport={mobile.onExitViewport}
            />

            {/* 「分组」菜单：列出所有分组，点一下跳过去。
                底栏在屏幕下边缘 → 菜单往上翻；顶栏在页面上方 → 菜单往下展开，
                否则顶栏那一档会有一半菜单被推出可视区外 */}
            <Menu
                anchorEl={mobile.groupsAnchor}
                open={Boolean(mobile.groupsAnchor)}
                onClose={mobile.onCloseGroups}
                anchorOrigin={
                    mobile.groupsPlacement === "top"
                        ? { vertical: "bottom", horizontal: "center" }
                        : { vertical: "top", horizontal: "center" }
                }
                transformOrigin={
                    mobile.groupsPlacement === "top"
                        ? { vertical: "top", horizontal: "center" }
                        : { vertical: "bottom", horizontal: "center" }
                }
                slotProps={{ paper: { sx: { minWidth: 180, borderRadius: "14px" } } }}
            >
                {mobile.groups.map(group => (
                    <MenuItem
                        key={group.id}
                        onClick={() => mobile.onJumpGroup(group.id)}
                        selected={group.id === mobile.activeGroupId}
                    >
                        <ListItemText
                            primary={group.name}
                            secondary={`${group.sites.length} 个`}
                        />
                    </MenuItem>
                ))}
            </Menu>

            {/* 命令面板：Ctrl / Cmd + K（命令表与来源都在懒块里算） */}
            <ChunkBoundary when={commandPalette.open}>
                <CommandPaletteGate {...commandPalette} />
            </ChunkBoundary>

            {/* 浏览器书签批量导入 */}
            <ChunkBoundary when={bookmarkImport.open}>
                <BookmarkImportDialogGate {...bookmarkImport} />
            </ChunkBoundary>

            {/* 批量多选：底部操作条 + 批量删除确认（动作挂在同一个懒块里） */}
            <ChunkBoundary when={bulkBar.visible || bulkDeleteOpen}>
                <BulkActionsGate
                    actions={bulkActions}
                    bulkBar={bulkBar}
                    bulkDeleteOpen={bulkDeleteOpen}
                />
            </ChunkBoundary>

            {/* 重复网址确认：同一条链接已经加过，先确认再写库 */}
            <ConfirmDialog
                open={dupPrompt !== null}
                title='这个链接已经加过了'
                description={
                    dupPrompt
                        ? `「${dupPrompt.hit.groupName}」里已有一张同链接的卡片：${dupPrompt.hit.site.name || dupPrompt.hit.site.url}。重复保存后，删的时候容易漏删。`
                        : ""
                }
                confirmText='仍然添加'
                cancelText='取消'
                extraAction={
                    dupPrompt?.hit.site.id != null
                        ? {
                              label: "跳到那张",
                              onClick: () => {
                                  const id = dupPrompt.hit.site.id as number;
                                  onDupCancel();
                                  onJumpToSite(id);
                              },
                          }
                        : undefined
                }
                onConfirm={onDupConfirm}
                onClose={onDupCancel}
            />

            {/* 标签管理：集中删标签，删掉即从所有卡片上摘掉 */}
            <ChunkBoundary when={tagManager.open}>
                <TagManagerDialogGate {...tagManager} />
            </ChunkBoundary>

            {/* AI 标签建议：看完勾一勾再落地，不自动改库 */}
            <ChunkBoundary when={aiSuggest.open}>
                <AiSuggestDialog
                    open={aiSuggest.open}
                    onClose={aiSuggest.onClose}
                    ai={aiSuggest.ai}
                    sites={aiSuggest.sites}
                    groups={aiSuggest.groups}
                    allTags={aiSuggest.allTags}
                    onApply={aiSuggest.onApply}
                />
            </ChunkBoundary>

            {/* AI 助手：开关、模型服务、凭据与测试连接（设置 → AI 设置） */}
            <ChunkBoundary when={aiAssistant.open}>
                <AiAssistantDialog
                    open={aiAssistant.open}
                    onClose={aiAssistant.onClose}
                    api={aiAssistant.api}
                    ai={aiAssistant.ai}
                    onSaved={aiAssistant.onSaved}
                    statusText={aiAssistant.statusText}
                />
            </ChunkBoundary>
        </>
    );
}
