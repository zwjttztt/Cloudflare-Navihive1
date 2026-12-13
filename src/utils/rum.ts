/**
 * 真实用户性能采集（P0-2 前端侧）。
 *
 * 只采四个数：LCP / INP（近似）/ CLS / TTFB。不上报 URL、UA、账号或任何标识，
 * 所以不需要同意弹窗。页面隐藏时用 sendBeacon 发一次，失败静默。
 *
 * 为什么不用 web-vitals 依赖：首屏预算紧张（entry 253 KB），而这里要的四个值
 * 用原生 PerformanceObserver 就够；库带来的 polyfill/边界分支得不偿失。
 */
export interface RumAccumulator {
    lcp?: number;
    inp?: number;
    cls?: number;
    ttfb?: number;
}

/** 数值收敛：非有限/负数丢弃，保留两位小数 */
export function finalizeRum(acc: RumAccumulator): RumAccumulator | null {
    const out: RumAccumulator = {};
    for (const key of ["lcp", "inp", "cls", "ttfb"] as const) {
        const value = acc[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
            out[key] = Math.round(value * 100) / 100;
        }
    }
    // 一个数都没有就别发空包（避免无意义请求）
    return Object.keys(out).length > 0 ? out : null;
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
            po.observe({ type, buffered: true } as PerformanceObserverInit);
            observers.push(po);
        } catch {
            /* 浏览器不支持该 entry 类型：跳过，不影响其他指标 */
        }
    };

    observe("largest-contentful-paint", entries => {
        const last = entries[entries.length - 1] as PerformanceEntry & { startTime: number };
        if (last) acc.lcp = last.startTime;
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
        const payload = finalizeRum(acc);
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
