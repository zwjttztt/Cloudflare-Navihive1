// P0-2 RUM：客户端收敛 + 服务端清洗/分位数的纯函数单测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { finalizeRum, installRum } from "../src/utils/rum";
import { allowRumReport, percentile, resetRumLimitForTest, sanitizeRumSample } from "../worker/rum";

test("finalizeRum：丢弃非有限/负数，保留两位小数，全空返回 null", () => {
    assert.deepEqual(finalizeRum({ lcp: 1234.567, inp: 88.2, cls: 0.034, ttfb: 210 }), {
        lcp: 1234.57,
        inp: 88.2,
        cls: 0.03,
        ttfb: 210,
    });
    assert.equal(finalizeRum({ lcp: Number.NaN, inp: -1 }), null);
    assert.equal(finalizeRum({}), null);
});

test("sanitizeRumSample：object 之外、全无效、超上限都按规则处理", () => {
    assert.equal(sanitizeRumSample(null), null);
    assert.equal(sanitizeRumSample("x"), null);
    assert.equal(sanitizeRumSample({ foo: 1 }), null, "至少要有 lcp/inp/ttfb 之一");
    const clamped = sanitizeRumSample({ lcp: 999_999, inp: 50 });
    assert.equal(clamped?.lcp, 120_000, "LCP 上限 120s");
    assert.equal(clamped?.inp, 50);
    assert.equal(sanitizeRumSample({ cls: 3 })?.cls, 3);
    assert.equal(sanitizeRumSample({ cls: 99 })?.cls, 10, "CLS 上限 10");
});

test("percentile：线性插值，空数组返回 null", () => {
    assert.equal(percentile([], 0.75), null);
    assert.equal(percentile([100], 0.75), 100);
    assert.equal(percentile([10, 20, 30, 40], 0.5), 25);
    assert.equal(percentile([10, 20, 30, 40], 0.75), 32.5);
});

test("installRum：观察器回调与 pagehide 上报都真实走一遍（函数覆盖）", () => {
    const g = globalThis as Record<string, unknown>;
    const keys = ["window", "document", "navigator", "performance", "PerformanceObserver"] as const;
    const saved = Object.fromEntries(keys.map(k => [k, Object.getOwnPropertyDescriptor(g, k)]));
    // Node 22 的 navigator 是只读 getter，直接赋值会 TypeError
    const setGlobal = (key: string, value: unknown) =>
        Object.defineProperty(g, key, { value, configurable: true, writable: true });
    const winListeners: Record<string, () => void> = {};
    const docListeners: Record<string, () => void> = {};
    const observers: Array<{ type: string; cb: (entries: unknown[]) => void; disconnected: boolean }> = [];
    let beaconed: string | null = null;

    class FakeObserver {
        private entry: { type: string; cb: (entries: unknown[]) => void; disconnected: boolean };
        constructor(cb: (entries: unknown[]) => void) {
            this.entry = { type: "", cb, disconnected: false };
            observers.push(this.entry);
        }
        observe(init: { type?: string }) {
            this.entry.type = init.type ?? "";
        }
        disconnect() {
            this.entry.disconnected = true;
        }
    }

    try {
        setGlobal("window", {
            addEventListener: (name: string, cb: () => void) => { winListeners[name] = cb; },
            removeEventListener: (name: string) => { delete winListeners[name]; },
        });
        setGlobal("document", {
            addEventListener: (name: string, cb: () => void) => { docListeners[name] = cb; },
            removeEventListener: (name: string) => { delete docListeners[name]; },
        });
        setGlobal("navigator", { doNotTrack: "0", sendBeacon: (_url: string, body: Blob) => { beaconed = body.size > 0 ? "yes" : null; return true; } });
        setGlobal("performance", { getEntriesByType: () => [{ responseStart: 123 }] });
        setGlobal("PerformanceObserver", FakeObserver);

        const uninstall = installRum();
        assert.equal(observers.length, 3, "LCP / layout-shift / event 三个观察器");
        // 真实 PerformanceObserver 回调收到的是 entry list，不是数组
        // 运行时回调收到 entry list；类型上假观察器存的是数组签名，这里显式放宽
        const fire = (ob: (typeof observers)[number], entries: unknown[]) =>
            (ob.cb as unknown as (list: unknown) => void)({ getEntries: () => entries });
        for (const ob of observers) {
            if (ob.type === "largest-contentful-paint") fire(ob, [{ startTime: 1500 }]);
            if (ob.type === "layout-shift") fire(ob, [{ value: 0.1, hadRecentInput: false }, { value: 0.2, hadRecentInput: true }]);
            if (ob.type === "event") fire(ob, [{ duration: 96 }, { duration: 40 }]);
        }
        docListeners.visibilitychange?.();
        assert.equal(beaconed, "yes", "隐藏页面时必须发一次 beacon");

        uninstall();
        assert.equal(observers.every(o => o.disconnected), true, "卸载要断开观察器");
        assert.equal("visibilitychange" in docListeners, false);
        assert.equal("pagehide" in winListeners, false);
    } finally {
        for (const k of keys) {
            const d = saved[k];
            if (d) Object.defineProperty(g, k, d);
            else delete g[k];
        }
    }
});

test("allowRumReport：同 IP 10 秒窗口 30 次，超限静默拒绝；换 IP 独立（2026-12-16 P1）", () => {
    resetRumLimitForTest();
    const req = (ip: string) =>
        new Request("https://nav.example.com/api/rum", {
            method: "POST",
            headers: { "CF-Connecting-IP": ip },
        });
    for (let i = 0; i < 30; i++) {
        assert.equal(allowRumReport(req("203.0.113.9")), true, `第 ${i + 1} 次应放行`);
    }
    assert.equal(allowRumReport(req("203.0.113.9")), false, "第 31 次应超限");
    assert.equal(allowRumReport(req("203.0.113.10")), true, "另一个 IP 不受影响");
    resetRumLimitForTest();
});
