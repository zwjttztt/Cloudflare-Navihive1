// src/hooks/useBulkMaintenanceRunner.ts
// 批量维护的动态入口（原 App.tsx 内的 useCallback + 防连点 ref）。
//
// 为什么是动态 import：实现（补全协议 / 重新探测 / 标为可访问 / 刷新图标）在
// utils/bulkMaintenance，点「维护」时才加载；首屏只留这个入口，避免把探活/更新
// 逻辑和协议字符串背进主包。
import { useCallback, useRef } from "react";
import type { BulkMaintenanceKind, BulkMaintenanceParams } from "../utils/bulkMaintenance";

export interface BulkMaintenanceRunnerArgs {
    selectedIds: number[];
    groupsRef: BulkMaintenanceParams["groupsRef"];
    api: BulkMaintenanceParams["api"];
    setGroups: BulkMaintenanceParams["setGroups"];
    setDeadLinks: BulkMaintenanceParams["setDeadLinks"];
    iconApi: string;
    notify: BulkMaintenanceParams["notify"];
    handleError: BulkMaintenanceParams["handleError"];
}

export function useBulkMaintenanceRunner({
    selectedIds,
    groupsRef,
    api,
    setGroups,
    setDeadLinks,
    iconApi,
    notify,
    handleError,
}: BulkMaintenanceRunnerArgs): (kind: BulkMaintenanceKind) => Promise<void> {
    const runningRef = useRef(false);
    return useCallback(
        async (kind: BulkMaintenanceKind) => {
            if (runningRef.current || selectedIds.length === 0) return;
            runningRef.current = true;
            try {
                const { runBulkMaintenance: run } = await import("../utils/bulkMaintenance");
                await run(kind, {
                    selectedIds,
                    groupsRef,
                    api,
                    setGroups,
                    setDeadLinks,
                    iconApi,
                    notify,
                    handleError,
                });
            } catch (error) {
                handleError("批量维护失败：" + (error as Error).message);
            } finally {
                runningRef.current = false;
            }
        },
        [selectedIds, groupsRef, api, setGroups, setDeadLinks, iconApi, notify, handleError]
    );
}
