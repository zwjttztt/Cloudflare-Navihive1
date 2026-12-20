// P0-2 RUM：客户端收敛 + 服务端清洗/分位数/按版本阈值判定的纯函数与真实 SQLite 单测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { finalizeRum, installRum } from "../src/utils/rum";
import {
    MAX_SNAPSHOT_VERSIONS,
    MIN_VERDICT_SAMPLES,
    RUM_THRESHOLDS,
    UNKNOWN_VERSION,
    allowRumReport,
    dayKey,
    percentile,
    recordRum,
    resetRumLimitForTest,
    rumLevel,
    rumSnapshot,
    sanitizeRumSample,
    sanitizeRumVersion,
} from "../worker/rum";

test("finalizeRum：丢弃非有限/负数，保留两位小数，全空返回 null；版本号随样本保留", () => {
    assert.deepEqual(finalizeRum({ lcp: 1234.567, inp: 88.2, cls: 0.034, ttfb: 210 }), {
        lcp: 1234.57,
        inp: 88.2,
        cls: 0.03,
        ttfb: 210,
    });
    assert.deepEqual(finalizeRum({ fcp: 800.126, lcp: 1234.567, v: "  v45.4.0+57c0460  " }), {
        fcp: 800.13,
        lcp: 1234.57,
        v: "v45.4.0+57c0460",
    });
    assert.equal(finalizeRum({ v: "v45.4.0+57c0460" }), null, "只有版本号、没有数值不发空包");
    assert.equal(finalizeRum({ lcp: Number.NaN, inp: -1 }), null);
    assert.equal(finalizeRum({}), null);
});

test("sanitizeRumSample：object 之外、全无效、超上限都按规则处理", () => {
    assert.equal(sanitizeRumSample(null), null);
    assert.equal(sanitizeRumSample("x"), null);
    assert.equal(sanitizeRumSample({ foo: 1 }), null, "至少要有 fcp/lcp/inp/ttfb/cls 之一");
    const clamped = sanitizeRumSample({ lcp: 999_999, inp: 50, fcp: 999_999 });
    assert.equal(clamped?.lcp, 120_000, "LCP 上限 120s");
    assert.equal(clamped?.fcp, 120_000, "FCP 上限 120s");
    assert.equal(clamped?.inp, 50);
    assert.equal(sanitizeRumSample({ cls: 3 })?.cls, 3);
    assert.equal(sanitizeRumSample({ cls: 99 })?.cls, 10, "CLS 上限 10");
});

test("sanitizeRumVersion / sanitizeRumSample：版本号按字符集与长度清洗，脏版本丢弃但样本保留", () => {
    assert.equal(sanitizeRumVersion("v45.4.0+57c0460"), "v45.4.0+57c0460");
    assert.equal(sanitizeRumVersion("  v45.4.0+57c0460  "), "v45.4.0+57c0460");
    assert.equal(sanitizeRumVersion(""), undefined);
    assert.equal(sanitizeRumVersion("   "), undefined);
    assert.equal(sanitizeRumVersion(45), undefined, "数字版本不认");
    assert.equal(sanitizeRumVersion("<script>alert(1)</script>"), undefined, "非法字符整串丢弃");
    assert.equal(sanitizeRumVersion("x".repeat(41)), undefined, "超过 40 字符丢弃");
    // 脏版本不能把整条样本一起废掉（性能数值本身有效）
    const dirty = sanitizeRumSample({ lcp: 2000, v: "a b" });
    assert.equal(dirty?.lcp, 2000);
    assert.equal(dirty?.v, undefined);
    assert.equal(sanitizeRumSample({ lcp: 2000, v: "v45.4.0+57c0460" })?.v, "v45.4.0+57c0460");
});

