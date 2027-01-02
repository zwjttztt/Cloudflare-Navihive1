// worker/loginGuardCore.ts
// 限速系统的**类型 + 常量 + 纯计算函数**——从 loginGuard.ts 拆出（阶段 1 大文件拆分）。
//
// 为什么拆：loginGuard.ts 1294 行里前 ~300 行是「不碰 D1 / configs / 网络」的
// 纯类型、纯常量、纯函数；后半 ~1000 行才是真正的 D1 读写与闸门逻辑。
// 拆开后纯函数可以在单测里直接引（不需要 mock NavigationAPI），
// loginGuard.ts 只剩 D1 操作，两边的阅读半径都收窄。
//
// ⚠️ 这个文件**不 import NavigationAPI**——它是类型与纯函数的真源；
//    loginGuard.ts 从这里 import 并 re-export（15 个测试文件不用改 import 路径）。

import { REAL_IP_HEADER, X_REAL_IP_HEADER } from "./httpUtils";

// ============ 类型 ============

export interface LoginGuard {
    count: number;
    /** 解锁时刻（毫秒时间戳）；0 表示当前不在锁定期 */
    until: number;
}

/** 存储结构：扁平的 {count, until} 是旧格式（全站一把锁），新格式按桶名索引 */
export interface GuardState extends LoginGuard {
    /** 该桶最后一次被写入的时刻（毫秒），用于清理长期不活动的桶 */
    seen?: number;
}
export type GuardStore = Record<string, GuardState>;

/** 导出限速的状态：比 LoginGuard 多一个「上次动它的时刻」，用来判断计数该不该重置 */
export interface ExportGuard extends LoginGuard {
    /** 该桶最后一次被写入的时刻（毫秒）；读不到就当 0 */
    seen?: number;
}

export interface GuardDecision {
    /** true = 已被限流，这次不该再往下走 */
    limited: boolean;
    /** 还要等多少秒才解锁（未限流时是 0），给调用方写提示语 */
    retryAfter: number;
}

// ============ 常量 ============
// 前 5 次给手滑留余地，之后每次等待时间翻倍
export const LOGIN_GUARD_KEY = "auth.loginGuard";
export const LOGIN_FREE_ATTEMPTS = 5;
export const LOGIN_BASE_LOCK_MS = 60_000; // 第 6 次起锁 1 分钟
export const LOGIN_MAX_LOCK_MS = 30 * 60_000; // 最多 30 分钟

/**
 * 共享桶（P1-2，2026-11）：自托管反代同机部署且没开 TRUST_XFF 时，
 * 唯一能拿到的身份是 socket 对端 = 回环地址 —— 所有真实用户都长在这一个地址上。
 * clientBucket 返回这个显式桶名而不是 "127.0.0.1"，登录入口据此改用
 * 「宽限次数 20 + 失败后软节流（不硬锁）」策略：硬锁等于任何一个人都能把全站登录挡门外。
 */
export const LOGIN_GLOBAL_BUCKET = "login:global";
/** 共享桶下的宽限次数：全站一个桶，5 次会把正常用户误伤，20 次兼顾爆破成本 */
export const LOGIN_FREE_ATTEMPTS_SHARED = 20;

export const MAX_BUCKETS = 2_000;
export const BUCKET_IDLE_MS = 24 * 60 * 60 * 1000;

export const INIT_GUARD_KEY = "auth.initGuard";
export const INIT_FREE_ATTEMPTS = 20;
export const INIT_BASE_LOCK_MS = 30_000; // 第 21 次起锁 30 秒
export const INIT_MAX_LOCK_MS = 10 * 60_000; // 最多 10 分钟

export const REGISTER_GUARD_KEY = "auth.registerGuard";
export const REGISTER_FREE_ATTEMPTS = 10;
export const REGISTER_BASE_LOCK_MS = 60_000; // 第 11 次起锁 1 分钟
export const REGISTER_MAX_LOCK_MS = 30 * 60_000; // 最多 30 分钟

export const RECOVER_GUARD_KEY = "auth.recoverGuard";
export const RECOVER_FREE_ATTEMPTS = 10;
export const RECOVER_BASE_LOCK_MS = 60_000; // 第 11 次起锁 1 分钟
export const RECOVER_MAX_LOCK_MS = 30 * 60_000; // 最多 30 分钟

