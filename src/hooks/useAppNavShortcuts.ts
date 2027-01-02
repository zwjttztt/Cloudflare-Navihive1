// 顶栏 / 底栏「新增」主按钮 + 站外深链 + 全局键盘（阶段 1 从 App.tsx 纯提取）。
// 三件事共用「当前正在看的分组」与键盘守卫，收在一处后 App 只负责把依赖喂进来。
import { useCallback } from "react";
import { useDeepLinkOpen } from "./useDeepLinkOpen";
import { useGlobalShortcuts } from "./useGlobalShortcuts";
import {
    domCardEnv,
    focusCardByDirection as focusCardByDirectionImpl,
    NAV_CARD_SELECTOR,
} from "../utils/cardFocus";
import type { GroupWithSites } from "../types";

type GlobalShortcutsInput = Parameters<typeof useGlobalShortcuts>[0];

export interface AppNavShortcutsInput extends Omit<GlobalShortcutsInput, "focusCardByDirection"> {
    groups: GroupWithSites[];
    activeGroupId: number | null;
    handleOpenAddSite: (groupId: number) => void;
    handleOpenAddGroup: () => void;
    fetchSessions: () => Promise<void> | void;
    fetchAccountList: () => Promise<void> | void;
}

export function useAppNavShortcuts(input: AppNavShortcutsInput) {
    const {
        groups,
        activeGroupId,
        handleOpenAddSite,
        handleOpenAddGroup,
        fetchSessions,
        fetchAccountList,
    } = input;

    // 顶栏 / 底栏的「新增」主按钮：默认开「新增网站」。
    // 落到哪个分组按「当前正在看的那个」算；一个分组都还没有时退回「新增分组」。
    const handleQuickAdd = useCallback(() => {
        const current =
            activeGroupId === null
                ? undefined
                : groups.find(g => g.id === activeGroupId && g.id !== undefined);
        const target = current ?? groups.find(g => g.id !== undefined);
        if (target) {
            handleOpenAddSite(target.id);
            return;
        }
        handleOpenAddGroup();
    }, [groups, activeGroupId, handleOpenAddSite, handleOpenAddGroup]);

    // 中心「账号与安全」屏激活时拉会话 / 账号清单（迁入中心后接管了「打开」语义）。
    const handleAccountActivate = useCallback(() => {
        void fetchSessions();
        void fetchAccountList();
    }, [fetchSessions, fetchAccountList]);

    // 站外「一键收藏」深链：等 groups 到了才兑现，参数留着直到分组到位。
    const { quickAddTargetName } = useDeepLinkOpen({
        groups,
        activeGroupId,
        handleOpenAddSite,
    });

    // 方向键在卡片之间移动焦点（按几何位置找同行/同列的邻居）
    const focusCardByDirection = (dir: "left" | "right" | "up" | "down") => {
        const env = domCardEnv();
        // V4 之后 Tab 停在卡片里那个真 <a> 上（外壳 div 的 data-nav-card 降到
        // tabIndex={-1}，只留给方向键的程序聚焦），activeElement 因此**不带**
        // data-nav-card 了 —— 不往回找一层的话，`focusCardByDirection` 会把它当成
        // 「当前没有卡片被聚焦」，一按方向键焦点就甩回第一张卡。
        const active = env.active as HTMLElement | null;
        const card = active?.closest?.(NAV_CARD_SELECTOR) as HTMLElement | null;
        return focusCardByDirectionImpl(dir, { cards: env.cards, active: card ?? env.active });
    };

    useGlobalShortcuts({ ...input, focusCardByDirection });

    return { quickAddTargetName, handleQuickAdd, handleAccountActivate };
}
