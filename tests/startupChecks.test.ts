// tests/startupChecks.test.ts
// 自托管启动自检（server/startupChecks.ts）的行为级测试。
//
// 2027-01-01 阶段 1：这段逻辑原先内联在 server/entry.ts 的 server.listen 回调里，
// 而 entry.ts 一 import 就会建库监听，单测进不来，于是五条误配告警 + 快照陈旧检查
// 长期 0% 行覆盖。纯提取后这里逐条钉住「该响的响、不该响的不响、fs 出错不阻断」。
import test from "node:test";
import assert from "node:assert/strict";
import { collectStartupWarnings, logStartupWarnings, type StartupChecksInput } from "../server/startupChecks";

const DAY = 86_400_000;
const NOW = Date.parse("2027-01-01T00:00:00.000Z");

function base(overrides: Partial<StartupChecksInput> = {}): StartupChecksInput {
    return {
        env: {},
        host: "127.0.0.1",
        trustXff: false,
        trustXRealIp: false,
        cronInProcess: true,
        cronToken: "",
        authEnabled: true,
        dbFile: "/app/data/navihive.db",
        readdirSync: () => [],
        statSync: () => ({ mtimeMs: NOW }),
        now: NOW,
        ...overrides,
    };
}

test("配置正常且没有快照文件时一条告警都不发", () => {
    assert.deepEqual(collectStartupWarnings(base()), []);
});

test("四类误配各给一条人话告警，顺序沿用 entry.ts（TRUST_XFF 开关与另几条互斥）", () => {
    const warnings = collectStartupWarnings(
        base({
            host: "0.0.0.0",
            trustXff: false,
            trustXRealIp: true,
            cronInProcess: false,
            cronToken: "",
            authEnabled: false,
        })
    );
    assert.equal(warnings.length, 3);
    assert.match(warnings[0]!, /TRUST_X_REAL_IP=1.*TRUST_XFF=0/);
    assert.match(warnings[1]!, /NAVIHIVE_CRON=0.*NAVIHIVE_CRON_TOKEN/);
    assert.match(warnings[2]!, /AUTH_ENABLED 不是 true/);
});

test("TRUST_XFF / TRUST_X_REAL_IP 都开、或 cron 配了 token 时不误报", () => {
    const publicWithTrustedProxy = collectStartupWarnings(base({
        host: "0.0.0.0",
        trustXff: true,
        trustXRealIp: true,
        cronInProcess: false,
        cronToken: "fixture-token",
    }));
    // 公网 + XFF 信任仍提醒核查反代；回环地址下则一条都不报
    assert.equal(publicWithTrustedProxy.length, 1);
    assert.match(publicWithTrustedProxy[0]!, /监听地址是 0\.0\.0\.0.*XFF/);
    assert.deepEqual(
        collectStartupWarnings(base({
            host: "127.0.0.1",
            trustXff: true,
            trustXRealIp: true,
            cronInProcess: false,
            cronToken: "fixture-token",
        })),
        []
    );
});

test("快照陈旧检查：只认同名 stem 的 .db，过阈值才告警，可用环境变量调阈值", () => {
    const readdirSync = () => [
        "navihive.db", // 现役库，不是快照
        "navihive-20261201.db", // 31 天前
        "other-20260101.db", // 别的前缀
    ];
    const statSync = (file: string) => ({
        mtimeMs: file.includes("20261201") ? NOW - 31 * DAY : NOW,
    });

    const stale = collectStartupWarnings(base({ readdirSync, statSync }));
    assert.equal(stale.length, 1);
    assert.match(stale[0]!, /距上次本地快照已 31 天（阈值 30 天）/);

    const relaxed = collectStartupWarnings(
        base({ env: { NAVIHIVE_BACKUP_WARN_DAYS: "40" }, readdirSync, statSync })
    );
    assert.deepEqual(relaxed, []);

    const customDir = collectStartupWarnings(
        base({
            env: { NAVIHIVE_BACKUP_DIR: "/bak", NAVIHIVE_BACKUP_WARN_DAYS: "7" },
            readdirSync,
            statSync,
        })
    );
    assert.equal(customDir.length, 1);
    assert.match(customDir[0]!, /阈值 7 天/);
});

test("快照目录不存在 / 无权限时静默跳过，绝不阻断启动", () => {
    const warnings = collectStartupWarnings(
        base({
            readdirSync: () => {
                throw new Error("ENOENT");
            },
        })
    );
    assert.deepEqual(warnings, []);
});

test("logStartupWarnings 按原顺序逐条输出", () => {
    const printed: string[] = [];
    logStartupWarnings(
        base({ cronInProcess: false, authEnabled: false }),
        message => printed.push(message)
    );
    assert.equal(printed.length, 2);
    assert.match(printed[0]!, /NAVIHIVE_CRON=0/);
    assert.match(printed[1]!, /AUTH_ENABLED/);
});
