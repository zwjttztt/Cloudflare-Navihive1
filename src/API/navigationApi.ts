// src/API/navigationApi.ts
// NavigationAPI 这个类：字段 + 构造 + 账号作用域三件套，加上从 ./methods/*.ts
// 混回来的 126 个域方法。
//
// 为什么单独成一个文件（**打包需要，不是洁癖**）：
// 混回原型那句 Object.assign 是**模块顶层副作用**。只要它待在前端会碰到的模块里，
// Rollup 就没法把 126 个方法体（几乎全是 D1 的 SQL 字符串）从浏览器包里摇掉 ——
// 实测差 63 KB（gzip 15.5 KB），全是浏览器永远执行不到的死代码。
// 所以类放在这里，http.ts 只用 `export type` 再导出类型：类型在编译期就擦掉了，
// 运行时不会把这里拉进前端包。代价是 Worker / 测试要引类的**值**时得写这个文件。
//
// 方法体在 ./methods/*.ts，签名靠 interface 声明合并补回类上，对外签名一行没改。
//
// ⚠️ 字段与留在类里的几个方法**故意不加 private**：方法体分布在别的文件，
//    跨文件访问 private 成员 TS 不允许。它们是内部实现，外部不要直接碰。
// ⚠️ 别在 methods/*.ts 里 import 这个文件的值（会成环），只 import 类型。

import type { D1Database, Env } from "./schema";
import type { AccountSessionState } from "./types";
import { createKeyring } from "./crypto";
import type { Keyring } from "./crypto";
import type { MigrationApi } from "./methods/migration";
import type { AuthApi, AuthProbeResult } from "./methods/auth";
import type { RecoveryApi } from "./methods/recovery";
import type { AccountsApi } from "./methods/accounts";
import type { AuditApi } from "./methods/audit";
import type { DataApi } from "./methods/data";
import type { RecycleApi } from "./methods/recycle";
import type { ConfigApi } from "./methods/config";
import type { TransferApi } from "./methods/transfer";
import type { SessionsApi } from "./methods/sessions";
import type { IdempotencyApi } from "./methods/idempotency";
import type { AiApi } from "./methods/ai";
import { migrationImpl } from "./methods/migration";
// notesFtsReady 的getter 读它（真值放模块级，理由见 internals.ts 的注释）。
// internals.ts 不反向依赖本文件，这里不构成环。
import { migrationState } from "./methods/internals";
import { authImpl } from "./methods/auth";
import { recoveryImpl } from "./methods/recovery";
import { accountsImpl } from "./methods/accounts";
import { auditImpl } from "./methods/audit";
import { dataImpl } from "./methods/data";
import { notesImpl } from "./methods/notes";
import { groupSharesImpl } from "./methods/groupShares";
import { vaultImpl } from "./methods/vault";
import type { NotesApi } from "./methods/notes";
import type { VaultApi } from "./methods/vault";
import type { GroupShareApi } from "./methods/groupShares";
import { recycleImpl } from "./methods/recycle";
import { configImpl } from "./methods/config";
import { transferImpl } from "./methods/transfer";
import { sessionsImpl } from "./methods/sessions";
import { idempotencyImpl } from "./methods/idempotency";
import { aiImpl } from "./methods/ai";

/**
 * 「没开鉴权 + 一把密钥都没配 → 明文落库」这条告警每 isolate 只喊一次。
 * API 实例是每请求 new 一个，不加这个闩会变成每请求一条日志。
 */
let guestPlaintextWarned = false;

/**
 * 各域的方法签名在这里合并回类上（interface 与 class 同名会声明合并）。
 * 顺序无关，列出来是为了让 IDE 能跳到对应文件。
 */