test("rumLevel：阈值边界（良好线含等于、差线含等于），样本不足不下结论", () => {
    const n = MIN_VERDICT_SAMPLES;
    assert.equal(rumLevel("lcp", null, n), "unknown", "无值不下结论");
    assert.equal(rumLevel("lcp", 1000, n - 1), "unknown", "样本不足不下结论");
    assert.equal(rumLevel("lcp", RUM_THRESHOLDS.lcp.good, n), "good");
    assert.equal(rumLevel("lcp", RUM_THRESHOLDS.lcp.good + 0.01, n), "needs-improvement");
    assert.equal(rumLevel("lcp", RUM_THRESHOLDS.lcp.poor, n), "needs-improvement", "等于差线仍是待改进");
    assert.equal(rumLevel("lcp", RUM_THRESHOLDS.lcp.poor + 0.01, n), "poor");
    assert.equal(rumLevel("inp", 501, n), "poor");
    assert.equal(rumLevel("cls", 0.26, n), "poor");
    assert.equal(rumLevel("fcp", 3001, n), "poor");
    assert.equal(rumLevel("ttfb", 800, n), "good");
    assert.equal(rumLevel("ttfb", 1801, n), "poor");
});

test("recordRum + rumSnapshot：按构建版本分组，旧样本归 unknown，阈值判定与告警只在版本内生效", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE configs (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)");
    const d1 = {
        prepare: (sql: string) => {
            const stmt = db.prepare(sql);
            let bound: unknown[] = [];
            const prepared = {
                bind(...args: unknown[]) {
                    bound = args;
                    return prepared;
                },
                first: () => Promise.resolve(stmt.get(...(bound as never[])) ?? null),
                all: () => Promise.resolve({ results: stmt.all(...(bound as never[])) }),
                run: () => Promise.resolve(stmt.run(...(bound as never[]))),
            };
            return prepared;
        },
    };
    // 旧版本（无 v 字段）19 条：LCP 很好
    for (let i = 0; i < 19; i++)
        await recordRum(d1 as never, sanitizeRumSample({ lcp: 1000 + i, inp: 50, cls: 0.01 })!);
    // 新版本 v45.4.0：5 条，LCP 全差（>4000）
    for (let i = 0; i < 5; i++)
        await recordRum(d1 as never, sanitizeRumSample({ lcp: 5000 + i, inp: 100, cls: 0.02, v: "v45.4.0+abc" })!);
    // 新版本 v45.4.1：只有 2 条（样本不足，不能下结论）
    for (let i = 0; i < 2; i++)
        await recordRum(d1 as never, sanitizeRumSample({ lcp: 500 + i, v: "v45.4.1+def" })!);

    const snap = await rumSnapshot(d1 as never, 7);
    assert.equal(snap.samples, 26);
    assert.equal(snap.versionCount, 3);
    assert.equal(snap.versions.length, 3);
    const versions = snap.versions.map(v => v.version);
    assert.equal(versions[0], UNKNOWN_VERSION, "样本最多的排最前");
    assert.ok(versions.includes("v45.4.0+abc") && versions.includes("v45.4.1+def"));
    assert.equal(snap.thresholds.lcp.good, 2500);
    assert.equal(snap.minSamples, MIN_VERDICT_SAMPLES);

    const oldVer = snap.versions.find(v => v.version === UNKNOWN_VERSION)!;
    assert.equal(oldVer.samples, 19);
    assert.equal(oldVer.level.lcp, "good");
    assert.equal(oldVer.alert, false);

    const badVer = snap.versions.find(v => v.version === "v45.4.0+abc")!;
    assert.equal(badVer.level.lcp, "poor");
    assert.equal(badVer.level.inp, "good");
    assert.equal(badVer.alert, true, "样本足够且 P75 超过差线 → 告警");

    const fewVer = snap.versions.find(v => v.version === "v45.4.1+def")!;
    assert.equal(fewVer.level.lcp, "unknown", "样本不足不下结论（避免假红）");
    assert.equal(fewVer.alert, false);

    // 顶层混算会被旧版本稀释：这正是不能拿顶层 P75 下结论的原因（假绿风险）
    const mixedP75 = snap.lcp.p75!;
    assert.ok(mixedP75 < RUM_THRESHOLDS.lcp.good, "混版 P75 显示「良好」，但 v45.4.0 单独看是「差」");
});

