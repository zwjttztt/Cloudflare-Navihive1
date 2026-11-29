// src/hooks/useClientErrorAlert.ts
// 拉一次前端错误聚合，判断要不要在设置页挂提醒。
//
// 只在 owner 身份下拉（非 owner 接口本来就会拒），且**只拉一次**：
// 这是「进设置时看一眼」的提示，不是实时监控 —— 每次切换面板都去拉一遍
// 只会白白多打一次聚合查询。
import { useEffect, useState } from "react";
import type { NavigationClient } from "../API/client";
import type { MockNavigationClient } from "../API/mock";
import {
    emptyClientErrorAlert,
    summarizeClientErrorAlert,
    type ClientErrorAlertSummary,
} from "../utils/clientErrorAlert";

export function useClientErrorAlert(
    api: NavigationClient | MockNavigationClient,
    enabled: boolean
): ClientErrorAlertSummary {
    const [summary, setSummary] = useState<ClientErrorAlertSummary>(emptyClientErrorAlert);

    useEffect(() => {
        if (!enabled) {
            setSummary(emptyClientErrorAlert());
            return;
        }
        let cancelled = false;
        void api
            .getClientErrors(60)
            .then((res: { groups?: readonly import("../API/methods/audit").ClientErrorGroup[] }) => {
                if (cancelled) return;
                setSummary(summarizeClientErrorAlert(res?.groups ?? []));
            })
            .catch(() => {
                // 拉不到就当没有：这是个提醒，不该自己变成一条新的错误
            });
        return () => {
            cancelled = true;
        };
    }, [api, enabled]);

    return summary;
}