// 下面两处的 class / interface 同名合并是刻意的，也是 TS 官方推荐的 mixin 写法。
// no-unsafe-declaration-merging 防的是「拿本地 interface 去改外部（DOM / 第三方库）的
// class」，那个确实危险；这里两个声明都在本文件里、都归我们控制，合并只是为了把
// methods/*.ts 里的方法签名补回类上，让 api.xxx() 有类型、也让漏搬的方法立刻报错。
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface NavigationAPI extends
    MigrationApi,
    AuthApi,
    RecoveryApi,
    AccountsApi,
    AuditApi,
    DataApi,
    NotesApi,
    GroupShareApi,
    VaultApi,
    RecycleApi,
    ConfigApi,
    TransferApi,
    SessionsApi,
    IdempotencyApi,
    AiApi {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- 同名 class/interface 合并是刻意的 mixin 写法，两个声明都在本仓库内、受我们控制
export class NavigationAPI {
    db: D1Database;
    authEnabled: boolean;
    // 来自 wrangler vars 的默认账号密码，仅在数据库里还没有凭据时用作种子
    seedUsername: string;
    seedPassword: string;
    secret: string;
    // AUTH_SECRET 是否真正配置（数据加密与 JWT 都没单独配时，它决定两者是否可用）
    secretConfigured: boolean;
    /**
     * 数据加密密钥环。加密调用一律走它，不再直接用 secret 字符串：
     * 环里可能同时挂着 DATA_ENCRYPTION_KEY（keyId 1，写入用它）与 AUTH_SECRET（keyId 0，解旧密文）。
     */
    keyring: Keyring;
    /** JWT 签发密钥：JWT_SECRET ?? AUTH_SECRET */
    jwtSecret: string;
    /** JWT 验签时依次尝试的密钥：当前 + 可选的旧值（平滑轮换用） */
    jwtKeys: string[];
    /** JWT 密钥是否真正配置：未配置且启用鉴权时 fail-closed（见 verifyToken / generateToken） */
    jwtSecretConfigured: boolean;
    // 恢复公钥（Ed25519 raw，base64url）：仅持公钥，私钥离线保管
    recoveryPubKey: string;
    // 令牌版本缓存（模块内按 isolate 读一次即可，改密时失效）
    tokenVersionCache: number | null = null;
    /** 每个账号各自的令牌版本缓存，避免每次鉴权都查一次 users 表 */
    accountVersionCache = new Map<number, number>();
    /** users 表里有没有账号：缓存住，决定「能否回落到 configs 老凭据」时每次都要问 */
    anyUserCache: boolean | null = null;
    /**
     * 会话存活状态缓存：uid -> 状态 + 读取时刻。
     *
     * 令牌是 30 天「记住我」签的，账号中途被停用 / 被清除时它并不会失效 ——
     * 光验签通过就放行的话，被清除的账号还能继续写库，数据会挂在一个已经不存在的
     * user_id 上变成孤儿。所以每个请求都要再确认一次账号还在。
     * 但每个请求都查一次 users 表太贵，这里缓存 SESSION_STATE_TTL_MS；
     * 停用 / 清除 / 重新启用这些会翻转结论的操作会主动把缓存清掉。
     */
    sessionStateCache = new Map<number, { state: AccountSessionState; at: number }>();
    /**
     * 本请求 verifyToken 那次 `authProbe` 的结果 —— **内部通道**，由 takeAuthProbe 取走。
     *
     * 为什么要有它：三读合一（见 auth.ts 的 AUTH_PROBE_SQL）在验签时就把账号态一起
     * 读回来了，中间件不该为同一件事再打一次库。但结论不能塞进 JWT payload（那会把
     * 一次性判据变成长期声明），所以留在实例上，只给同一个请求的中间件取用。
     *
     * 约束：uid + jti 都要对得上才认（见 takeAuthProbe）；取走即清空。
     */
    authProbeCache: { uid: number | null; jti: string; result: AuthProbeResult } | null = null;
    /**
     * 当前请求所属账号。由 Worker 在验签之后 setCurrentUser(id) 注入。
     * 为 null 表示「系统级调用」（未启用鉴权、或定时备份这类没有用户上下文的任务），
     * 此时不做数据过滤，保持升级前的行为。
     */
    currentUserId: number | null = null;
    /**
     * dbReady 的**实例覆盖值**：null = 跟随模块级（正常情况）。
     *
     * 为什么还需要实例这一层：迁移在单个请求内可能先把状态翻过来（runMigrations 收尾
     * 按失败步数置 false），而 `migrate()` 的结果对同一个实例来说是确定的事实；
     * 另外测试要能直接 `api.dbReady = true/false` 指定某个用例的起步状态。
     * 但它**不是**真值的来源 —— 真值在 migrationState.ready（模块级），见下面 getter。
     */
    dbReadyOverride: boolean | null = null;
    /**
     * 建表 / 迁移是否已经完整跑过一遍。
     *
     * 语义（2026-11-04，审查报告 R07 改）：
     *   · true  = 结构已尽力补齐 → 之后查询出错按「真·DB 异常」处理（unavailable，拦下）；
     *   · false = 库还没建好 → 只有「错误明确是缺表 / 缺列」时才补跑迁移重试一次
     *     （见 accounts.ts 的 getAccountSessionState）。
     *
     * ⚠️ 为什么是 getter 而不是普通字段：迁移每个 isolate 只跑一次（migrationState.promise），
     * 而 NavigationAPI 是**每个请求 new 一个**。结论存实例上（2026-11-04 之前就是）
     * 意味着冷启动后第二个请求起 dbReady 恒为 false，于是「未就绪才放行」这条豁免
     * 在稳态下永远成立 —— 任何一次账号态读失败都会莫名放行。真值因此搬到模块级
     * `migrationState.ready`，与 notesFtsReady 同一套做法（见 internals.ts 的注释）。
     *
     * 读：实例覆盖值优先，没设过就看模块级（跨请求可见的那份）。
     * 写：只落实例覆盖值；迁移路径自己同时写模块级（那边才是「这套库」的结论）。
     */
    get dbReady(): boolean {
        return this.dbReadyOverride ?? migrationState.ready;
    }
    set dbReady(value: boolean) {
        this.dbReadyOverride = value;
    }
    /**
     * DB 异常时的兜底取向。默认 fail-closed（查不到账号状态就拦下，见 dbReady 的注释）；
     * 但那意味着一次 D1 抖动就能把站点所有者自己也锁在门外，所以留一个开关：
     * 设 NAVIHIVE_SESSION_FAIL_OPEN_ON_ERROR=1 可临时恢复访问（出问题时的逃生口）。
     */
    readonly failOpenOnError: boolean;
    /**
     * 全文检索（FTS5 虚拟表 notes_fts）是否可用。
     *
     * 由迁移阶段探测（见 migrateNotesFtsTable）：建不出来就是 false，
     * 搜索退回 LIKE 全表扫。默认 false —— 没跑过迁移时按「不可用」处理，
     * 走的是一定正确的那条路，而不是「假设表在、然后 500」。
     *
     * ⚠️ 只读：真值存在 migrationState.ftsReady（模块级）。迁移只在 isolate 的
     * 第一个请求里跑，而 NavigationAPI 每个请求 new 一个 —— 存实例上会让
     * 「第一个请求之后」全部静默退化成 LIKE。见 internals.ts 的注释。
     */
    get notesFtsReady(): boolean {
        return migrationState.ftsReady;
    }

    /** 绑定当前账号（Worker 验签通过后调用）。传 null 表示系统级调用。 */
    setCurrentUser(id: number | null): void {
        this.currentUserId = id;
    }
    getCurrentUserId(): number | null {
        return this.currentUserId;
    }

    /**
     * 数据隔离：拼出「只属于当前账号」的 SQL 片段。
     * 没有用户上下文时返回空串（系统任务照旧看全量数据）。
     */
    scopeSql(hasWhere: boolean): string {
        if (this.currentUserId === null) return "";
        return `${hasWhere ? " AND " : " WHERE "}user_id = ?`;
    }

    /**
     * R2-1：命名化的 scopeSql —— 调用点写 `scopeSqlWhere()` / `scopeSqlAnd()`
     * 就能自解释，不必跳到定义处猜 `true` 代表什么。传反会拼出坏 SQL，
     * 而 currentUserId===null 时又恰好返回空串掩盖错误，属于高危裸布尔。
     * 旧调用点继续用 scopeSql(bool)，两边完全等价。
     */
    scopeSqlWhere(): string {
        return this.scopeSql(false);
    }

    /** 已有 WHERE 子句时追加账号隔离条件（带前导 AND） */
    scopeSqlAnd(): string {
        return this.scopeSql(true);
    }

    /** 配合 scopeSql：把当前账号 id 追加到绑定参数末尾 */
    scopeParams<T>(params: T[]): (T | number)[] {
        return this.currentUserId === null ? params : [...params, this.currentUserId];
    }
    constructor(env: Env) {
        this.db = env.DB;
        this.authEnabled = env.AUTH_ENABLED === "true";
        this.seedUsername = env.AUTH_USERNAME || "";
        this.seedPassword = env.AUTH_PASSWORD || "";
        // AUTH_SECRET：启用鉴权却没配 → fail-closed（空密钥，令牌签发/校验一律拒绝），
        // 不再降级到公开的硬编码默认密钥；鉴权关闭时安全边界不存在，用固定串签发 guest 令牌。
        if (env.AUTH_SECRET) {
            this.secret = env.AUTH_SECRET;
            this.secretConfigured = true;
        } else if (this.authEnabled) {
            this.secret = "";
            this.secretConfigured = false;
        } else {
            // AUTH_ENABLED=false：站点本来就对所有人开放，这里只用它签发一枚
            // guest 令牌维持会话（generateToken 必须要有一把 HMAC 密钥）。
            // ⚠️ 这串**只用于签发 guest 令牌**，绝不再当数据加密密钥用 —— 见下面。
            this.secret = "默认密钥，建议在生产环境中设置";
            this.secretConfigured = false;
        }
        // 数据加密：DATA_ENCRYPTION_KEY 优先，缺失时整环只有 AUTH_SECRET 一把（= 旧行为）
        //
        // 「不落密文」只在一个场景打开：没开鉴权 **且** 一把密钥都没配。
        // 那种部署里密钥只能是上面那串公开常量（它写在仓库里，谁都能读到），
        // 拿它「加密」站点密码只是把明文换个写法 —— 库被拖走照样一算就出来，
        // 反而让人以为数据在保护之下。明文至少是诚实的：
        //   · 存进 sites.password 的就是明文（不带 enc$ 前缀），
        //     decryptSecretDeep 认不出前缀就原样返回，读写两侧都不用改；
        //   · 之后配上 DATA_ENCRYPTION_KEY（或开鉴权配 AUTH_SECRET）就能切回真加密，
        //     老数据照样解得开（明文按明文读），不用停机迁移。
        // 为什么不选另一种（启动时强制要求密钥）：AUTH_ENABLED=false 是文档里
        // 写明的部署形态（本地 demo / 纯静态用法），为它把站点起不来是拿可用性换
        // 一个本来就不存在的安全边界 —— 那种模式下谁能写库，谁就能读库。
        //
        // ⚠️ 但**默认绝不能自动转明文**（2026-10-25 修正）：自动降级意味着
        // 「忘了配密钥」这个错误会静默通过，而明文会跟着备份文件一起被导出、
        // 上传到网盘 —— 那比「弱密钥加密」更糟（后者至少防住了拖库即读）。
        // 所以明文必须显式 opt-in：只有明确设置 ALLOW_PLAINTEXT_SECRETS=1 才走。
        // 「未启用鉴权 + 没配密钥」这种默认形态仍然加密，只是启动时喊一句警告。
        const plaintextSecrets = env.ALLOW_PLAINTEXT_SECRETS === "1";
        this.keyring = createKeyring({
            dataKey: env.DATA_ENCRYPTION_KEY,
            legacySecret: this.secret,
            plaintext: plaintextSecrets,
        });
        if (!plaintextSecrets && !this.authEnabled && !this.secretConfigured && !env.DATA_ENCRYPTION_KEY && !guestPlaintextWarned) {
            guestPlaintextWarned = true;
            console.warn(
                "⚠️ 未启用鉴权且未配置 AUTH_SECRET / DATA_ENCRYPTION_KEY：" +
                    "站点密码仍会加密落库，但用的是仓库里公开的常量（防拖库、不防知情者）。" +
                    "需要真加密请配置 DATA_ENCRYPTION_KEY（openssl rand -hex 32）。"
            );
        }
        if (plaintextSecrets && !guestPlaintextWarned) {
            // API 实例是每请求 new 一个，只在这里喊一次（每 isolate 一条）
            guestPlaintextWarned = true;
            console.warn(
                "⚠️ 未启用鉴权且未配置 AUTH_SECRET / DATA_ENCRYPTION_KEY：" +
                    "站点密码将按明文落库（不再用仓库里公开的常量做假加密）。" +
                    "需要静态加密请配置 DATA_ENCRYPTION_KEY（openssl rand -hex 32）。"
            );
        }
        // JWT：JWT_SECRET 优先，回退 AUTH_SECRET；JWT_SECRET_OLD 只在验签时兜底
        this.jwtSecret = env.JWT_SECRET || this.secret;
        const oldKey = env.JWT_SECRET_OLD || "";
        this.jwtKeys =
            oldKey && oldKey !== this.jwtSecret ? [this.jwtSecret, oldKey] : [this.jwtSecret];
        this.jwtSecretConfigured = Boolean(env.JWT_SECRET) || this.secretConfigured;
        this.recoveryPubKey = env.AUTH_RECOVERY_PUBLIC_KEY || "";
        this.failOpenOnError = env.NAVIHIVE_SESSION_FAIL_OPEN_ON_ERROR === "1";
    }
}

// 把各域的方法体混回原型。逐个 assign 而不是一次性 Object.assign(原型, a, b, c...)：
// 后者的重载只到三个源，而且一次性混入会让「哪个域没生效」难查。
for (const mixin of [migrationImpl, authImpl, recoveryImpl, accountsImpl, auditImpl, dataImpl, notesImpl, groupSharesImpl, vaultImpl, recycleImpl, configImpl, transferImpl, sessionsImpl, idempotencyImpl, aiImpl]) {
    Object.assign(NavigationAPI.prototype, mixin);
}

// 创建 API 辅助函数
export function createAPI(env: Env): NavigationAPI {
    return new NavigationAPI(env);
}