export const EXPORT_GUARD_KEY = "auth.exportGuard";
export const EXPORT_FREE_ATTEMPTS = 10;
export const EXPORT_BASE_LOCK_MS = 5 * 60_000; // 第 11 次起锁 5 分钟
export const EXPORT_MAX_LOCK_MS = 30 * 60_000; // 最多 30 分钟
/** 计数多久没动就归零（1 小时）。不能「成功就清零」——那会让限速形同虚设 */
export const EXPORT_COUNT_RESET_MS = 60 * 60 * 1000;

export const WRITE_GUARD_KEY = "auth.writeGuard";
export const WRITE_FREE_ATTEMPTS = 120;
export const WRITE_BASE_LOCK_MS = 30_000; // 第 121 次起锁 30 秒
export const WRITE_MAX_LOCK_MS = 10 * 60_000; // 最多 10 分钟
export const WRITE_COUNT_RESET_MS = 60 * 1000;

export const CONFIG_GUARD_KEY = "auth.configGuard";
export const CONFIG_FREE_ATTEMPTS = 30;
export const CONFIG_BASE_LOCK_MS = 30_000;
export const CONFIG_MAX_LOCK_MS = 10 * 60_000;
export const CONFIG_COUNT_RESET_MS = 60 * 1000;

export const DAV_GUARD_KEY = "auth.davGuard";
export const DAV_FREE_ATTEMPTS = 10;
export const DAV_BASE_LOCK_MS = 60_000;
export const DAV_MAX_LOCK_MS = 30 * 60_000;
export const DAV_COUNT_RESET_MS = 60 * 1000;

export const SHARE_GUARD_KEY = "auth.shareGuard";
export const SHARE_FREE_ATTEMPTS = 5;
export const SHARE_BASE_LOCK_MS = 5 * 60_000; // 第 6 次起锁 5 分钟
export const SHARE_MAX_LOCK_MS = 60 * 60_000; // 最多 1 小时
export const SHARE_COUNT_RESET_MS = 15 * 60_000; // 15 分钟没动静就重新数

export const VERIFY_PW_GUARD_KEY = "auth.verifyPasswordGuard";
export const VERIFY_PW_FREE_ATTEMPTS = 5;
export const VERIFY_PW_BASE_LOCK_MS = 10 * 60_000; // 第 6 次起锁 10 分钟
export const VERIFY_PW_MAX_LOCK_MS = 10 * 60_000; // 封顶也是 10 分钟
export const VERIFY_PW_COUNT_RESET_MS = 10 * 60_000; // 10 分钟没动静就重新数

/**
 * 所有限速桶所属的 configs 键（= 新表里的 bucket_key）。
 * 新增一把锁时**必须往这里加一条**，否则它的桶永远不会被裁。
 */
export const RATE_LIMIT_GUARD_KEYS: readonly string[] = [
    LOGIN_GUARD_KEY,
    INIT_GUARD_KEY,
    REGISTER_GUARD_KEY,
    RECOVER_GUARD_KEY,
    EXPORT_GUARD_KEY,
    WRITE_GUARD_KEY,
    CONFIG_GUARD_KEY,
    DAV_GUARD_KEY,
    SHARE_GUARD_KEY,
    VERIFY_PW_GUARD_KEY,
];

// ============ 纯计算函数 ============

/**
 * 是不是回环身份（P1-2）：`127.x` / `::1` / `::ffff:127.x` / 字面 `localhost`。
 * 自托管同机反代（Nginx 容器 host 网络 → 127.0.0.1:8787）与本地 curl 都长这样。
 */
export function isLoopbackIdentity(value: string): boolean {
    const v = value.toLowerCase();
    if (v === "::1" || v === "localhost") return true;
    return v.startsWith("127.") || v.startsWith("::ffff:127.");
}

