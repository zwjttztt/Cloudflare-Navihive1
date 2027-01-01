// server/startupChecks.ts
// 自托管启动自检（从 server/entry.ts 纯提取，行为逐字不变）。
//
// 为什么拆出来：entry.ts 一 import 就会建库、监听端口，单测没法直接引；
// 启动期的 5 条「配置能跑但跑错了」告警 + 快照陈旧检查此前因此一直 0% 行覆盖。
// 这里把「收集告警」做成纯函数（文件系统与时钟可注入），entry.ts 只负责打印，
// 于是每条误配都有行为级回归测试，而不用拉起一个真服务。

import { readdirSync as fsReaddirSync, statSync as fsStatSync } from "node:fs";
import path from "node:path";
import { isPublicHost } from "./net";

export interface StartupChecksInput {
    env: Record<string, string | undefined>;
    host: string;
    /** NAVIHIVE_TRUST_XFF === "1" */
    trustXff: boolean;
    /** NAVIHIVE_TRUST_X_REAL_IP === "1" */
    trustXRealIp: boolean;
    cronInProcess: boolean;
    cronToken: string;
    authEnabled: boolean;
    dbFile: string;
    /** 可注入用于测试；默认读真实 fs */
    readdirSync?: (dir: string) => string[];
    statSync?: (file: string) => { mtimeMs: number };
    /** 可注入用于测试；默认 Date.now() */
    now?: number;
}

/**
 * 按原先顺序收集启动期告警（不打印、不抛错、不阻断启动）。
 * 五类：X-Real-IP 单独开 / cron 全关 / 公网+XFF / AUTH_ENABLED 关 / 本地快照过旧。
 */
export function collectStartupWarnings(input: StartupChecksInput): string[] {
    const out: string[] = [];
    const {
        env, host, trustXff, trustXRealIp,
        cronInProcess, cronToken, authEnabled, dbFile,
    } = input;
    const readdir = input.readdirSync ?? fsReaddirSync;
    const stat = input.statSync ?? fsStatSync;
    const now = input.now ?? Date.now();

    if (trustXRealIp && !trustXff) {
        out.push("⚠️ 设了 NAVIHIVE_TRUST_X_REAL_IP=1 但 NAVIHIVE_TRUST_XFF=0：X-Real-IP 只在两个开关都开时才读，当前设置无效（入口也会把该头删掉）。");
    }
    // 「配置本身能跑但跑错了」的两类情况，不报错、不阻断启动，只说一句：
    // 现象离原因很远（定时任务悄悄不跑 / 一个人输错密码全站被锁），发现时往往已经很久。
    if (!cronInProcess && !cronToken) {
        out.push("⚠️ NAVIHIVE_CRON=0 且没配 NAVIHIVE_CRON_TOKEN：定时任务既不在进程内跑、也没有外部触发口，等于全关。二选一：去掉 NAVIHIVE_CRON=0，或配 token 后用 crontab/systemd timer 打 POST /__cron。");
    }
    if (isPublicHost(host) && trustXff) {
        out.push(`⚠️ 监听地址是 ${host}（非回环），而 XFF 信任是开的：客户端随手加一个 X-Forwarded-For 就能换一个限速桶，把登录爆破限速绕过去。前面确实挡了可信反代就忽略本条；直接暴露到公网请设 NAVIHIVE_TRUST_XFF=0。`);
    }
    // AUTH_SECRET 缺失已在启动前 assertAuthConfigOrExit() 挡掉，这里不再重复
    if (!authEnabled) {
        out.push("⚠️ AUTH_ENABLED 不是 true：站点当前无需登录即可读写，仅建议内网调试时这么用。");
    }
    // 启动自检：本地快照是否太久没更新（DATA-10 配套，非阻塞）。
    // 只在「已经有快照、但最新一份超过阈值」时才 warn；没有快照文件 = 静默。
    // 扫描目录默认是数据库所在目录，可用 NAVIHIVE_BACKUP_DIR 改；阈值默认 30 天。
    const warnDays = Number(env.NAVIHIVE_BACKUP_WARN_DAYS || "30");
    const scanDir = env.NAVIHIVE_BACKUP_DIR || path.dirname(path.resolve(dbFile));
    try {
        const stem = path.basename(dbFile).replace(/\.[^.]+$/, "");
        const re = new RegExp("^" + stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "-.+\\.db$");
        const files = readdir(scanDir).filter(f => re.test(f));
        if (files.length > 0) {
            const newest = Math.max(...files.map(f => stat(path.join(scanDir, f)).mtimeMs));
            const days = Math.floor((now - newest) / 86_400_000);
            if (days >= warnDays) {
                out.push(
                    `⚠️ 距上次本地快照已 ${days} 天（阈值 ${warnDays} 天）：建议运行 node scripts/backup-sqlite.mjs 备份，` +
                        `或检查定时任务是否还在跑。`
                );
            }
        }
    } catch {
        // 目录不存在 / 无权限都静默跳过：自检失败绝不能阻断启动
    }
    return out;
}

/** 把收集到的告警逐条打印（原样沿用 entry.ts 的 console.warn） */
export function logStartupWarnings(
    input: StartupChecksInput,
    warn: (message: string) => void = console.warn
): void {
    for (const message of collectStartupWarnings(input)) warn(message);
}
