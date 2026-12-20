// server/upgrade/spool.ts
// spool 模式（2026-10-22）：把「执行重建」挪出本进程。
//
// 为什么：原先本进程直接调 Docker API、再起 helper 容器跑 `docker compose up`，
// 代价是**必须把 /var/run/docker.sock 挂进应用容器** —— 而 sock 等于宿主机 root：
// 容器一旦被攻破，攻击者能起特权容器、挂宿主目录、读全部数据。
// 试过用 socket-proxy 收权限（4.5），实测不可行：compose 需要 create/stop/networks/volumes，
// 而放开 `POST /containers/create` 的那一刻，加固就归零了。
//
// 所以变成：应用容器只往共享卷写一个请求文件，由独立的 upgrader 容器
// （持 sock、不开端口、不跑业务代码、不渲染用户内容）执行 compose。
// 应用容器从此**零 daemon 权限**。配了 NAVIHIVE_UPGRADE_SPOOL 就启用。
//
// 那台 upgrader 容器跑什么：`deploy/upgrader/upgrade-loop.sh`（仓库文件，compose 的
// `upgrader.command` 只是 exec 它）。它是本文件这套 sock 路径的**另一份实现**，
// 两份的锚点必须同步 —— 见 upgradeHealth.ts 文件头与 tests/systemUpgradeGuard.test.ts。

import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "../../shared/logger";
import { rollbackTerminalEvent } from "../upgradeHealth";

/**
 * spool 目录：每次调用现读环境变量（而不是模块加载时定死）。
 * 2026-12-20 演练后改为函数：单测要在同一进程里切换目录验证多种 state 形态；
 * 线上行为不变（env 启动后就不再变）。
 */
export function spoolDir(): string {
    return (process.env.NAVIHIVE_UPGRADE_SPOOL || "").trim();
}

/** 与 `deploy/upgrader/upgrade-loop.sh` 里 `sha256sum "$0"` 同口径 */
export function hashUpgraderScript(content: string | Uint8Array): string {
    return createHash("sha256").update(content).digest("hex");
}

let cachedExpectedHash: string | null | undefined;

/**
 * 镜像内那份升级器脚本的 sha256。
 *
 * 为什么应用侧需要它：宿主机部署目录里的脚本可以与镜像不同步（R05 事故），
 * 应用把这份期望值写进 spool 请求，由宿主机脚本自检；不一致就拒绝升级。
 * 找不到文件时返回 null（本地 dev / 老镜像），请求里就不带这个字段，保持兼容。
 */
export function expectedUpgraderScriptHash(): string | null {
    if (cachedExpectedHash !== undefined) return cachedExpectedHash;
    const candidates = [
        join(dirname(fileURLToPath(import.meta.url)), "upgrade-loop.sh"),
        join(process.cwd(), "deploy/upgrader/upgrade-loop.sh"),
    ];
    for (const file of candidates) {
        try {
            cachedExpectedHash = hashUpgraderScript(readFileSync(file));
            return cachedExpectedHash;
        } catch {
            // 换下一个候选
        }
    }
    cachedExpectedHash = null;
    return null;
}

export interface SpoolState {
    phase?: string;
    image?: string;
    error?: string;
    startedAt?: number;
    finishedAt?: number;
    /** upgrade-loop.sh 自报的内容哈希；旧版脚本没有这个字段（P2-11） */
    scriptHash?: string;
}

export function spoolEnabled(): boolean {
    return spoolDir().length > 0;
}

/** 旧版脚本告警去重：同一进程只喊一次，别让每个轮询请求都刷一条 */
let warnedMissingScriptHash = false;
let warnedScriptMismatch = false;

/** 读升级器写的状态；读不到/坏掉一律当 idle（前端会退化成「看版本号变没变」） */
export function readSpoolState(): SpoolState {
    const dir = spoolDir();
    if (!dir) return {};
    try {
        const parsed = JSON.parse(readFileSync(`${dir}/state.json`, "utf8")) as SpoolState;
        if (!parsed || typeof parsed !== "object") return {};
        // P2-11：新版 upgrade-loop.sh 会自报 scriptHash；没有这个字段 = 宿主机还在跑旧脚本。
        // 这是「为什么线上行为与仓库不一致」的经典来源，必须喊出来而不是静默继续。
        const expected = expectedUpgraderScriptHash();
        if (expected && parsed.scriptHash && parsed.scriptHash !== expected && !warnedScriptMismatch) {
            warnedScriptMismatch = true;
            logger.error(
                "升级器脚本哈希与镜像内版本不一致：宿主机部署目录里的 upgrade-loop.sh 可能是旧脚本",
                { component: "upgrade", expected, actual: parsed.scriptHash }
            );
        }
        if (parsed.phase && !parsed.scriptHash && !warnedMissingScriptHash) {
            warnedMissingScriptHash = true;
            logger.warn(
                "升级器未上报脚本哈希：宿主机可能在跑旧版 upgrade-loop.sh，本次升级行为与仓库版本可能不一致",
                { component: "upgrade" }
            );
        }
        return parsed;
    } catch {
        return {};
    }
}