/**
 * 取客户端标识（限速分桶用）。
 *
 * Cloudflare 部署下 `CF-Connecting-IP` 由平台注入、客户端伪造不了，直接用。
 * 自托管（没有 CF-Connecting-IP）时，**默认不再信任 `X-Forwarded-For`**：
 * 否则攻击者每次换一个 XFF 首段就能换一个新桶，把爆破限速彻底绕过去。
 * 只有在「明确把 Worker 放在可信反代后面、反代会老实填 XFF」的部署里，
 * 才把 `NAVIHIVE_TRUST_XFF=1` 打开、显式允许读 XFF 首段。
 *
 * ⚠️ 2026-11-01 XFF 绕过加固：即便 TRUST_XFF=1，只要反代用的是**追加模式**
 * （`$proxy_add_x_forwarded_for`），XFF 首段仍是客户端自己填的 —— 随机换一个
 * 就换一个新桶，登录 / 注册 / 分享口令的爆破锁等于没有。所以信任链里插一档
 * `X-Real-IP`（见 X_REAL_IP_HEADER）：部署模板让 Nginx 用覆盖模式写它，
 * 客户端带来的值进不了应用，伪造不了。取值顺序变为：
 *   CF-Connecting-IP → X-Real-IP（两个开关都为真时）→ XFF 首段 → 入口 socket 对端
 * 反代没配 X-Real-IP 的老部署自动回退 XFF 首段（与旧行为一致），
 * 部署侧把 XFF 改成覆盖模式（见 deploy/nginx 模板）后彻底封死。
 *
 * ⚠️ 2026-11-02：`X-Real-IP` **也不过是客户端可填的头**，必须有独立开关
 * `NAVIHIVE_TRUST_X_REAL_IP`。只跟着 TRUST_XFF 放行是不够的：TRUST_XFF=1 只说明
 * 「这层反代老实写 XFF」，不代表它写了 X-Real-IP（Caddy / Traefik 默认就不写），
 * 那种部署里客户端自带的 `X-Real-IP` 会原样透传，每请求换一个就是全新空桶 ——
 * 五类限速同时失效，且每次尝试仍要跑一遍 PBKDF2（CPU 放大）。所以只有
 * trustXForwardedFor 与 trustXRealIp 同时为真才读这一档。
 *
 * 不信任且又拿不到真实 IP 时所有来源共用一个 `unknown` 桶 —— 最多只是限速粒度变粗，
 * 不会失守。
 *
 * ⚠️ 自托管（Node 直连、前面没有 Cloudflare）时前两条**都是客户端自己填的**：
 * 请求头里塞一个 `CF-Connecting-IP: 随机值`，每猜一次换一个就能无限换桶，
 * 登录爆破限速等于没有。所以最后一档读 `REAL_IP_HEADER`：那是 server/entry.ts
 * 从 socket 对端地址写进去的，且一律覆盖客户端带过来的值，伪造不了。
 * Workers 部署下 CF-Connecting-IP 永远命中第一档，这条链路不受影响。
 */
export function clientBucket(
    request: Request,
    trustXForwardedFor = false,
    trustXRealIp = false
): string {
    const cf = request.headers.get("CF-Connecting-IP");
    if (cf) return cf.slice(0, 64);
    if (trustXForwardedFor) {
        // 先问 Nginx 覆盖写入的 X-Real-IP（伪造不了），再回退 XFF 首段（追加模式下可伪造）。
        // ⚠️ X-Real-IP 必须第二个开关也开着才读：它是客户端可填的头，见函数头注释。
        if (trustXRealIp) {
            const real = request.headers.get(X_REAL_IP_HEADER);
            if (real && real.trim()) return real.trim().slice(0, 64);
        }
        const xff = (request.headers.get("X-Forwarded-For") || "").split(",")[0]?.trim();
        if (xff) return xff.slice(0, 64);
    }
    const real = request.headers.get(REAL_IP_HEADER);
    if (real) {
        const trimmed = real.trim().slice(0, 64);
        // P1-2 第三态：回环身份 → 共享桶。硬拿 "127.0.0.1" 当桶名，效果等于
        // 全站一把锁；换成显式的 LOGIN_GLOBAL_BUCKET，登录入口才有机会区别对待。
        // 其它消费方（注册 / 导出 / 写闸门）拿到的桶名分组语义不变（本来也全是同一个人）。
        if (isLoopbackIdentity(trimmed)) return LOGIN_GLOBAL_BUCKET;
        return trimmed;
    }
    return "unknown";
}

/**
 * 计算「第 count 次失败后还要锁多久」。前 freeAttempts 次给手滑留余地，
 * 之后每次等待时间翻倍、封顶 maxLockMs。登录 / 恢复限速共用，避免算法重复。
 */
export function computeLockAfterFailure(
    count: number,
    freeAttempts: number,
    baseLockMs: number,
    maxLockMs: number
): number {
    const over = count - freeAttempts;
    if (over <= 0) return 0;
    return Math.min(baseLockMs * Math.pow(2, over - 1), maxLockMs);
}

/**
 * 解析存储内容；读不出来 / 格式不对都当「没有限制」（不能因为存储异常把正常用户挡在门外）。
 *
 * 导出只为两件事：迁移步骤 `rate-limit-bucket-rows` 要把旧 JSON 搬进新表，
 * 以及单测要直接核对解析规则。**新代码不再往这份 JSON 写任何东西**。
 */