test("rumSnapshot：单版本样本过多时 versions 截断，versionCount 仍为全量", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE configs (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)");
    const d1 = {
        prepare: (sql: string) => {
            const stmt = db.prepare(sql);
            let bound: unknown[] = [];
            const prepared = {
                bind(...args: unknown[]) {
                    bound = args;
                    return prepared;
                },
                first: () => Promise.resolve(stmt.get(...(bound as never[])) ?? null),
                all: () => Promise.resolve({ results: stmt.all(...(bound as never[])) }),
                run: () => Promise.resolve(stmt.run(...(bound as never[]))),
            };
            return prepared;
        },
    };
    const total = MAX_SNAPSHOT_VERSIONS + 2;
    for (let i = 0; i < total; i++) {
        await recordRum(d1 as never, sanitizeRumSample({ lcp: 1000 + i, v: `v1.0.${i}` })!);
    }
    const snap = await rumSnapshot(d1 as never, 7);
    assert.equal(snap.versionCount, total);
    assert.equal(snap.versions.length, MAX_SNAPSHOT_VERSIONS);
    // 坏行（非数组 JSON）不能让快照抛错：塞进窗口内、但当天还没有样本的「昨天」键
    db.prepare("INSERT OR REPLACE INTO configs (key, value, updated_at) VALUES (?, ?, ?)").run(
        dayKey(new Date(Date.now() - 86_400_000)),
        "{not-json",
        0
    );
    const again = await rumSnapshot(d1 as never, 7);
    assert.equal(again.samples, total);
});

test("percentile：线性插值，空数组返回 null", () => {
    assert.equal(percentile([], 0.75), null);
    assert.equal(percentile([100], 0.75), 100);
    assert.equal(percentile([10, 20, 30, 40], 0.5), 25);
    assert.equal(percentile([10, 20, 30, 40], 0.75), 32.5);
});

test("installRum：观察器回调与 pagehide 上报都真实走一遍；上报体带构建版本与 FCP", async () => {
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
        setGlobal("navigator", {
            doNotTrack: "0",
            sendBeacon: (_url: string, body: Blob) => {
                // 同步标记已发；正文内容异步读出来再断言（Blob.text() 是 Promise）
                beaconed = "yes";
                void body.text().then(text => {
                    beaconed = text;
                });
                return true;
            },
        });
        setGlobal("performance", { getEntriesByType: () => [{ responseStart: 123 }] });
        setGlobal("PerformanceObserver", FakeObserver);

        const uninstall = installRum();
        assert.equal(observers.length, 4, "FCP / LCP / layout-shift / event 四个观察器");
        // 真实 PerformanceObserver 回调收到的是 entry list，不是数组
        const fire = (ob: (typeof observers)[number], entries: unknown[]) =>
            (ob.cb as unknown as (list: unknown) => void)({ getEntries: () => entries });
        for (const ob of observers) {
            if (ob.type === "paint") fire(ob, [{ name: "first-paint", startTime: 300 }, { name: "first-contentful-paint", startTime: 420 }]);
            if (ob.type === "largest-contentful-paint") fire(ob, [{ startTime: 1500 }]);
            if (ob.type === "layout-shift") fire(ob, [{ value: 0.1, hadRecentInput: false }, { value: 0.2, hadRecentInput: true }]);
            if (ob.type === "event") fire(ob, [{ duration: 96 }, { duration: 40 }]);
        }
        docListeners.visibilitychange?.();
        assert.equal(beaconed, "yes", "隐藏页面时必须发一次 beacon");
        await new Promise(r => setTimeout(r, 0));
        const sentBody = JSON.parse(beaconed as unknown as string) as Record<string, unknown>;
        assert.equal(sentBody.fcp, 420, "FCP 取 first-contentful-paint 而非 first-paint");
        assert.equal(sentBody.lcp, 1500);
        assert.equal(sentBody.inp, 96);
        assert.equal(sentBody.cls, 0.1);
        assert.equal(sentBody.ttfb, 123);
        assert.equal(sentBody.v, "v9.9.9+test", "上报体必须带构建版本（单测 define 里是 v9.9.9+test）");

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
