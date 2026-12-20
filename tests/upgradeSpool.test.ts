// tests/upgradeSpool.test.ts
// spool 升级的应用侧行为（server/upgrade/spool.ts）—— 2026-12-20 第 10 批运维演练后补。
//
// 背景（生产实测的死锁）：旧版 upgrade-loop.sh 写出的 state.json 没有 scriptHash，
// requestUpgradeViaSpool 曾按「上一次 state 无 scriptHash」一票否决，连 request 都不写；
// 之后即使同步了新脚本并重建 upgrader，那份陈旧 state 还在，死锁依旧，只能手工删
// state.json 才恢复。修复后：state.json 只是**上一次运行的快照**，应用侧只告警不拒绝；
// 权威门禁是脚本侧对请求里 expectedScriptHash 的比对。
//
// 这里逐条钉住：
//   - 无 state / 旧脚本留下的无 scriptHash state / 哈希不一致的旧 state → 都写 request；
//   - request 里带着镜像内脚本的期望哈希；
//   - 读 state 的容错（缺文件 / 坏 JSON / 非对象）与一次性告警去重；
//   - 回滚终态上报的去重与级别。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    expectedUpgraderScriptHash,
    readSpoolState,
    reportRollbackOnce,
    requestUpgradeViaSpool,
    resetSpoolStateForTests,
    spoolDir,
    spoolEnabled,
} from "../server/upgrade/spool";

const ENV_KEY = "NAVIHIVE_UPGRADE_SPOOL";
const originalEnv = process.env[ENV_KEY];

/** 建一个临时 spool 目录并切 env；fn 结束后恢复 env 并删目录 */
function withSpool(fn: (dir: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "navihive-spool-test-"));
    process.env[ENV_KEY] = dir;
    try {
        fn(dir);
    } finally {
        if (originalEnv === undefined) delete process.env[ENV_KEY];
        else process.env[ENV_KEY] = originalEnv;
        rmSync(dir, { recursive: true, force: true });
    }
}

/** 捕获 console.warn / error（logger.warn/error 走 console[level](message, fields)） */
function captureConsole<T>(fn: () => T): { result: T; warns: unknown[][]; errors: unknown[][] } {
    const warns: unknown[][] = [];
    const errors: unknown[][] = [];
    const realWarn = console.warn;
    const realError = console.error;
    console.warn = ((...args: unknown[]) => {
        warns.push(args);
    }) as typeof console.warn;
    console.error = ((...args: unknown[]) => {
        errors.push(args);
    }) as typeof console.error;
    try {
        return { result: fn(), warns, errors };
    } finally {
        console.warn = realWarn;
        console.error = realError;
    }
}

function writeState(dir: string, state: unknown): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "state.json"), typeof state === "string" ? state : JSON.stringify(state), "utf8");
}

test("spoolDir / spoolEnabled：每次调用现读环境变量（未设置或空白 = 关闭）", () => {
    delete process.env[ENV_KEY];
    try {
        assert.equal(spoolDir(), "");
        assert.equal(spoolEnabled(), false);
        process.env[ENV_KEY] = "   ";
        assert.equal(spoolEnabled(), false);
        process.env[ENV_KEY] = "  /spool  ";
        assert.equal(spoolDir(), "/spool", "首尾空白要去掉");
        assert.equal(spoolEnabled(), true);
    } finally {
        if (originalEnv === undefined) delete process.env[ENV_KEY];
        else process.env[ENV_KEY] = originalEnv;
    }
});

test("readSpoolState：未启用 / 缺文件 / 坏 JSON / 非对象一律当 {}，有效状态原样返回", () => {
    delete process.env[ENV_KEY];
    resetSpoolStateForTests();
    assert.deepEqual(readSpoolState(), {}, "未启用 spool 时没有 state");

    withSpool(dir => {
        assert.deepEqual(readSpoolState(), {}, "缺 state.json");
        writeState(dir, "{不是 json");
        assert.deepEqual(readSpoolState(), {}, "坏 JSON");
        writeState(dir, "null");
        assert.deepEqual(readSpoolState(), {}, "null 不是状态对象");

        const state = { phase: "done", image: "", error: "", startedAt: 1, finishedAt: 2, scriptHash: "a".repeat(64) };
        writeState(dir, state);
        assert.deepEqual(readSpoolState(), state);
    });
});

test("readSpoolState：旧脚本缺 scriptHash 只告警一次，不反复刷日志", () => {
    resetSpoolStateForTests();
    withSpool(dir => {
        writeState(dir, { phase: "done", image: "", error: "", startedAt: 1, finishedAt: 2 });
        const first = captureConsole(() => readSpoolState());
        assert.equal(first.warns.length, 1, "首次读到无 scriptHash 的 state 要告警");
        assert.match(String(first.warns[0][0]), /未上报脚本哈希/);
        const second = captureConsole(() => readSpoolState());
        assert.equal(second.warns.length, 0, "同一进程只喊一次，别让每个轮询都刷一条");
        assert.equal(second.result.phase, "done", "告警归告警，状态照常返回");
    });
});

test("readSpoolState：scriptHash 与镜像内脚本不一致要报 error（同样只一次）", () => {
    resetSpoolStateForTests();
    withSpool(dir => {
        writeState(dir, { phase: "done", scriptHash: "f".repeat(64) });
        const first = captureConsole(() => readSpoolState());
        assert.equal(first.errors.length, 1, "哈希不一致是 error 级");
        assert.match(String(first.errors[0][0]), /不一致/);
        const second = captureConsole(() => readSpoolState());
        assert.equal(second.errors.length, 0, "同一进程只喊一次");
    });
});

