// src/API/methods/accounts.ts
// NavigationAPI 的「accounts」域方法体。
//
// 这些是类的成员，只是搬到了独立文件：方法体与拆分前**逐字一致**，
// 用 `this: NavigationAPI` 让 TS 认得 this，再由 http.ts 用 Object.assign 混回原型。
// 别在这个文件里 new NavigationAPI，也别在模块顶层读它的状态。

import type { NavigationAPI } from "../http";
import { AUTH_PASSWORD_KEY, AUTH_USERNAME_KEY, DEFAULT_TOKEN_TTL, INACTIVE_DELETE_GRACE_DAYS_DEFAULT, INACTIVE_DELETE_GRACE_DAYS_KEY, INACTIVE_DISABLE_DAYS_DEFAULT, INACTIVE_DISABLE_DAYS_KEY, INVITE_TTL_SECONDS, REMEMBER_TOKEN_TTL, SESSION_STATE_TTL_MS } from "../configKeys";
import { hashPassword, isHashedPassword, validatePasswordStrength, verifyPassword, verifyPasswordAgainstDummyHash } from "../crypto";
import { D1PreparedStatement } from "../schema";
import { STARTER_GROUPS } from "../starterData";
import { AccountInfo, AccountSessionState, InviteInfo, LoginRequest, LoginResponse, RegisterResult, UserRecord, computeInactiveTimeline } from "../types";
import { errorMessageOf, isMissingSchemaError, randomInviteCode } from "./internals";
// 改密 / 注销前的「校验当前密码」要独立于登录那把锁再限一次流。
// 这里的 src → worker 引用看着逆着分层（平时是 worker 引 src），但它是**有意的**：
// 那把锁必须落在 D1 上（跨实例才有效），而它的实现与登录锁共用同一套 CAS 计数，
// 单独再抄一份迟早会在某一把上漏掉「计数要在 CAS 循环里算」这条。
import { credentialBucket, enforceCredentialGuard } from "../../../worker/loginGuard";
import { logger } from "../../../shared/logger";

/**
 * 新密码的准入规则。**注册、改密、auth/credentials 三处共用这一份** ——
 *
 * 以前两处各自为政：注册只问「有没有 6 位」，改密连问都不问
 * （`if (password)` 就写库）—— 于是改密能把密码设成 1 位，或者干脆设成账号名。
 * 后来改密补到了与注册一致的 6 位；2026-11（P2-6）三处**全部并入
 * `validatePasswordStrength`（≥12 位 + 不能全同字符）**：与改密 / 恢复那条线
 * 原有的 12 位策略对齐，不再出现「注册能设 6 位、改密却要 12 位」的拧巴。
 * 账号名相同那条是这里特有的（撞库脚本第一个试的就是它）。
 */
function validateNewPassword(password: string, username: string): { ok: boolean; message: string } {
    const strength = validatePasswordStrength(password);
    if (!strength.ok) return strength;
    // 密码 = 账号名是最省事的那种弱口令，撞库脚本第一个试的就是它
    if (username && password.toLowerCase() === username.toLowerCase()) {
        return { ok: false, message: "密码不能与账号名相同" };
    }
    return { ok: true, message: "" };
}

export interface AccountsApi {
    login(loginRequest: LoginRequest): Promise<LoginResponse>;
    hasAnyUser(): Promise<boolean>;
    disableLegacyCredentials(): Promise<void>;
    findUserByUsername(
        username: string
    ): Promise<{
        id: number;
        username: string;
        passwordHash: string;
        role: "owner" | "user";
        status: string | null;
    } | null>;
    findOwnerUser(): Promise<{ id: number; username: string } | null>;
    issueTokenForUser(
        uid: number,
        username: string, ttlSeconds?: number): Promise<string>;
    getUserById(id: number): Promise<UserRecord | null>;
    touchLastActive(uid: number): Promise<void>;
    getAccountSessionState(uid: number): Promise<AccountSessionState>;
    /**
     * 用 authProbe 已经顺手读到的账号态走同一套缓存（TTL / invalidate 语义一致）。
     * 纯内存操作，不碰 DB —— 这就是「三读合一」省下的那一次往返。
     */
    accountStateFromProbe(uid: number, probed: AccountSessionState): AccountSessionState;
    invalidateSessionState(uid: number): void;
    recordActiveLogin(uid: number): Promise<void>;
    listUsers(): Promise<AccountInfo[]>;
    setUserStatus(
        targetUid: number,
        status: "active" | "disabled",
        actorUid: number
    ): Promise<{ success: boolean; message?: string }>;
    sweepInactiveUsers(): Promise<{ disabled: number; deleted: number }>;
    getInactiveDisableDays(): Promise<number>;
    getInactiveGraceDays(): Promise<number>;
    findUserByIdWithRole(
        uid: number
    ): Promise<{ id: number; username: string; role: "owner" | "user" } | null>;
    verifyPasswordOfUser(userId: number, plain: string): Promise<boolean>;
    setUserPassword(userId: number, plain: string): Promise<boolean>;
    registerUser(
        username: string,
        password: string,
        inviteCode: string
    ): Promise<RegisterResult>;
    seedStarterData(userId: number): Promise<void>;
    checkInvite(code: string): Promise<{ ok: boolean; message: string; code: string }>;
    createInvite(createdBy: number): Promise<
        { success: boolean; message: string } & Partial<InviteInfo>
    >;
    deleteAccount(userId: number): Promise<{ success: boolean; message: string }>;
    updateCurrentCredentials(
        username: string,
        password: string,
        currentPassword: string
    ): Promise<{ success: boolean; message: string }>;
}