export function parseGuardStore(raw: string | null): GuardStore {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw) as unknown;
        // 旧格式（扁平的 {count, until}）折算成一个名为 legacy 的桶，升级不至于「越狱」：
        // 正在锁定期的话让它锁完，否则直接丢弃这个计数
        if (parsed && typeof parsed === "object" && !("buckets" in (parsed as object))) {
            const legacy = parsed as Partial<LoginGuard>;
            const until = typeof legacy.until === "number" ? legacy.until : 0;
            if (until > Date.now()) {
                return { legacy: { count: 0, until, seen: Date.now() } };
            }
            return {};
        }
        const buckets = (parsed as { buckets?: unknown }).buckets;
        return buckets && typeof buckets === "object" ? (buckets as GuardStore) : {};
    } catch {
        return {};
    }
}

/** 旧 JSON 路径序列化（loginGuard.ts 的 legacyMutateGuard / casWrite 用） */
export function serializeGuardStore(buckets: GuardStore): string {
    const now = Date.now();
    let entries = Object.entries(buckets).filter(([, v]) => {
        if (!v || typeof v !== "object") return false;
        if (typeof v.until === "number" && v.until > now) return true; // 还在锁定期，必须留着
        return typeof v.seen === "number" && now - v.seen < BUCKET_IDLE_MS;
    });

    // 桶太多（被一堆 IP 刷过）时先丢最久没动静的，始终给新来的 IP 留位置
    if (entries.length > MAX_BUCKETS) {
        entries = entries
            .sort((a, b) => (b[1].seen ?? 0) - (a[1].seen ?? 0))
            .slice(0, MAX_BUCKETS);
    }

    return JSON.stringify({ version: 2, buckets: Object.fromEntries(entries) });
}

/** 导出限速的桶：账号 + 来源 IP（未登录 / 取不到 uid 时按匿名算） */
export function exportBucket(
    request: Request,
    uid: number | null,
    trustXFF = false,
    trustXRealIp = false
): string {
    return `u${uid ?? "anon"}:${clientBucket(request, trustXFF, trustXRealIp)}`;
}

/**
 * 按「离上次动作多久」衰减地算出「这次该记第几次」。
 *
 * 不能「成功就清零」（那会让「操作 → 清零 → 再操作」无限循环，限速形同虚设），
 * 也**不能永不衰减**（正常用户天天点，攒够了每次都被锁几分钟，等于把正常用法当攻击打）。
 * 所以：隔开一个窗口以上就从第 1 次重新数，短时间连着打才会逐级变严。
 */
export function nextDecayedCount(
    guard: ExportGuard,
    windowMs: number,
    now = Date.now()
): number {
    const idle = guard.seen ? now - guard.seen : Infinity;
    return (idle > windowMs ? 0 : guard.count) + 1;
}

/** 下一次导出该记第几次：离上次导出超过一小时就从头数 */
export function nextExportCount(guard: ExportGuard, now = Date.now()): number {
    return nextDecayedCount(guard, EXPORT_COUNT_RESET_MS, now);
}

/** 写操作限速的桶：账号 + 来源 IP（未登录 / 取不到 uid 时按匿名算） */
export function writeBucket(
    request: Request,
    uid: number | null,
    trustXFF = false,
    trustXRealIp = false
): string {
    return `u${uid ?? "anon"}:${clientBucket(request, trustXFF, trustXRealIp)}`;
}

/** 这两类端点的桶：账号 + 来源 IP，与写操作同构（互不影响） */
export function endpointBucket(
    request: Request,
    uid: number | null,
    trustXFF = false,
    trustXRealIp = false
): string {
    return `u${uid ?? "anon"}:${clientBucket(request, trustXFF, trustXRealIp)}`;
}

/**
 * 分享口令的桶：来源 IP + 分享 token 前 16 位。
 *
 * token 是 64 位 hex，截 16 位（64 bit）做桶名足够区分，也避免把完整 token
 * 写进 configs 表 —— 那份记录虽然带 `auth.` 前缀不外泄，但没必要留可用的凭据。
 */
export function shareBucket(
    request: Request,
    token: string,
    trustXFF = false,
    trustXRealIp = false
): string {
    return `${clientBucket(request, trustXFF, trustXRealIp)}:s${token.slice(0, 16)}`;
}

/** 按账号分桶（拿不到账号时归到 anon，与写操作锁的口径一致） */
export function credentialBucket(uid: number | null): string {
    return `u${uid ?? "anon"}`;
}
