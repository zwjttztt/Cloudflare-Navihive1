// src/hooks/useOfflineSyncEffects.ts
// 离线队列的两条自动重放入口（原 App.tsx 内的两个 effect）：
//   1. online 监听：离线期间入队的写入，恢复连接后自动重放；
//   2. 启动就绪：离线时排队 → 关标签页 → 联网后重新打开（浏览器已 online、不会再触发
//      online 事件），挂载时主动重放一次。
//
// 重放完顺手后台刷新一次本地数据。收敛入口：本次会话只要已经落地过一份 bootstrap
// （groupsRef 非空），重放只是把本地乐观写入补到服务端，再刷一次纯属多余 ——
// 上游去重后虽然连 groups 引用都不换，但 onRemoteExtras 仍会重算配置 / 偏好，
// 整树白重渲染一遍。挂载期那几条刷新源交错落地正是抖动的来源，这里能少一条是一条。
// 真需要刷时仍走 fetchData 的请求序号 + in-flight 闸门，不会各发各的请求。
import { useEffect, type RefObject } from "react";
import type { GroupWithSites } from "../types";
import {
    flushOfflineQueue,
    installOnlineListener,
    pendingCount,
    type MutationApi,
} from "../API/offlineQueue";

type Notify = (text: string, level?: "success" | "error" | "info", ms?: number) => void;

export interface OfflineSyncArgs {
    /** 离线队列操作的 api（App 里是模块级 api 单例） */
    api: unknown;
    /** 必须是永久稳定的入口（App 里的 fetchDataRef）—— 免得把 fetchData 的实现细节
     *  拖进依赖数组后反复重装 online 监听、重放队列。 */
    fetchDataRef: RefObject<(opts?: { silent?: boolean; force?: boolean }) => Promise<boolean>>;
    /** 当前分组（ref 而非数组本身：重放回调只在「真正触发时」读它） */
    groupsRef: RefObject<GroupWithSites[]>;
    notify: Notify;
    /** 离线队列里待重放的条数（测试注入用；生产走 offlineQueue.pendingCount） */
    pending?: () => number;
}

export function useOfflineSyncEffects({
    api,
    fetchDataRef,
    groupsRef,
    notify,
    pending = pendingCount,
}: OfflineSyncArgs): void {
    useEffect(() => {
        installOnlineListener(api as MutationApi, (done) => {
            notify(`已恢复连接，自动同步了 ${done} 项离线改动`, "success");
            if (groupsRef.current.length > 0) return;
            void fetchDataRef.current?.({ silent: true });
        });
    }, [api, fetchDataRef, groupsRef, notify]);

    // 启动时就绪：若联网且仍有上次离线排队的改动（典型场景：离线时排队 → 关标签页 →
    // 联网后重新打开），此刻浏览器已处于 online、不会再触发 online 事件，这里主动重放一次
    useEffect(() => {
        if (typeof navigator === "undefined" || !navigator.onLine) return;
        if (pending() === 0) return;
        // 启动重放是尽力而为：失败不打断首屏（保持原有火忘语义，显式 void 标注）
        void flushOfflineQueue(api as MutationApi).then((done) => {
            if (done > 0) {
                notify(`已自动同步 ${done} 项离线改动`, "success");
                if (groupsRef.current.length > 0) return;
                void fetchDataRef.current?.({ silent: true });
            }
        });
    }, [api, fetchDataRef, groupsRef, notify, pending]);
}
