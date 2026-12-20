/**
 * 真实用户性能采集（P0-2 前端侧）。
 *
 * 采五个体感数：FCP / LCP / INP（近似）/ CLS / TTFB，外加页面构建版本号（如
 * `v45.4.0+57c0460`）。版本号不是 PII，但它是服务端按版本分组、按版本判阈值的前提——
 * 不带上它，升级前后的样本混在一起，P75 会把新版本变差平均成「良好」（假绿）。
 * 不上报 URL、UA、账号或任何标识，所以不需要同意弹窗。页面隐藏时用 sendBeacon 发一次，失败静默。
 *
 * 为什么不用 web-vitals 依赖：首屏预算紧张（entry 253 KB），而这里要的五个值
 * 用原生 PerformanceObserver 就够；库带来的 polyfill/边界分支得不偿失。
 */
import { appVersion } from "./appVersion";

export interface RumAccumulator {
    fcp?: number;
    lcp?: number;
    inp?: number;
    cls?: number;
    ttfb?: number;
    /** 上报页面的构建版本；采集时自动带上，缺省（开发/单测）不传 */
    v?: string;
}

/** 数值收敛：非有限/负数丢弃，保留两位小数；空版本串不保留 */
export function finalizeRum(acc: RumAccumulator): RumAccumulator | null {
    const out: RumAccumulator = {};
    for (const key of ["fcp", "lcp", "inp", "cls", "ttfb"] as const) {
        const value = acc[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
            out[key] = Math.round(value * 100) / 100;
        }
    }
    if (typeof acc.v === "string" && acc.v.trim()) out.v = acc.v.trim();
    // 一个数都没有就别发空包（避免无意义请求）
    return Object.keys(out).some(k => k !== "v") ? out : null;
}

/** 安装采集器；返回卸载函数（测试/热更新用） */
export function installRum(): () => void {
    if (typeof window === "undefined" || typeof PerformanceObserver === "undefined") return () => {};
    const nav = navigator as Navigator & { doNotTrack?: string };
    if (nav.doNotTrack === "1") return () => {};

    const acc: RumAccumulator = {};
    let sent = false;
    const observers: PerformanceObserver[] = [];

    const observe = (type: string, cb: (entries: PerformanceEntry[]) => void) => {
        try {
            const po = new PerformanceObserver(list => cb(list.getEntries()));
            po.observe({ type, buffered: true });
            observers.push(po);
        } catch {
            /* 浏览器不支持该 entry 类型：跳过，不影响其他指标 */
        }
    };

    observe("largest-contentful-paint", entries => {
        const last = entries[entries.length - 1] as PerformanceEntry & { startTime: number };
        if (last) acc.lcp = last.startTime;
    });

    observe("paint", entries => {
        for (const entry of entries) {
            // first-contentful-paint 只出现一次，早于 LCP；后续的 first-paint 忽略
            if (entry.name === "first-contentful-paint") acc.fcp = entry.startTime;
        }
    });

    observe("layout-shift", entries => {
        let sum = 0;
        for (const entry of entries) {
            const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
            if (!shift.hadRecentInput) sum += shift.value;
        }
        acc.cls = (acc.cls ?? 0) + sum;
    });

    observe("event", entries => {
        // INP 的完整算法要考虑交互分组；这里取「最慢一次交互」作为上界近似。
        for (const entry of entries) {
            const duration = (entry as PerformanceEntry & { duration: number }).duration;
            if (duration > (acc.inp ?? 0)) acc.inp = duration;
        }
    });

    try {
        const navEntry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
        if (navEntry) acc.ttfb = navEntry.responseStart;
    } catch {
        /* 老浏览器没有 navigation timing */
    }

    const flush = () => {
        if (sent) return;
        sent = true;
        // 版本号在 flush 时取：构建期烘进产物的常量，开发/单测下为空串（不传）
        const payload = finalizeRum({ ...acc, v: appVersion() || undefined });
        if (!payload) return;
        try {
            const body = JSON.stringify(payload);
            if (navigator.sendBeacon) {
                navigator.sendBeacon("/api/rum", new Blob([body], { type: "application/json" }));
            } else {
                void fetch("/api/rum", { method: "POST", body, keepalive: true });
            }
        } catch {
            /* 采集失败静默 */
        }
    };

    const onHide = () => flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);

    return () => {
        document.removeEventListener("visibilitychange", onHide);
        window.removeEventListener("pagehide", onHide);
        for (const po of observers) po.disconnect();
    };
}