/**
 * spool 模式的回滚终态**只能被读到**：相位是 upgrader 容器写进 state.json 的，
 * 本进程没参与那次判定 —— 唯一能观察到它的地方是 GET /api/system/upgrade 的轮询。
 * 所以在那里补一条结构化事件（`upgrade.rollback.failed`，见 upgradeHealth.ts）。
 *
 * 三条约束（缺一条这个事件就会变成噪音，而噪音型事件等于没有）：
 *   · 只对两个**回滚终态**发。`idle` / `pulling` / `recreating` / `failed` 都不是回滚，
 *     尤其 `failed`（重建失败、没走门禁）是另一类事，别混进来；
 *   · 按 `phase:时间戳` **去重**：前端点完升级会连着轮询好几秒，不去重就是每个请求一条；
 *   · 去重状态是模块级的（不是每个请求各自一份），进程被换掉后自然清零，
 *     不影响下一次升级 —— 同一进程里发生第二次回滚（换了新的 finishedAt）照样会报。
 *
 * ⚠️ 与 sock 模式那条（selfUpgrade 的失败分支）是同一事件名的两个触发点，字段由
 * rollbackTerminalEvent 统一生成，别在这里另拼一份。
 */
let lastReportedRollback = "";

export function reportRollbackOnce(state: SpoolState): void {
    const phase = state.phase;
    if (phase !== "rolled_back" && phase !== "rollback_failed") return;
    const stamp = typeof state.finishedAt === "number" ? state.finishedAt : (state.startedAt ?? 0);
    const key = `${phase}:${stamp}`;
    if (key === lastReportedRollback) return;
    lastReportedRollback = key;
    const event = rollbackTerminalEvent(phase, {
        reason: typeof state.error === "string" ? state.error : "",
        // 升级器只写目标镜像引用；升级前的旧版本在宿主机上只剩 ImageID，没法当版本号报
        toVersion: typeof state.image === "string" ? state.image : "",
    });
    logger[event.level](event.message, event.fields);
}

/** 仅测试用：清掉进程级去重标记（同一进程里的多个用例要反复验证告警与回滚上报） */
export function resetSpoolStateForTests(): void {
    warnedMissingScriptHash = false;
    warnedScriptMismatch = false;
    lastReportedRollback = "";
}

/**
 * 提交升级请求。
 * ⚠️ 先写临时文件再 rename：升级器可能在同一瞬间读到半截 JSON，
 *    原子替换能保证它要么看到完整文件、要么看不到。
 */
export function requestUpgradeViaSpool(by: string): void {
    const dir = spoolDir();
    if (!dir) {
        throw new Error("未启用 spool 升级（NAVIHIVE_UPGRADE_SPOOL 未设置）");
    }
    const expectedScriptHash = expectedUpgraderScriptHash();
    // 只读一次状态用于告警（陈旧脚本 / 哈希不一致），**不再据此拒绝提交**。
    //
    // 2026-12-20 演练实测：state.json 是**上一次运行**留下的快照，不是「当前运行脚本」
    // 的证据 —— 旧脚本写出的 state 没有 scriptHash，按它一票否决会让请求永远写不出去；
    // 即便之后同步了新脚本并重建 upgrader，那份陈旧 state 仍在，死锁照样成立
    //（只能手工删 state.json 才能恢复）。同理，旧 state 里的旧哈希也不代表现在。
    // 权威门禁在脚本侧：请求携带 expectedScriptHash，升级器拿自己的
    // SCRIPT_HASH 比对，不一致就写 phase:failed 且不 pull / 不重建。
    readSpoolState();

    const tmp = `${dir}/request.tmp`;
    writeFileSync(
        tmp,
        JSON.stringify({ at: Date.now(), by, ...(expectedScriptHash ? { expectedScriptHash } : {}) }),
        "utf8"
    );
    renameSync(tmp, `${dir}/request`);
}
