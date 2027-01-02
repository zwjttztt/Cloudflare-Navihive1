// 新建分组域（从 useSiteCreator 拆出，阶段 1 下沉边界）：
// App 首屏的「新建分组」入口需要它，所以留首屏；新建卡片那一半只服务 lazy 弹窗，
// 见 useAddSiteCreator.ts。
import { useCallback, useState } from "react";
import type { Group } from "../API/http";
import { reportError } from "../utils/errorReporter";
import {
    OfflineQueueFullError,
    OfflineQueueUnserializableError,
    OfflineQueuedError,
    QueuePayloadTooLargeError,
} from "../API/offlineQueue";
import type { GroupWithSites } from "../types";
import type { NotifySeverity } from "./useNotify";

export interface AddGroupCreatorApi {
    createGroup(input: Group): Promise<Group | undefined>;
}

export interface UseAddGroupCreatorParams {
    api: AddGroupCreatorApi;
    groupsRef: { current: GroupWithSites[] };
    setGroups: (updater: (prev: GroupWithSites[]) => GroupWithSites[]) => void;
    onError: (message: string) => void;
    onNotify: (message: string, level?: NotifySeverity) => void;
    onMenuClose: () => void;
}

export function useAddGroupCreator({
    api,
    groupsRef,
    setGroups,
    onError,
    onNotify,
    onMenuClose,
}: UseAddGroupCreatorParams) {
    const [openAddGroup, setOpenAddGroup] = useState(false);

    const handleOpenAddGroup = useCallback(() => {
        onMenuClose();
        setOpenAddGroup(true);
    }, [onMenuClose]);

    const handleCloseAddGroup = useCallback(() => setOpenAddGroup(false), []);

    const handleCreateGroup = useCallback(
        async (name: string) => {
            const groupName = (name || "").trim();
            try {
                if (!groupName) {
                    onError("分组名称不能为空");
                    return;
                }

                const created = await api.createGroup({
                    name: groupName,
                    order_num: groupsRef.current.length,
                });
                // 服务端返回新建分组，直接追加到本地列表，无需重新加载
                if (created && created.id !== undefined) {
                    setGroups(prev => [...prev, { ...created, id: created.id as number, sites: [] }]);
                }
                setOpenAddGroup(false);
            } catch (error) {
                // 离线：分组已经排队等着联网后创建，但用户此刻就该看得见它 ——
                // 否则「离线新建分组 → 在它下面加站点」这条路根本走不通（没有 id 可挂）。
                // 拿队列给的占位 id 先在本地显示一个空分组，联网重放后自动换成真实 id。
                if (error instanceof OfflineQueuedError && typeof error.tempId === "number") {
                    const tempId = error.tempId;
                    setGroups(prev => [
                        ...prev,
                        { id: tempId, name: groupName, order_num: groupsRef.current.length, sites: [] },
                    ]);
                    setOpenAddGroup(false);
                    onNotify("网络已断开：分组已暂存本地，联网后自动创建", "info");
                    return;
                }
                // 载荷超限 / 离线待办已满 / 内容无法序列化：**都没有**进队列，所以不能说「已暂存」。
                // error.message 本身就是给用户看的文案，别再套一层「创建失败」。
                if (
                    error instanceof QueuePayloadTooLargeError ||
                    error instanceof OfflineQueueFullError ||
                    error instanceof OfflineQueueUnserializableError
                ) {
                    onError(error.message);
                    return;
                }
                reportError(error, { source: "group-create" });
                onError("创建分组失败: " + (error as Error).message);
            }
        },
        [api, groupsRef, onError, onNotify, setGroups]
    );

    return {
        openAddGroup,
        setOpenAddGroup,
        handleOpenAddGroup,
        handleCloseAddGroup,
        handleCreateGroup,
    };
}
