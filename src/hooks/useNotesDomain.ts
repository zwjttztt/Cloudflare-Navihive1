// 分组分享 + 记事本入口状态（阶段 1 从 App.tsx 纯提取）。
// ⚠️ 这里刻意不调 useNotes：hooks 不能异步调用，一旦在首屏顶层调用，
// 记事本的数据层与全部文案都会进首屏包；hook 与视图一起留在 lazy 的 NotesOverlay 里。
// 本 hook 只持有「开没开、跳哪条、几条」三个轻量状态与站点侧反查桥。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { GroupWithSites } from "../types";
import { createNotesSiteLinkApi } from "../components/app/notesBridges";

export interface NotesDomainInput {
    api: unknown;
    groups: GroupWithSites[];
    jumpToSite: (siteId?: number) => void;
    fetchDataRef: {
        readonly current: (opts?: { silent?: boolean; force?: boolean }) => Promise<boolean>;
    };
}

export function useNotesDomain({ api, groups, jumpToSite, fetchDataRef }: NotesDomainInput) {
    const [shareGroupId, setShareGroupId] = useState<number | null>(null);
    const shareGroupName = useMemo(
        () => groups.find(g => g.id === shareGroupId)?.name ?? "",
        [groups, shareGroupId]
    );
    const handleShareGroup = useCallback((groupId: number) => {
        setShareGroupId(groupId);
    }, []);

    const [notesOpen, setNotesOpen] = useState(false);
    /** 打开记事本时要直接跳过去的那条笔记（D2：站点设置里点「相关笔记」）。空 = 照常打开 */
    const [notesFocusId, setNotesFocusId] = useState<number | null>(null);
    /** 顶栏菜单上那个「记事本（N）」的 N，进面板时由 NotesOverlay 回报 */
    const [notesCount, setNotesCount] = useState(0);

    // 记事本打开期间给 <html> 打标记，交给 index.css 把背景主页面整块停绘。
    // NotesOverlay 不是 Portal / MUI Modal，底下的 .nav-root 全程留在 DOM 里；
    // visibility:hidden 而不是 display:none，否则丢滚动位置、让分组的 IntersectionObserver 复位。
    // 只改这一个属性，useOverlayScrollLock 管的 html overflow / padding / gutter 完全不碰。
    useEffect(() => {
        const root = document.documentElement;
        if (notesOpen) {
            root.setAttribute("data-notes-open", "");
        } else {
            root.removeAttribute("data-notes-open");
        }
        return () => root.removeAttribute("data-notes-open");
    }, [notesOpen]);

    // 记事本里「这篇笔记属于哪个站点」的反查（#477 双向绑定的笔记那一侧）。
    // 四个字段的实现整段在 components/app/notesBridges.ts，这里只管什么时候重算。
    const notesSiteLinkApi = useMemo(
        () =>
            createNotesSiteLinkApi({
                groups,
                closeNotes: () => setNotesOpen(false),
                jumpToSite,
                refetchSites: () => void fetchDataRef.current({ silent: true }),
            }),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- api 是模块级单例，列进来是为了 api 被整体替换时能重算 —— 删掉反而会掩盖替换
        [groups, jumpToSite, api]
    );

    return {
        shareGroupId,
        setShareGroupId,
        shareGroupName,
        handleShareGroup,
        notesOpen,
        setNotesOpen,
        notesFocusId,
        setNotesFocusId,
        notesCount,
        setNotesCount,
        notesSiteLinkApi,
    };
}