export const accountsImpl: AccountsApi = {

    // 验证用户登录（多账号：优先查 users 表，查不到再退回旧的单管理员凭据）
    login: async function (this: NavigationAPI, loginRequest: LoginRequest): Promise<LoginResponse> {
        // 令牌有效期：普通登录 1 天；勾选「记住我」则是 30 天，实现「一个月内免登录」
        const ttlSeconds = loginRequest.remember ? REMEMBER_TOKEN_TTL : DEFAULT_TOKEN_TTL;

        // 如果未启用身份验证，直接返回成功
        if (!this.authEnabled) {
            return {
                success: true,
                token: await this.generateToken({ username: "guest" }, ttlSeconds),
                message: "身份验证未启用，默认登录成功",
            };
        }

        // H1 fail-closed：启用鉴权却没配 JWT 密钥，登录无法签发令牌
        if (this.authEnabled && !this.jwtSecretConfigured) {
            return {
                success: false,
                message: "服务器未配置 JWT 密钥（JWT_SECRET / AUTH_SECRET），无法签发登录令牌，请联系管理员",
            };
        }

        await this.migrate();

        const user = await this.findUserByUsername(loginRequest.username);
        if (user) {
            // 验证用户名 + 密码哈希（定时间比较；存量明文会在首次登录后自动升级为哈希）
            const ok = await verifyPassword(loginRequest.password, user.passwordHash);
            if (!ok) {
                return { success: false, message: "用户名或密码错误" };
            }
            // 长期未登录被停用的账号不再放行：数据一条没删，
            // 等 owner 在「账号管理」里重新启用，或本人用恢复密钥找回（那条路走 recover，不受影响）
            if (user.status === "disabled") {
                return {
                    success: false,
                    message: "该账号因长期未登录已被停用，请联系站点所有者启用",
                };
            }
            // 存量明文迁移：登录成功就把明文换成哈希落库
            if (!isHashedPassword(user.passwordHash)) {
                await this.setUserPassword(user.id, loginRequest.password);
            }
            // 显式登录 = 确定在用：无条件刷新活跃时间（沉睡治理的锚点）
            await this.recordActiveLogin(user.id);
            const token = await this.generateToken(
                { username: user.username, uid: user.id, role: user.role },
                ttlSeconds
            );
            return {
                success: true,
                token,
                message: "登录成功",
                username: user.username,
                role: user.role,
            };
        }

        /**
         * 兼容：users 表里还没有这个账号时用 configs 里那份单管理员凭据再验一次。
         *
         * ⚠️ 这条回落过去有两个大坑，现在都被堵上：
         *   1. 回落签出的令牌只带 `{username}`，**没有 uid**。鉴权中间件看到没有 uid 就
         *      `setCurrentUser(null)`，而 scopeSql 在 null 时是不加条件的 —— 等于一张令牌
         *      能看到**所有账号**的站点与解密后的密码。
         *      现在只要 users 表里有账号就一律不回落；真回落时也必须绑到同名账号的 uid 上。
         *   2. configs 里那份凭据从不跟着 users 侧改密走：owner 改了账号名 / 改了密码之后，
         *      旧账号名 + 部署时的种子密码仍然登得进来（种子凭据来自部署变量，等同半公开）。
         *      现在改密 / 改名会同步把 configs 那份作废（见 disableLegacyCredentials）。
         */
        if (await this.hasAnyUser()) {
            // P2-7：账号不存在也要对固定假哈希烧一次满迭代 PBKDF2 ——
            // 否则「存在」与「不存在」的响应时间差一整个哈希的量，用户名枚举靠秒表就能做。
            await verifyPasswordAgainstDummyHash(loginRequest.password);
            return { success: false, message: "用户名或密码错误" };
        }

        const credentials = await this.getAuthCredentials();
        const passwordOk = await verifyPassword(loginRequest.password, credentials.password);
        if (loginRequest.username === credentials.username && passwordOk) {
            if (!isHashedPassword(credentials.password)) {
                await this.updateAuthCredentials(credentials.username, loginRequest.password);
            }
            // 即便 users 表为空也再找一次同名账号：万一存在，令牌必须带上它的 uid
            const legacyUser = await this.findUserByUsername(credentials.username);
            if (legacyUser) {
                await this.recordActiveLogin(legacyUser.id);
                return {
                    success: true,
                    token: await this.generateToken(
                        {
                            username: legacyUser.username,
                            uid: legacyUser.id,
                            role: legacyUser.role,
                        },
                        ttlSeconds
                    ),
                    message: "登录成功",
                    username: legacyUser.username,
                    role: legacyUser.role,
                };
            }
            return {
                success: true,
                token: await this.generateToken({ username: credentials.username }, ttlSeconds),
                message: "登录成功",
                username: credentials.username,
            };
        }

        return {
            success: false,
            message: "用户名或密码错误",
        };
    },

    /** users 表里有没有账号：有则不允许再落到 configs 那份老凭据上（见 login 里的注释） */
    hasAnyUser: async function (this: NavigationAPI ): Promise<boolean> {
        if (this.anyUserCache !== null) return this.anyUserCache;
        try {
            const row = await this.db
                .prepare("SELECT COUNT(*) AS total FROM users")
                .first<{ total: number }>();
            const has = (row?.total ?? 0) > 0;
            // 只在「有账号」时缓存：注册第一个账号之前要允许反复查
            if (has) this.anyUserCache = true;
            return has;
        } catch {
            // 表还没建好 = 还没迁移 = 确实没有账号
            return false;
        }
    },

    /**
     * 把 configs 里那份单管理员凭据作废。
     *
     * 多账号之后改密改的是 users 表，configs 里那份（部署种子凭据）会一直留着；
     * 只要它还在，旧账号名 + 旧密码就仍然是一条能登进来的旁路。每次成功改密 / 改名
     * 都把它删掉，让「改了密码」这件事真正生效。
     */
    disableLegacyCredentials: async function (this: NavigationAPI ): Promise<void> {
        try {
            await this.deleteConfig(AUTH_USERNAME_KEY);
            await this.deleteConfig(AUTH_PASSWORD_KEY);
            this.anyUserCache = true; // 走到这一步 users 表里肯定有账号
        } catch (error) {
            logger.error("清理旧管理员凭据失败:", { err: error, component: "accounts" })
        }
    },

    // ============ 多账号：用户与邀请码 ============
    /** 按账号名查用户（含哈希，只在服务端内部用） */
    findUserByUsername: async function (
        this: NavigationAPI,
        username: string
    ): Promise<{
        id: number;
        username: string;
        passwordHash: string;
        role: "owner" | "user";
        status: string | null;
    } | null> {
        try {
            const row = await this.db
                .prepare(
                    "SELECT id, username, password_hash, role, \"status\" FROM users WHERE username = ?"
                )
                .bind(username)
                .first<{
                    id: number;
                    username: string;
                    password_hash: string;
                    role: string;
                    status: string | null;
                }>();
            if (!row) return null;
            return {
                id: row.id,
                username: row.username,
                passwordHash: row.password_hash,
                role: row.role === "owner" ? "owner" : "user",
                status: row.status,
            };
        } catch {
            return null;
        }
    },

    /** 取首个 owner（恢复密钥默认重置它） */
    findOwnerUser: async function (this: NavigationAPI ): Promise<{ id: number; username: string } | null> {
        try {
            return await this.db
                .prepare("SELECT id, username FROM users WHERE role = 'owner' ORDER BY id LIMIT 1")
                .first<{ id: number; username: string }>();
        } catch {
            return null;
        }
    },

    /** 给指定账号签一张令牌（注册成功后直接登录，省得再回登录页输一遍） */
    issueTokenForUser: async function (
        this: NavigationAPI,
        uid: number,
        username: string,
        ttlSeconds: number = DEFAULT_TOKEN_TTL
    ): Promise<string> {
        return this.generateToken({ username, uid }, ttlSeconds);
    },
    getUserById: async function (this: NavigationAPI, id: number): Promise<UserRecord | null> {
        try {
            const row = await this.db
                .prepare("SELECT id, username, role, created_at FROM users WHERE id = ?")
                .bind(id)
                .first<UserRecord>();
            return row ?? null;
        } catch {
            return null;
        }
    },

    /**
     * 刷新「最后活跃时间」——限频为每天最多写一次，避免每个请求都往 D1 落一行。
     *
     * 只要令牌验过（含「记住我」的静默恢复）就算活跃：一个每天来、只是 cookie 还有效
     * 的人，不该被判成沉睡账号。SQL 里带上 last_active_at 过期条件，没到一天就 0 行变更。
     */
    touchLastActive: async function (this: NavigationAPI, uid: number): Promise<void> {
        const now = Math.floor(Date.now() / 1000);
        const threshold = now - 24 * 60 * 60;
        try {
            await this.db
                .prepare(
                    `UPDATE users SET last_active_at = ? WHERE id = ? AND (last_active_at IS NULL OR last_active_at < ?)`
                )
                .bind(now, uid, threshold)
                .run();
        } catch {
            // 列缺失 / 表异常都不该影响主流程
        }
    },

    /**
     * 令牌验签通过之后，再确认一次账号还在不在、有没有被停用。
     *
     * JWT 是自包含的，账号被停用或清除时它并不会失效 —— 「记住我」那张能活 30 天。
     * 只验签就放行的话：被停用的账号照样能改数据（等于停用形同虚设），
     * 被清除的账号写出来的行会挂在一个已不存在的 user_id 上变成孤儿数据。
     * 所以每个请求都要补这一问，用短缓存压掉查库开销（见 sessionStateCache）。
     *
     * ---- 2026-11-04（审查报告 R07）：异常分支的降级边界重写 ----
     *
     * 改之前是「按 dbReady 二选一」：!dbReady → 直接 active（fail-open）。
     * 但 dbReady 当年是**实例字段**，而 NavigationAPI 每个请求 new 一个 ——
     * 冷启动后第二个请求起它恒为 false，于是那条豁免在**稳态下永远成立**：
     * 任何一次读失败（事务冲突、D1 抖动、语法错）都被当成「首次建表」放行，
     * 「停用 / 清除的账号靠旧令牌继续过审」这道闸门其实从来没关上过。
     *
     * 现在的规则只有三条，全部可判定：
     *   1. 尚未就绪 + 错误**明确是缺表 / 缺列**（isMissingSchemaError）→ 首建豁免：
     *      `await this.migrate()` 补跑迁移，再**重试一次**；重试成功就采信重试的结果。
     *      这是唯一还允许放行的正常路径（首个请求上 users 表确实还没建出来）。
     *   2. 补跑迁移后仍失败，或错误压根不是缺表类（超时 / 连接失败 / 语法错）→
     *      `"unavailable"`（未知态）：不再返回 active，由鉴权中间件回 503。
     *   3. 逃生口 NAVIHIVE_SESSION_FAIL_OPEN_ON_ERROR=1：`"unavailable"` 降级成 `"active"`，
     *      并且**必须**留一条显式日志 —— 否则「谁把闸门打开了」事后无从查起。
     * 缓存规则不变：由异常推出的结论一律不进缓存（含 unavailable）。
     */
    getAccountSessionState: async function (this: NavigationAPI, uid: number): Promise<AccountSessionState> {
        const now = Date.now();
        const cached = this.sessionStateCache.get(uid);
        if (cached && now - cached.at < SESSION_STATE_TTL_MS) return cached.state;

        let state: AccountSessionState;
        // 由「查询出错」推出的结论不进缓存：缓存了就会让一次偶发抖动把人卡住整个 TTL，
        // 而且下次请求即便 DB 已经恢复也拿不到正确结论。
        let fromError = false;
        // 这一次异常里有没有补跑过迁移（只用于日志，现场要能分清「首建」与「真故障」）
        let caughtUpMigration = false;

        const readState = async (): Promise<AccountSessionState> => {
            const row = await this.db
                .prepare(`SELECT "status" FROM users WHERE id = ?`)
                .bind(uid)
                .first<{ status: string | null }>();
            if (!row) return "missing";
            return row.status === "disabled" ? "disabled" : "active";
        };

        /**
         * 「这次没结论」的统一出口。默认 unavailable（fail-closed）；
         * 逃生口打开时降级成 active，且**必须**打一条能被搜到的日志。
         */
        const unavailable = (reason: string): AccountSessionState => {
            if (!this.failOpenOnError) return "unavailable";
            logger.warn(
                "账号状态不可用，但逃生开关已打开（NAVIHIVE_SESSION_FAIL_OPEN_ON_ERROR=1）：本次按 active 放行",
                {
                    component: "accounts",
                    action: "getAccountSessionState",
                    uid,
                    reason,
                    dbReady: this.dbReady,
                    caughtUpMigration,
                    escapeHatch: "NAVIHIVE_SESSION_FAIL_OPEN_ON_ERROR",
                }
            );
            return "active";
        };

        try {
            state = await readState();
        } catch (error) {
            fromError = true;
            const message = errorMessageOf(error);
            const schemaMissing = isMissingSchemaError(error);
            // 先把诊断信息记下来再判定：这条分支只在「首次建表」或「真出问题」时走到，
            // 两种必须分得开 —— uid / 就绪状态 / 错误原文 / 是否补跑过迁移缺一不可。
            logger.warn("账号状态查询失败，正在判定是否属于首次建表：", {
                component: "accounts",
                action: "getAccountSessionState",
                uid,
                dbReady: this.dbReady,
                schemaMissing,
                err: message,
            });

            if (schemaMissing && !this.dbReady) {
                // 首建豁免：**只**认「还没迁移过 + 错误明确是缺表 / 缺列」这一种组合。
                // 补跑迁移后重试一次 —— 首次请求上 enforceAuth 排在 api.migrate() 之前
                // （见 worker/index.ts），所以这里必须自己把结构补齐。
                caughtUpMigration = true;
                try {
                    await this.migrate();
                    state = await readState();
                    // 重试成功 = 真读到的结论，不是异常推断 → 照常进缓存
                    fromError = false;
                } catch (retryError) {
                    logger.error("补跑迁移后账号状态仍读不出来：", {
                        component: "accounts",
                        action: "getAccountSessionState",
                        uid,
                        dbReady: this.dbReady,
                        err: errorMessageOf(retryError),
                    });
                    state = unavailable("补跑迁移后重试仍失败");
                }
            } else {
                // 已经就绪还读不出来（真·DB 异常），或错误不是缺表类（超时 / 连接失败 /
                // 语法错）—— 都不是「首建」能解释的，重跑迁移也没用，一律按不可用处理。
                state = unavailable(schemaMissing ? "已就绪但表结构仍缺失" : "非缺表类错误");
            }
        }

        if (fromError) this.sessionStateCache.delete(uid);
        else this.sessionStateCache.set(uid, { state, at: now });
        return state;
    },

    /**
     * 三读合一的账号态出口：authProbe 已经把 `users."status"` 读回来了，
     * 这里只负责让它走**和 getAccountSessionState 完全相同**的缓存语义。
     *
     * 为什么必须先查缓存再采信：
     *   缓存里那条结论（`SESSION_STATE_TTL_MS` 内）在改造前本来就会被优先返回 ——
     *   哪怕库里刚刚变了。直接采信刚读到的值会变成「同一请求内一会儿按缓存、一会儿按库」，
     *   那就是 30 秒的判定窗口被悄悄取消了。保持原样：缓存命中就还用缓存。
     *
     * 缓存里没有（或已过期）→ 写入刚读到的结论。改造前这里因为是「真读到的」，
     * 同样会进缓存（只有「由查询出错推出的结论」才不进缓存，那个分支在
     * getAccountSessionState 里，合并路径压根不会产生 fromError 结论）。
     */
    accountStateFromProbe: function (
        this: NavigationAPI,
        uid: number,
        probed: AccountSessionState
    ): AccountSessionState {
        const now = Date.now();
        const cached = this.sessionStateCache.get(uid);
        if (cached && now - cached.at < SESSION_STATE_TTL_MS) return cached.state;
        this.sessionStateCache.set(uid, { state: probed, at: now });
        return probed;
    },

    /** 停用 / 清除 / 重新启用之后调一下：缓存里那条结论已经不成立了 */
    invalidateSessionState: function (this: NavigationAPI, uid: number): void {
        this.sessionStateCache.delete(uid);
    },

    /** 显式登录成功：无条件刷新活跃时间（不受每天的限频影响） */
    recordActiveLogin: async function (this: NavigationAPI, uid: number): Promise<void> {
        const now = Math.floor(Date.now() / 1000);
        try {
            await this.db
                .prepare(`UPDATE users SET last_active_at = ? WHERE id = ?`)
                .bind(now, uid)
                .run();
        } catch {
            // 忽略
        }
    },

    /** 账号列表（owner 视角）：含停用状态、最后活跃、距停用/清除的推算时间 */
    listUsers: async function (this: NavigationAPI ): Promise<AccountInfo[]> {
        const disableDays = await this.getInactiveDisableDays();
        const graceDays = await this.getInactiveGraceDays();
        try {
            const result = await this.db
                .prepare(
                    `SELECT id, username, role, "status", last_active_at, disabled_at, created_at FROM users ORDER BY id`
                )
                .all<{
                    id: number;
                    username: string;
                    role: string;
                    status: string | null;
                    last_active_at: number | null;
                    disabled_at: number | null;
                    created_at: string | null;
                }>();
            const rows = result.results || [];
            return rows.map(row => {
                const status: AccountInfo["status"] = row.status === "disabled" ? "disabled" : "active";
                // created_at 是 SQLite TIMESTAMP 字符串，换算成秒级时间戳才好看倒计时
                const parsed = row.created_at ? Date.parse(row.created_at) : NaN;
                const createdAt = Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
                const timeline = computeInactiveTimeline(
                    {
                        status,
                        lastActiveAt: row.last_active_at,
                        disabledAt: row.disabled_at,
                        createdAt,
                    },
                    disableDays,
                    graceDays
                );
                return {
                    id: row.id,
                    username: row.username,
                    role: row.role === "owner" ? "owner" : "user",
                    status,
                    lastActiveAt: row.last_active_at,
                    disabledAt: row.disabled_at,
                    createdAt,
                    willDisableAt: timeline.willDisableAt,
                    willDeleteAt: timeline.willDeleteAt,
                };
            });
        } catch {
            return [];
        }
    },

    /**
     * owner 手动改某个账号的状态：
     *   - active   = 豁免：清掉停用时间、并把活跃时间刷成现在（否则立刻又会被判沉睡）；
     *   - disabled = 手动停用。
     * 只有 owner 能调；自己不能在这里把自己停用（走「注销账号」那条路）。
     */
    setUserStatus: async function (
        this: NavigationAPI,
        targetUid: number,
        status: "active" | "disabled",
        actorUid: number
    ): Promise<{ success: boolean; message?: string }> {
        const actor = await this.findUserByIdWithRole(actorUid);
        if (!actor || actor.role !== "owner") {
            return { success: false, message: "仅站点所有者可以管理账号" };
        }
        if (targetUid === actorUid && status === "disabled") {
            return { success: false, message: "不能在这里停用自己的账号，请用「注销账号」" };
        }
        const target = await this.findUserByIdWithRole(targetUid);
        if (!target) {
            return { success: false, message: "目标账号不存在" };
        }
        const now = Math.floor(Date.now() / 1000);
        try {
            if (status === "active") {
                await this.db
                    .prepare(
                        `UPDATE users SET "status" = 'active', disabled_at = NULL, last_active_at = ? WHERE id = ?`
                    )
                    .bind(now, targetUid)
                    .run();
            } else {
                await this.db
                    .prepare(`UPDATE users SET "status" = 'disabled', disabled_at = ? WHERE id = ?`)
                    .bind(now, targetUid)
                    .run();
            }
            await this.writeAudit(
                `auth.userStatus.${status}`,
                actor.username,
                "",
                `账号 ${target.username} 置为 ${status}`
            );
            this.invalidateSessionState(targetUid);
            return { success: true };
        } catch (error) {
            return {
                success: false,
                message: "更新失败：" + (error instanceof Error ? error.message : "未知错误"),
            };
        }
    },

    /**
     * 沉睡账号扫描（每周定时任务调用）。两步，都排除 owner（否则站点可能无人可管）：
     *   1. 停用：active 且「最后活跃（没有就用创建时间）」早于停用阈值 -> 置 disabled；
     *   2. 清除：disabled 且停用时间早于宽限期阈值 -> 硬删账号及其全部数据
     *      （user_configs / 它发的或用掉的邀请码 / 它名下的分组与卡片），真正释放 D1 行数。
     */
    sweepInactiveUsers: async function (this: NavigationAPI ): Promise<{ disabled: number; deleted: number }> {
        const disableDays = await this.getInactiveDisableDays();
        const graceDays = await this.getInactiveGraceDays();
        const now = Math.floor(Date.now() / 1000);
        const disableThreshold = now - disableDays * 24 * 60 * 60;
        const deleteThreshold = now - graceDays * 24 * 60 * 60;
        let disabled = 0;
        let deleted = 0;

        try {
            // 1) 先挑出要停用的 id（顺带拿到精确计数，UPDATE 的返回值拿不到变更行数）
            const candidates = await this.db
                .prepare(
                    `SELECT id FROM users
                     WHERE role != 'owner' AND "status" = 'active'
                       AND COALESCE(last_active_at, CAST(strftime('%s', created_at) AS INTEGER)) < ?`
                )
                .bind(disableThreshold)
                .all<{ id: number }>();
            const ids = candidates.results || [];

            if (ids.length > 0) {
                const update = await this.db
                    .prepare(
                        `UPDATE users
                         SET "status" = 'disabled', disabled_at = ?
                         WHERE role != 'owner' AND "status" = 'active'
                           AND COALESCE(last_active_at, CAST(strftime('%s', created_at) AS INTEGER)) < ?`
                    )
                    .bind(now, disableThreshold)
                    .run();
                disabled = update.success ? ids.length : 0;
                for (const { id } of ids) {
                    this.invalidateSessionState(id);
                    await this.writeAudit("auth.inactive.disable", String(id), "", "长期未登录，已停用");
                }
            }

            // 2) 宽限期满的直接清除
            const expired = await this.db
                .prepare(
                    `SELECT id FROM users
                     WHERE role != 'owner' AND "status" = 'disabled'
                       AND disabled_at IS NOT NULL AND disabled_at < ?`
                )
                .bind(deleteThreshold)
                .all<{ id: number }>();

            for (const { id } of expired.results || []) {
                const statements = [
                    this.db.prepare(`DELETE FROM user_configs WHERE user_id = ?`).bind(id),
                    this.db.prepare(`DELETE FROM invites WHERE created_by = ? OR used_by = ?`).bind(id, id),
                    this.db.prepare(`DELETE FROM sites WHERE user_id = ?`).bind(id),
                    this.db.prepare(`DELETE FROM groups WHERE user_id = ?`).bind(id),
                    this.db.prepare(`DELETE FROM users WHERE id = ?`).bind(id),
                ];
                await this.db.batch(statements);
                deleted++;
                this.invalidateSessionState(id);
                await this.writeAudit("auth.inactive.delete", String(id), "", "停用宽限期满，已清除");
            }
        } catch (error) {
            logger.error("沉睡账号扫描失败:", { err: error, component: "accounts" })
        }

        return { disabled, deleted };
    },

    /** 停用阈值（天）：configs 里没有就用默认 180 */
    getInactiveDisableDays: async function (this: NavigationAPI ): Promise<number> {
        const raw = parseInt((await this.getConfig(INACTIVE_DISABLE_DAYS_KEY)) || "", 10);
        return Number.isFinite(raw) && raw > 0 ? raw : INACTIVE_DISABLE_DAYS_DEFAULT;
    },

    /** 清除宽限期（天）：configs 里没有就用默认 30 */
    getInactiveGraceDays: async function (this: NavigationAPI ): Promise<number> {
        const raw = parseInt((await this.getConfig(INACTIVE_DELETE_GRACE_DAYS_KEY)) || "", 10);
        return Number.isFinite(raw) && raw > 0 ? raw : INACTIVE_DELETE_GRACE_DAYS_DEFAULT;
    },

    /** 按 id 查账号（带 role，用于 owner 权限判断） */
    findUserByIdWithRole: async function (
        this: NavigationAPI,
        uid: number
    ): Promise<{ id: number; username: string; role: "owner" | "user" } | null> {
        try {
            const row = await this.db
                .prepare("SELECT id, username, role FROM users WHERE id = ?")
                .bind(uid)
                .first<{ id: number; username: string; role: string }>();
            if (!row) return null;
            return {
                id: row.id,
                username: row.username,
                role: row.role === "owner" ? "owner" : "user",
            };
        } catch {
            return null;
        }
    },

    /**
     * 校验某个账号的密码是否正确（注销账号这类高危操作前再确认一次身份）。
     *
     * ⚠️ 前面那道节流是**这条链路唯一的限速**：调用方是「已登录」的
     * （DELETE /account 与 PUT /auth/credentials），登录那把锁根本管不到，
     * 而这里是全站最贵的一次哈希（PBKDF2 十万次迭代）+ 唯一一道门禁。
     * 被顶到锁上时返回 false —— 调用方按「密码不对」处理，
     * 但一次 PBKDF2 都不会跑（节流在算哈希之前，这才是它真正省钱的地方）。
     */
    verifyPasswordOfUser: async function (this: NavigationAPI, userId: number, plain: string): Promise<boolean> {
        const gate = await enforceCredentialGuard(this, credentialBucket(userId));
        if (gate.limited) return false;
        const user = await this.findUserByIdWithHash(userId);
        if (!user) return false;
        return verifyPassword(plain, user.passwordHash);
    },

    /** 写入账号密码（一律哈希，绝不落明文） */
    setUserPassword: async function (this: NavigationAPI, userId: number, plain: string): Promise<boolean> {
        const hashed = await hashPassword(plain);
        const result = await this.db
            .prepare("UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(hashed, userId)
            .run();
        return result.success;
    },

    /**
     * 注册新账号。必须带一枚有效邀请码 —— 注册入口是公开的，
     * 没有邀请码就等于任何人都能建号（邀请码是唯一的准入门槛）。
     */
    registerUser: async function (
        this: NavigationAPI,
        username: string,
        password: string,
        inviteCode: string
    ): Promise<RegisterResult> {
        await this.migrate();

        const name = (username || "").trim();
        if (name.length < 2 || name.length > 32) {
            return { success: false, message: "账号名长度需在 2 - 32 个字符之间" };
        }
        // 账号名不允许斜杠等会干扰展示的字符；空格一律挡掉，避免前后缀混淆
        if (!/^[^/\s]+$/.test(name)) {
            return { success: false, message: "账号名不能包含空格或斜杠" };
        }
        // 与改密共用同一份强度校验（见 validateNewPassword）
        const passwordCheck = validateNewPassword(password, name);
        if (!passwordCheck.ok) {
            return { success: false, message: passwordCheck.message };
        }

        const invite = await this.checkInvite((inviteCode || "").trim().toUpperCase());
        if (!invite.ok) return { success: false, message: invite.message };

        if (await this.findUserByUsername(name)) {
            return { success: false, message: "该账号名已被占用" };
        }

        const hashed = await hashPassword(password);
        let created: UserRecord | null;
        try {
            const row = await this.db
                .prepare(
                    "INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?) RETURNING id, username, role, created_at"
                )
                .bind(name, hashed, "user")
                .first<UserRecord>();
            created = row ?? null;
        } catch (error) {
            logger.error("创建账号失败:", { err: error, component: "accounts" })
            return { success: false, message: "创建账号失败，请重试" };
        }
        if (!created) return { success: false, message: "创建账号失败，请重试" };

        // 默认起手数据放到建号成功之后、消耗邀请码之前：
        // 就算写数据失败也只是「空账号」，不会把一个用掉的邀请码换来的账号丢掉
        await this.seedStarterData(created.id);

        // 邀请码一次性：并发下靠 used_at IS NULL 保证只有一个请求能标记成功
        const claimed = await this.db
            .prepare("UPDATE invites SET used_by = ?, used_at = ? WHERE code = ? AND used_at IS NULL")
            .bind(created.id, Math.floor(Date.now() / 1000), invite.code)
            .run();

        // 极端并发下码被抢走：账号已建出来，回滚掉更干净
        const changes = (claimed.meta as { changes?: number } | undefined)?.changes;
        if (!claimed.success || changes === 0) {
            await this.db.prepare("DELETE FROM users WHERE id = ?").bind(created.id).run();
            return { success: false, message: "邀请码已被使用" };
        }

        return { success: true, message: "注册成功", user: created };
    },

    /**
     * 给刚注册的账号塞一套默认分组与卡片。
     * 失败一律吞掉：起手数据只是「不至于空荡荡」，不能反过来让注册失败
     *（邀请码已经用掉了，这时候报错等于白白损失一个名额）。
     */
    seedStarterData: async function (this: NavigationAPI, userId: number): Promise<void> {
        try {
            const statements: D1PreparedStatement[] = [];

            for (let gi = 0; gi < STARTER_GROUPS.length; gi++) {
                const group = STARTER_GROUPS[gi];
                if (!group) continue; // 下标在范围内，严格层要求判空
                const inserted = await this.db
                    .prepare(
                        "INSERT INTO groups (name, order_num, user_id) VALUES (?, ?, ?) RETURNING id"
                    )
                    .bind(group.name, gi + 1, userId)
                    .all<{ id: number }>();
                const groupId = (inserted.results || [])[0]?.id;
                if (!groupId) continue;

                for (let si = 0; si < group.sites.length; si++) {
                    const site = group.sites[si];
                    if (!site) continue; // 同上
                    statements.push(
                        this.db
                            .prepare(
                                `INSERT INTO sites (group_id, name, url, icon, description, notes, username, password, order_num, user_id)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                            )
                            .bind(
                                groupId,
                                site.name,
                                site.url,
                                "",
                                site.description,
                                "",
                                "",
                                "",
                                si + 1,
                                userId
                            )
                    );
                }
            }

            if (statements.length > 0) await this.db.batch(statements);
        } catch (error) {
            logger.error("写入新账号默认数据失败:", { err: error, component: "accounts" })
        }
    },

    /** 校验邀请码是否还能用（不消耗） */
    checkInvite: async function (this: NavigationAPI, code: string): Promise<{ ok: boolean; message: string; code: string }> {
        if (!code) return { ok: false, message: "请填写邀请码", code };
        try {
            const row = await this.db
                .prepare("SELECT code, expires_at, used_at FROM invites WHERE code = ?")
                .bind(code)
                .first<{ code: string; expires_at: number; used_at: number | null }>();
            if (!row) return { ok: false, message: "邀请码无效", code };
            if (row.used_at) return { ok: false, message: "邀请码已被使用", code };
            if (row.expires_at < Math.floor(Date.now() / 1000)) {
                return { ok: false, message: "邀请码已过期（有效期 30 分钟，请重新生成）", code };
            }
            return { ok: true, message: "", code: row.code };
        } catch {
            return { ok: false, message: "邀请码校验失败，请重试", code };
        }
    },

    /** 生成一枚邀请码（已登录用户调用），30 分钟有效 */
    createInvite: async function (this: NavigationAPI, createdBy: number): Promise<
        { success: boolean; message: string } & Partial<InviteInfo>
    > {
        await this.migrate();
        const now = Math.floor(Date.now() / 1000);
        const expiresAt = now + INVITE_TTL_SECONDS;

        // 撞码概率极低，但仍留 5 次重试，撞上就换一串
        for (let i = 0; i < 5; i++) {
            const code = randomInviteCode();
            try {
                await this.db
                    .prepare(
                        "INSERT INTO invites (code, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)"
                    )
                    .bind(code, createdBy, now, expiresAt)
                    .run();
                return { success: true, message: "邀请码已生成", code, expiresAt, ttlSeconds: INVITE_TTL_SECONDS };
            } catch {
                // 撞主键，换一串再来
            }
        }
        return { success: false, message: "生成邀请码失败，请重试" };
    },

    /**
     * 注销账号：分组、站点、账号记录全部删除，不留任何残留。
     * 站点所有者不让注销（2026-10-17 用户要求）—— 站点不能没有管理者。
     * 前端同样不給 owner 入口，但这里必须兜底：只藏入口的话，脚本照样能调
     * API 把 owner 删掉，站点就成了没人能管的孤儿。
     */
    deleteAccount: async function (this: NavigationAPI, userId: number): Promise<{ success: boolean; message: string }> {
        const user = await this.getUserById(userId);
        if (!user) return { success: false, message: "账号不存在" };

        if (user.role === "owner") {
            return {
                success: false,
                message: "站点所有者账号不允许注销（普通账号可在「账号与安全 → 注销账号」自助注销）",
            };
        }

        try {
            // 站点有 group_id 外键级联，但显式先删更保险（级联依赖 D1 的 foreign_keys 开关）
            await this.db.batch([
                this.db.prepare("DELETE FROM sites WHERE user_id = ?").bind(userId),
                this.db.prepare("DELETE FROM groups WHERE user_id = ?").bind(userId),
                this.db.prepare("DELETE FROM invites WHERE created_by = ?").bind(userId),
                this.db.prepare("DELETE FROM invites WHERE used_by = ?").bind(userId),
                // 账号自己的配置（WebDAV 网盘地址 / 账号 / 口令）一并清掉，不留残留
                this.db.prepare("DELETE FROM user_configs WHERE user_id = ?").bind(userId),
                this.db.prepare("DELETE FROM users WHERE id = ?").bind(userId),
            ]);
        } catch (error) {
            logger.error("注销账号失败:", { err: error, component: "accounts" })
            return { success: false, message: "注销账号失败，请重试" };
        }

        // 令牌版本 +1：账号都没了，已签发的令牌必须一起失效
        await this.bumpTokenVersion();
        this.invalidateSessionState(userId);
        return { success: true, message: "账号已注销，相关数据已全部删除" };
    },

    /**
     * 修改当前账号的账号名 / 密码。必须校验当前密码 ——
     * 否则拿到会话的人可以顺手改掉密码把主人锁在门外。
     * 没有用户上下文时（旧令牌 / 未升级）退回 configs 的单管理员逻辑。
     */
    updateCurrentCredentials: async function (
        this: NavigationAPI,
        username: string,
        password: string,
        currentPassword: string
    ): Promise<{ success: boolean; message: string }> {
        const uid = this.currentUserId;

        // 与 verifyPasswordOfUser 同一把锁：改密这条链路上「当前密码」那一问是唯一
        // 门槛（拿到会话的人得先过它才能把主人锁在门外），所以必须先过节流。
        // 被顶到锁上时直接退回，连 PBKDF2 都不跑。
        const gate = await enforceCredentialGuard(this, credentialBucket(uid));
        if (gate.limited) {
            return { success: false, message: `操作过于频繁，请 ${gate.retryAfter} 秒后再试` };
        }

        if (uid === null) {
            const current = await this.getAuthCredentials();
            if (!(await verifyPassword(currentPassword, current.password))) {
                return { success: false, message: "当前密码不正确" };
            }
            // 新密码也要过与注册同一份强度校验（顺序上先确认是本人，再挑新密码的毛病）
            if (password) {
                const check = validateNewPassword(password, username || current.username);
                if (!check.ok) return { success: false, message: check.message };
            }
            const ok = await this.updateAuthCredentials(
                username || current.username,
                password || current.password
            );
            return { success: ok, message: ok ? "管理员凭据已更新，请牢记新账号密码" : "保存管理员凭据失败" };
        }

        const user = await this.findUserByIdWithHash(uid);
        if (!user) return { success: false, message: "账号不存在" };
        if (!(await verifyPassword(currentPassword, user.passwordHash))) {
            return { success: false, message: "当前密码不正确" };
        }

        if (username && username !== user.username) {
            if (await this.findUserByUsername(username)) {
                return { success: false, message: "该账号名已被占用" };
            }
            const ok = await this.db
                .prepare("UPDATE users SET username = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
                .bind(username, uid)
                .run();
            if (!ok.success) return { success: false, message: "保存新账号名失败" };
        }
        if (password) {
            // 改密与注册同一份强度校验：以前这里只有 `if (password)`，
            // 1 位密码、与账号名相同的密码都能直接写进去。
            // 改名一起提交时，按**新的**账号名判（新旧两个名字都不能当密码）。
            const check = validateNewPassword(password, username || user.username);
            if (!check.ok) return { success: false, message: check.message };
            await this.setUserPassword(uid, password);
        }

        // 作废 configs 里那份旧凭据：只要它还留着，部署时的种子账号名 + 种子密码
        // 就始终是一条绕过多账号体系、直 admin 的旁路（详见 login 里的回落注释）
        await this.disableLegacyCredentials();
        // 只作废这个账号自己的会话，别把同站点其它账号一起踢下线
        await this.bumpTokenVersion(uid);
        await this.clearMustChangePassword();
        return { success: true, message: "凭据已更新" };
    },
};
