// src/hooks/useSiteCreator.ts
// 「新建分组 / 新建卡片」这一个域的对外组合入口（组件级用例沿用这份签名）。
// 生产代码按首屏依赖拆成两个更窄的 hook：
//   - useAddGroupCreator：首屏「新建分组」入口要用，留首屏；
//   - useAddSiteCreator：只服务 lazy 的 AddSiteDialogGate，随弹窗一起下载。
import { useAddGroupCreator } from "./useAddGroupCreator";
import { useAddSiteCreator } from "./useAddSiteCreator";
import type { Group, Site } from "../API/http";
import type { GroupWithSites } from "../types";
import type { NotifySeverity } from "./useNotify";

/** 本域用到的两个后端方法，单测里可以塞假实现 */
export type CreatorApi = {
    createGroup(input: Group): Promise<Group | undefined>;
    createSite(input: Site): Promise<Site | undefined>;
};

export type UseSiteCreatorParams = {
    api: CreatorApi;
    groupsRef: { current: GroupWithSites[] };
    setGroups: (updater: (prev: GroupWithSites[]) => GroupWithSites[]) => void;
    /** 新建成功后把服务端回显插进本地列表（来自 useSites） */
    upsertSiteLocally: (site: Site) => void;
    /** 重复链接闸门：没重复就直接跑、有重复则弹确认（确认后才会调 run） */
    guardDuplicate: (
        url: string | undefined,
        excludeId: number | undefined,
        run: () => void | Promise<void>
    ) => boolean;
    iconApi: string;
    onError: (message: string) => void;
    onNotify: (message: string, level?: NotifySeverity) => void;
    onMenuClose: () => void;
};

export function useSiteCreator(params: UseSiteCreatorParams) {
    const groups = useAddGroupCreator({
        api: params.api,
        groupsRef: params.groupsRef,
        setGroups: params.setGroups,
        onError: params.onError,
        onNotify: params.onNotify,
        onMenuClose: params.onMenuClose,
    });
    const sites = useAddSiteCreator({
        api: params.api,
        groupsRef: params.groupsRef,
        upsertSiteLocally: params.upsertSiteLocally,
        guardDuplicate: params.guardDuplicate,
        iconApi: params.iconApi,
        onError: params.onError,
        onNotify: params.onNotify,
    });
    return {
        ...groups,
        ...sites,
    };
}