test("requestUpgradeViaSpool：未启用 spool 直接抛错（不写任何文件）", () => {
    delete process.env[ENV_KEY];
    try {
        assert.throws(() => requestUpgradeViaSpool("owner"), /未启用 spool 升级/);
    } finally {
        if (originalEnv === undefined) delete process.env[ENV_KEY];
        else process.env[ENV_KEY] = originalEnv;
    }
});

test("requestUpgradeViaSpool：全新部署（没有 state.json）写 request，带镜像内脚本期望哈希", () => {
    withSpool(dir => {
        captureConsole(() => requestUpgradeViaSpool("owner"));
        assert.ok(existsSync(join(dir, "request")), "应原子落成 request 文件");
        assert.equal(existsSync(join(dir, "request.tmp")), false, "临时文件应被 rename 掉");
        const req = JSON.parse(readFileSync(join(dir, "request"), "utf8")) as {
            at?: unknown;
            by?: unknown;
            expectedScriptHash?: unknown;
        };
        assert.equal(typeof req.at, "number");
        assert.equal(req.by, "owner");
        assert.equal(
            req.expectedScriptHash,
            expectedUpgraderScriptHash(),
            "请求要带镜像内脚本的期望哈希，供宿主机脚本自检",
        );
        assert.match(String(req.expectedScriptHash), /^[0-9a-f]{64}$/);
    });
});

test("回归（2026-12-20 演练死锁）：旧脚本留下的无 scriptHash 终态 state 不得阻止提交", () => {
    resetSpoolStateForTests();
    withSpool(dir => {
        // 旧脚本写出的真实形态：有 phase 没有 scriptHash
        writeState(dir, { phase: "done", image: "", error: "", startedAt: 1797756571000, finishedAt: 1797756578000 });
        const cap = captureConsole(() => requestUpgradeViaSpool("owner"));
        assert.equal(cap.warns.length, 1, "陈旧脚本要告警，但不能一票否决");
        assert.ok(existsSync(join(dir, "request")), "必须写出 request —— 否则只能手工删 state.json 才能恢复");
        const req = JSON.parse(readFileSync(join(dir, "request"), "utf8")) as { expectedScriptHash?: string };
        assert.equal(req.expectedScriptHash, expectedUpgraderScriptHash());
        // state.json 保持原样（由升级器消费请求后重写），应用侧只读不删
        const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as { phase?: string };
        assert.equal(state.phase, "done");
    });
});

test("上一次 state 的 scriptHash 与镜像不一致也只告警，仍写 request（脚本侧握手兜底）", () => {
    resetSpoolStateForTests();
    withSpool(dir => {
        writeState(dir, { phase: "done", scriptHash: "f".repeat(64) });
        const cap = captureConsole(() => requestUpgradeViaSpool("owner"));
        assert.equal(cap.errors.length, 1, "旧哈希不一致应告警");
        assert.ok(existsSync(join(dir, "request")), "旧状态不代表当前脚本，不能据此拒绝");
    });
});

test("上一次 state 的 scriptHash 与镜像一致 → 照常写 request，且不告警", () => {
    resetSpoolStateForTests();
    withSpool(dir => {
        const expected = expectedUpgraderScriptHash();
        assert.ok(expected);
        writeState(dir, { phase: "done", scriptHash: expected });
        const cap = captureConsole(() => requestUpgradeViaSpool("owner"));
        assert.equal(cap.warns.length + cap.errors.length, 0, "一致时不应有告警");
        assert.ok(existsSync(join(dir, "request")));
    });
});

test("requestUpgradeViaSpool：已有旧 request 也会被原子覆盖成新请求", () => {
    withSpool(dir => {
        writeFileSync(join(dir, "request"), "stale-payload", "utf8");
        captureConsole(() => requestUpgradeViaSpool("second"));
        const req = JSON.parse(readFileSync(join(dir, "request"), "utf8")) as { by?: string };
        assert.equal(req.by, "second");
        assert.equal(existsSync(join(dir, "request.tmp")), false);
    });
});

test("reportRollbackOnce：回滚终态按 phase+时间戳去重，级别与文案跟着终态走", () => {
    resetSpoolStateForTests();
    const rolled: Parameters<typeof reportRollbackOnce>[0] = {
        phase: "rolled_back",
        error: "升级失败，已自动回滚到上一版本",
        image: "",
        startedAt: 100,
        finishedAt: 200,
    };
    const first = captureConsole(() => reportRollbackOnce(rolled));
    assert.equal(first.warns.length, 1, "rolled_back 是 warn 级");
    assert.match(String(first.warns[0][0]), /已自动回滚到上一版本/);

    const dup = captureConsole(() => reportRollbackOnce(rolled));
    assert.equal(dup.warns.length, 0, "同一终态（phase+finishedAt）只报一次");

    const next = captureConsole(() => reportRollbackOnce({ ...rolled, finishedAt: 300 }));
    assert.equal(next.warns.length, 1, "换了新的 finishedAt 说明是下一次回滚，要再报");

    const failed = captureConsole(() =>
        reportRollbackOnce({
            phase: "rollback_failed",
            error: "回滚也失败，需人工介入：回滚 compose 退出码 1",
            image: "",
            startedAt: 400,
            finishedAt: 500,
        }),
    );
    assert.equal(failed.errors.length, 1, "rollback_failed 是 error 级");
    assert.match(String(failed.errors[0][0]), /回滚未成功/);

    const notRollback = captureConsole(() =>
        reportRollbackOnce({ phase: "failed", error: "拉取镜像失败", startedAt: 600, finishedAt: 700 }),
    );
    assert.equal(notRollback.warns.length + notRollback.errors.length, 0, "普通 failed 不是回滚事件");
});
