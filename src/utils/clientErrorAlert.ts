// src/utils/clientErrorAlert.ts
// 「前端错误是不是该提醒一下了」的判定（2026-11-29）。
//
// 背景：审计日志里已经有「前端错误」聚合视图，但它要人主动点进
// 「设置中心 → 审计日志 → 前端错误」才看得见 —— 线上那批 GA 采集噪音刷了整整
// 一周才被偶然发现。这里给一个便宜的判据，让设置页自己挂一行提醒。
//
// ⚠️ 口径是**近似**的，别当精确统计用：
//   `getClientErrors` 返回的是「最近 N 条 client-error 按指纹归并」的结果，
//   count 覆盖的是整段保留窗口（默认 7 天），不是 24 小时。所以这里判的是
//   「最近 24 小时内**还在发生** 且 累计次数 ≥ 阈值」—— 一个长期存在的老问题
//   只要今天还在冒，就该提醒；昨天之后再没出现过的，不打扰。

import type { ClientErrorGroup } from "../API/methods/audit";

/** 同一指纹累计到这个次数就值得看一眼：偶发一两次多半是网络抖动 */
export const CLIENT_ERROR_ALERT_THRESHOLD = 5;

/** 「还在发生」的判定窗口 */
export const CLIENT_ERROR_ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ClientErrorAlertSummary {
    /** 24 小时内还在发生的**指纹数**（不是上报条数） */
    activeFingerprints: number;
    /** 其中最热的一条累计出现了几次 */
    worstCount: number;
    /** 最热那一条的消息（截断到 80 字，给提示用） */
    worstMessage: string;
    shouldAlert: boolean;
}

const EMPTY: ClientErrorAlertSummary = {
    activeFingerprints: 0,
    worstCount: 0,
    worstMessage: "",
    shouldAlert: false,
};

/** 空快照（owner 未登录 / 还没拉到数据时用） */
export function emptyClientErrorAlert(): ClientErrorAlertSummary {
    return { ...EMPTY };
}

export function summarizeClientErrorAlert(
    groups: readonly ClientErrorGroup[] | null | undefined,
    now = Date.now(),
    opts: { threshold?: number; windowMs?: number } = {}
): ClientErrorAlertSummary {
    const threshold = opts.threshold ?? CLIENT_ERROR_ALERT_THRESHOLD;
    const windowMs = opts.windowMs ?? CLIENT_ERROR_ALERT_WINDOW_MS;
    if (!groups || groups.length === 0) return { ...EMPTY };

    let active = 0;
    let worst = 0;
    let worstMessage = "";
    for (const g of groups) {
        const at = Date.parse(g?.lastAt ?? "");
        // 解析不出来（老记录 / 脏数据）就当它不在窗口内：宁可不提醒，也不要凭脏数据报警
        if (!Number.isFinite(at) || now - at > windowMs) continue;
        active += 1;
        const count = Number.isFinite(g.count) ? g.count : 0;
        if (count > worst) {
            worst = count;
            worstMessage = (g.message || "").slice(0, 80);
        }
    }
    return {
        activeFingerprints: active,
        worstCount: worst,
        worstMessage,
        shouldAlert: worst >= threshold,
    };
}
