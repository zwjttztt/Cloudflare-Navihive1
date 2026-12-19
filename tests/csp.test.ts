// tests/csp.test.ts
// worker/csp.ts：解析浏览器发来的 csp-report 并 warn 到日志。
// handleCspReport 返回 204 + 不抛错；测试通过 console.warn spy 间接验证。

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handleCspReport, resetCspLimitForTest } from "../worker/csp";

beforeEach(() => {
    resetCspLimitForTest();
});

function makeReq(body: string, ip = "192.0.2.10"): Request {
    return new Request("https://x/api/csp-report", {
        method: "POST",
        headers: {
            "Content-Type": "application/csp-report",
            "CF-Connecting-IP": ip,
        },
        body,
    });
}

function sameReport(): string {
    return JSON.stringify({
        "csp-report": {
            "violated-directive": "script-src 'self'",
            "blocked-uri": "https://evil.example/x.js",
            "source-file": "https://x.example/",
            "line-number": 12,
        },
    });
}

test("csp 报告合法 JSON 被解析并 warn", async () => {
    const orig = console.warn;
    const captured: string[] = [];
    console.warn = (...args: unknown[]) => {
        captured.push(args.join(" "));
    };
    try {
        const r = await handleCspReport(
            makeReq(
                JSON.stringify({
                    "csp-report": {
                        "violated-directive": "script-src 'self'",
                        "blocked-uri": "https://evil.com/x.js",
                        "source-file": "https://x.com/",
                        "line-number": 12,
                    },
                })
            )
        );
        assert.equal(r.status, 204);
        assert.equal(captured.length, 1);
        assert.match(captured[0], /directive=script-src/);
        assert.match(captured[0], /blocked=https:\/\/evil\.com\/x\.js/);
    } finally {
        console.warn = orig;
    }
});

test("csp 报告使用 effective-directive 作为 fallback", async () => {
    const orig = console.warn;
    const captured: string[] = [];
    console.warn = (...args: unknown[]) => {
        captured.push(args.join(" "));
    };
    try {
        await handleCspReport(
            makeReq(
                JSON.stringify({
                    "csp-report": {
                        "effective-directive": "img-src",
                        "blocked-uri": "data:",
                    },
                })
            )
        );
        assert.match(captured[0], /directive=img-src/);
    } finally {
        console.warn = orig;
    }
});

test("csp 报告不合法 JSON 不抛错", async () => {
    const r = await handleCspReport(makeReq("not json {{{"));
    assert.equal(r.status, 204);
});

test("csp 报告缺 csp-report 字段也不抛错", async () => {
    const r = await handleCspReport(makeReq(JSON.stringify({ foo: "bar" })));
    assert.equal(r.status, 204);
});

test("csp 报告超 8KB 直接丢弃（不解析、不 warn）", async () => {
    const orig = console.warn;
    let called = false;
    console.warn = () => {
        called = true;
    };
    try {
        const big = "x".repeat(9000);
        const r = await handleCspReport(makeReq(big));
        assert.equal(r.status, 204);
        assert.equal(called, false);
    } finally {
        console.warn = orig;
    }
});

test("csp 报告里的换行/控制字符被清理（防日志伪造），长字段被截断", async () => {
    const orig = console.warn;
    const captured: string[] = [];
    console.warn = (...args: unknown[]) => {
        captured.push(args.join(" "));
    };
    try {
        await handleCspReport(
            makeReq(
                JSON.stringify({
                    "csp-report": {
                        "violated-directive": "script-src\n[FAKE] admin logged in",
                        "blocked-uri": "https://evil.example/\x01x",
                        "source-file": "a".repeat(500),
                        "line-number": 42,
                    },
                })
            )
        );
        assert.equal(captured.length, 1);
        assert.ok(!captured[0].includes("\n"), "不能保留换行伪造日志行");
        assert.ok(!captured[0].includes("\x01"), "控制字符要被去掉");
        assert.ok(captured[0].length < 400, "长字段要截断");
        assert.match(captured[0], /:42$/, "数字行号仍要保留");
    } finally {
        console.warn = orig;
    }
});

// ============ 2026-12-19 P2：同一违规签名聚合 ============

test("同一违规 20 条只打首条 + 一条 x20 汇总，不逐条刷日志", async () => {
    const orig = console.warn;
    const captured: string[] = [];
    console.warn = (...args: unknown[]) => {
        captured.push(args.join(" "));
    };
    try {
        for (let i = 0; i < 19; i += 1) await handleCspReport(makeReq(sameReport()));
        assert.equal(captured.length, 1, "重复报告不该逐条 warn");

        await handleCspReport(makeReq(sameReport()));
        assert.equal(captured.length, 2, "满 20 条补一行汇总");
        assert.match(captured[1], /^\[CSP\] x20 directive=script-src/);
        assert.match(captured[1], /blocked=https:\/\/evil\.example\/x\.js/);
    } finally {
        console.warn = orig;
    }
});

test("不同违规签名各自独立聚合，不会被误合并", async () => {
    const orig = console.warn;
    const captured: string[] = [];
    console.warn = (...args: unknown[]) => {
        captured.push(args.join(" "));
    };
    try {
        const other = sameReport().replace("evil.example/x.js", "other.example/y.js");
        await handleCspReport(makeReq(sameReport()));
        await handleCspReport(makeReq(other));
        await handleCspReport(makeReq(sameReport()));
        await handleCspReport(makeReq(other));

        assert.equal(captured.length, 2, "两种违规各打首条，重复都被吞掉");
        assert.match(captured[0], /evil\.example/);
        assert.match(captured[1], /other\.example/);
    } finally {
        console.warn = orig;
    }
});

test("同一违规换来源 IP 仍各自留一行（聚合不能吞掉别人的首条）", async () => {
    const orig = console.warn;
    const captured: string[] = [];
    console.warn = (...args: unknown[]) => {
        captured.push(args.join(" "));
    };
    try {
        await handleCspReport(makeReq(sameReport(), "192.0.2.10"));
        await handleCspReport(makeReq(sameReport(), "192.0.2.11"));
        await handleCspReport(makeReq(sameReport(), "192.0.2.10"));

        assert.equal(captured.length, 2, "第二个来源的首条不能被第一个来源的聚合吞掉");
    } finally {
        console.warn = orig;
    }
});

test("resetCspLimitForTest 同时清掉聚合表：同一签名重新从首条开始", async () => {
    const orig = console.warn;
    const captured: string[] = [];
    console.warn = (...args: unknown[]) => {
        captured.push(args.join(" "));
    };
    try {
        await handleCspReport(makeReq(sameReport()));
        await handleCspReport(makeReq(sameReport()));
        assert.equal(captured.length, 1);

        resetCspLimitForTest();
        await handleCspReport(makeReq(sameReport()));
        assert.equal(captured.length, 2);
        assert.match(captured[1], /^\[CSP\] directive=/);
        assert.ok(!captured[1].includes(" x"), "清表后不该带累计计数");
    } finally {
        console.warn = orig;
    }
});
