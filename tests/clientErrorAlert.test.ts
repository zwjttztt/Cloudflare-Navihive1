// tests/clientErrorAlert.test.ts
// 「前端错误该不该在设置页提醒」的判定（39.3.0）。
//
// 口径是近似的：`getClientErrors` 的 count 覆盖整段保留窗口（默认 7 天），
// 不是 24 小时。所以这里判的是「最近 24 小时还在发生 且 累计次数 ≥ 阈值」——
// 老问题只要今天还在冒就提醒，昨天之后再没出现的就不打扰。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    CLIENT_ERROR_ALERT_THRESHOLD,
    CLIENT_ERROR_ALERT_WINDOW_MS,
    emptyClientErrorAlert,
    summarizeClientErrorAlert,
} from "../src/utils/clientErrorAlert";
import type { ClientErrorGroup } from "../src/API/methods/audit";

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const HOUR = 60 * 60 * 1000;

function group(over: Partial<ClientErrorGroup> = {}): ClientErrorGroup {
    return {
        key: "k1",
        source: "unhandledrejection",
        message: "boom",
        count: 1,
        lastAt: new Date(NOW - HOUR).toISOString(),
        paths: ["/"],
        ...over,
    };
}

test("空数据：不报警，各项为 0", () => {
    assert.deepEqual(summarizeClientErrorAlert([], NOW), emptyClientErrorAlert());
    const none = summarizeClientErrorAlert(null, NOW);
    assert.equal(none.shouldAlert, false);
    assert.equal(none.worstCount, 0);
});

test("24h 内重复到阈值：报警，并带上最热那条的次数与消息", () => {
    const s = summarizeClientErrorAlert(
        [group({ count: CLIENT_ERROR_ALERT_THRESHOLD, message: "API错误: 502" })],
        NOW
    );
    assert.equal(s.shouldAlert, true);
    assert.equal(s.worstCount, CLIENT_ERROR_ALERT_THRESHOLD);
    assert.equal(s.worstMessage, "API错误: 502");
    assert.equal(s.activeFingerprints, 1);
});

test("次数只差一次就不报警（阈值边界）", () => {
    const s = summarizeClientErrorAlert([group({ count: CLIENT_ERROR_ALERT_THRESHOLD - 1 })], NOW);
    assert.equal(s.shouldAlert, false);
    assert.equal(s.worstCount, CLIENT_ERROR_ALERT_THRESHOLD - 1);
});

test("昨天之后再没出现过的老问题不打扰（哪怕累计 99 次）", () => {
    const s = summarizeClientErrorAlert(
        [group({ count: 99, lastAt: new Date(NOW - 2 * CLIENT_ERROR_ALERT_WINDOW_MS).toISOString() })],
        NOW
    );
    assert.equal(s.shouldAlert, false);
    assert.equal(s.activeFingerprints, 0);
    assert.equal(s.worstCount, 0);
});

test("时间戳解析不出来（脏数据）时忽略，不凭脏数据报警", () => {
    const s = summarizeClientErrorAlert([group({ count: 100, lastAt: "not-a-date" })], NOW);
    assert.equal(s.shouldAlert, false);
    assert.equal(s.activeFingerprints, 0);
});

test("多个指纹：activeFingerprints 只数窗口内的，worst 取最大", () => {
    const s = summarizeClientErrorAlert(
        [
            group({ key: "hot", count: 9, message: "hot" }),
            group({ key: "cold", count: 50, lastAt: new Date(NOW - 3 * 24 * HOUR).toISOString() }),
            group({ key: "warm", count: 2, message: "warm" }),
        ],
        NOW
    );
    assert.equal(s.activeFingerprints, 2, "只数 24h 内还在发生的");
    assert.equal(s.worstCount, 9);
    assert.equal(s.worstMessage, "hot");
    assert.equal(s.shouldAlert, true);
});

test("消息截断到 80 字（提示条里不该塞一整段堆栈）", () => {
    const s = summarizeClientErrorAlert([group({ count: 10, message: "x".repeat(500) })], NOW);
    assert.equal(s.worstMessage.length, 80);
});

test("窗口与阈值可覆盖（便于以后按设置调）", () => {
    const g = [group({ count: 3, lastAt: new Date(NOW - 10 * HOUR).toISOString() })];
    assert.equal(summarizeClientErrorAlert(g, NOW, { threshold: 3 }).shouldAlert, true);
    assert.equal(summarizeClientErrorAlert(g, NOW, { threshold: 3, windowMs: 5 * HOUR }).shouldAlert, false);
});
