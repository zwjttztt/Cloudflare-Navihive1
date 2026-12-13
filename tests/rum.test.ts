// P0-2 RUM：客户端收敛 + 服务端清洗/分位数的纯函数单测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { finalizeRum } from "../src/utils/rum";
import { percentile, sanitizeRumSample } from "../worker/rum";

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
