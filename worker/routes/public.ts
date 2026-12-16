// 公开路由：不需要登录就能调的那一批。
//
// 从 worker/index.ts 拆出来。它们必须排在鉴权中间件**之前**（见 index.ts 的分发顺序），
// 理由各不相同，注释都留在原处 —— 图标是浏览器 <img> 带不上 Authorization，
// CSP 上报同理，登录 / 注册 / 恢复则是「还没登录才要用的」。
import { MAINTENANCE_ENABLED_KEY } from "../../shared/maintenance";
import { ApiError, API_ERROR_CODES, errorResponse } from "../lib/apiError";
import { DEFAULT_TOKEN_TTL, REMEMBER_TOKEN_TTL, type LoginRequest } from "../../src/API/http";
import { handleCspReport } from "../csp";
import { allowVersionCheck, fetchUpstreamVersion } from "../upstreamVersion";
import { reportError } from "../errorReport";
import { allowRumReport, recordRum, sanitizeRumSample } from "../rum";
import { proxyIcon, proxyIcons } from "../icon";
import {
    bumpGuard,
    bumpShareGuardFailure,
    clearShareGuard,
    clientBucket,
    LOGIN_GLOBAL_BUCKET,
    computeLockAfterFailure,
    INIT_BASE_LOCK_MS,
    INIT_FREE_ATTEMPTS,
    INIT_GUARD_KEY,
    INIT_MAX_LOCK_MS,
    LOGIN_BASE_LOCK_MS,
    LOGIN_FREE_ATTEMPTS,
    LOGIN_FREE_ATTEMPTS_SHARED,
    LOGIN_GUARD_KEY,
    LOGIN_MAX_LOCK_MS,
    RECOVER_BASE_LOCK_MS,
    RECOVER_FREE_ATTEMPTS,
    RECOVER_GUARD_KEY,
    RECOVER_MAX_LOCK_MS,
    REGISTER_BASE_LOCK_MS,
    REGISTER_FREE_ATTEMPTS,
    REGISTER_GUARD_KEY,
    REGISTER_MAX_LOCK_MS,
    readInitGuard,
    readLoginGuard,
    readRecoverGuard,
    readRegisterGuard,
    shareBucket,
    shareGuardLocked,
    writeLoginGuard,
    writeRecoverGuard,
} from "../loginGuard";
import {readBearerToken, readCookie, sessionCookieHeaders, TOKEN_COOKIE} from "../httpUtils";
import { readAttachmentObject } from "../attachments";
import { issueShareAssetSession, verifyShareAssetSession, shareAssetCookieName,
    shareViewCookieName, utcDayStamp, secondsUntilUtcMidnight } from "../shareAssetSession";

/** 公开取图那几个错误响应的统一头 */
const PUBLIC_ATTACH_HEADERS = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
} as const;
import type { LoginInput, RecoveryInput, RegisterInput } from "../types";
import { validateLogin } from "../validate";
import type { RouteCtx } from "./types";
import { readJsonBody } from "./jsonBody";


/**
 * 从登录 / 注册请求体里取客户端设备 ID（见 src/utils/deviceId.ts）。
 *
 * ⚠️ 只取字符串、截断到 64：这值是客户端随便能伪造的，长度不限的话
 *    有人塞个几 KB 进来就白占一行存储。它的用途只是「别误踢别人的设备」。
 */
function readDeviceId(body: unknown): string | null {
    const raw = (body as { deviceId?: unknown } | null)?.deviceId;
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed.slice(0, 64) : null;
}

export async function handlePublicRoutes(ctx: RouteCtx): Promise<Response | null> {
    const {
        request,
        env,
        path,
        method,
        api,
        ip,
        trustXFF,
        // X-Real-IP 必须独立授权（默认 false）：TRUST_XFF=1 不代表反代写了这条头
        trustXRealIp,
        secureCookie,
        
    } = ctx;

    // ---- 健康检查（Docker HEALTHCHECK / uptime 脚本 / 编排系统的探针）----
    //
    // ⚠️ 必须排在**最前面**，在鉴权中间件与 migrate() 之前（见 worker/index.ts 的分发
    //    顺序：公开路由 → 鉴权 → 维护 → migrate）。探活是每 30 秒一次的常驻请求，
    //    掉进 /api/init 那条分支就变成「每 30 秒跑一遍迁移检查 + 读维护模式配置」——
    //    探活反倒成了这台机器上最稳定的负担，而它本来只想问一句「你还活着吗」。
    //
    // ⚠️ 响应体只有 `ok` 一个键。这两个都是**公开、未鉴权**的端点，带上表名 / 错误信息 /
    //    版本号 / 迁移阶段就等于给任何扫描器免费送指纹。要细节去查日志与审计，不要查这里。
    //    正因为消费者是 Docker / uptime 脚本而不是我们的客户端，这里也**不**走
    //    errorResponse / ApiError：那些出口是按客户端契约设计的，探针只认状态码。
    //
    // ⚠️ 刻意**不加限速**：健康检查每 30 秒一次，套上限速闸门等于让探活把自己锁死，
    //    表现是「容器一直 unhealthy → upgrader 自动回滚一个其实完全正常的镜像」。
    if (path === "healthz" && method === "GET") {
        // liveness：不碰数据库，只回答「进程还在、HTTP 栈通了」
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
    if (path === "readyz" && method === "GET") {
        // readiness：恰好一次 SELECT 1（见 configImpl.pingDb），库不通就是 503 而不是 500 ——
        // 5xx 里的 500 说的是「我写错了」，503 说的才是「依赖没起来」。
        //
        // `.catch(() => false)` 是双保险：pingDb 自己已经整段 try/catch，但探针的语义
        // 必须是「任何异常 = 依赖没起来 = 503」，不能因为将来有人改坏了那个方法，
        // 就让 Docker 收到一个 500 而分不清「服务写错」和「库挂了」。
        const ok = await api.pingDb().catch(() => false);
        return Response.json({ ok }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
    }

    // ⚠️ 取图分支必须排在「取笔记」**前面**：`note-shares/attachments/<id>` 也满足
    // startsWith("note-shares/")，被上面那条抢走就会被当成 token 去查分享。
    if (/^note-shares\/attachments\/[0-9a-z-]+$/.test(path) && method === "GET") {
        const id = path.slice("note-shares/attachments/".length);
        const found = await api.getPublicAttachment(id);
        const shareToken = ctx.url.searchParams.get("share");
        // 分享鉴权的 SQL 收在 NavigationAPI（getActiveNoteSharesForNote），
        // 路由只拿结果做判定 —— 过期 / 归属 / 账号停用三条件不会再和 getPublicNote 漂移。
        const shares =
            found && typeof found.note_id === "number"
                ? await api.getActiveNoteSharesForNote(found.note_id)
                : [];
        let authorized = false;
        for (const share of shares) {
            if (shareToken && share.token !== shareToken) continue;
            if (!share.password) { authorized = true; break; }
            if (shareToken === share.token && await verifyShareAssetSession(
                readCookie(request, shareAssetCookieName(share.token)), share.token, share.password
            )) { authorized = true; break; }
        }
        if (!authorized) return errorResponse(ApiError.notFound("附件不存在"), { headers: PUBLIC_ATTACH_HEADERS });
        // 一律 404（不区分「没有」与「没分享」）：区分了就等于帮人枚举哪些 uuid 存在
        if (!found || !found.object_key) {
            return errorResponse(ApiError.notFound("附件不存在"), { headers: PUBLIC_ATTACH_HEADERS });
        }
        const bytes = await readAttachmentObject(env, found.storage, found.object_key);
        if (!bytes) return errorResponse(ApiError.gone("附件数据已丢失"), { headers: PUBLIC_ATTACH_HEADERS });
        return new Response(bytes.buffer as ArrayBuffer, {
            headers: {
                "Content-Type": found.mime,
                "Content-Length": String(bytes.byteLength),
                "Content-Disposition": "inline",
                // 能被公开链接访问到，但别让中间缓存把它留下来
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "X-Robots-Tag": "noindex, nofollow",
            },
        });
    }

    // 公开分组分享（2026-10-11 阶段④）：group-shares/<token>，GET 直读 /
    // POST 带口令（受口令的回 need-password 让公开页弹框）。同一套公开页交互。
    if (path.startsWith("group-shares/") && (method === "GET" || method === "POST")) {
        const token = path.slice("group-shares/".length);
        // 分享口令是全站唯一还能被反复试的密码入口（登录/注册/找回都有限速），
        // 且校验是 PBKDF2（Workers 侧 10 万次迭代）—— 不限速就是一条免费的
        // CPU 放大器。分桶按「IP + token」，锁定期内连哈希都不跑。
        const sBucket = shareBucket(request, token, trustXFF, trustXRealIp);
        const locked = await shareGuardLocked(api, sBucket);
        if (locked) return locked;

        let password: string | null = null;
        if (method === "POST") {
            const body = (await readJsonBody(request)) as { password?: unknown };
            password = typeof body.password === "string" ? body.password : null;
        }
        // 防刷去重：cookie 里当天戳还在（同一浏览器今天已计过）就跳过 views+1。
        const viewedToday = readCookie(request, shareViewCookieName("group", token)) === utcDayStamp();
        const result = await api.getPublicGroupShare(token, password, !viewedToday);
        const headers = new Headers({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
        // 口令错：只有「**带了**口令却不对」才算一次猜测失败。
        // 公开页第一次渲染是 GET（压根没带口令），不该把访客当攻击者计数。
        //
        // ⚠️ 返回形状**不能动**：分组分享这一路一直是 200 + `{status:"need-password"}`，
        // 前端 PublicGroupPage 按 `status` 字段分支；改成 401 errorResponse 会让
        // 公开分组页直接显示「加载失败」。所以这里只加计数，不改响应。
        if (result.status === "need-password" && password) {
            const tooMany = await bumpShareGuardFailure(api, sBucket);
            if (tooMany) return tooMany;
        }
        if (result.status === "ok" && password) {
            // 口令对了就清零，别让之前的手滑一直累积
            await clearShareGuard(api, sBucket);
        }
        if (result.status === "ok" && !viewedToday) {
            // 当日戳活到 UTC 换天，过期自然重新计一次
            headers.append("Set-Cookie", `${shareViewCookieName("group", token)}=${utcDayStamp()}; HttpOnly; SameSite=Strict; Path=/api/; Max-Age=${secondsUntilUtcMidnight()}${secureCookie ? "; Secure" : ""}`);
        }
        return Response.json(result, { headers });
    }

    if (path.startsWith("note-shares/") && (method === "GET" || method === "POST")) {
        const token = path.slice("note-shares/".length);
        // 与分组分享同一套口令限速（见上面 group-shares 分支的说明）。
        const sBucket = shareBucket(request, token, trustXFF, trustXRealIp);
        const locked = await shareGuardLocked(api, sBucket);
        if (locked) return locked;

        // POST 带访问口令（受口令保护的分享）；GET 不带（无口令分享直接返回，
        // 受口令的返回 need-password 让公开页弹出口令框）。两种都走 getPublicNote，
        // 它在口令不匹配时统一回 need-password。
        let password: string | null = null;
        if (method === "POST") {
            const body = (await readJsonBody(request)) as { password?: unknown };
            password = typeof body.password === "string" ? body.password : null;
        }
        // 防刷去重：cookie 当日戳还在就跳过计数（见 getPublicNote 的 countView 参数）。
        const viewedToday = readCookie(request, shareViewCookieName("note", token)) === utcDayStamp();
        // 口令哈希也走 NavigationAPI：与 getPublicNote 共用同一套过期 / 归属 / 账号存活条件。
        // null = 无分享 / 无口令；非空 = 这条分享确实受口令保护。
        const verifiedPassword = password ? await api.getNoteSharePassword(token) : null;
        const result = await api.getPublicNote(token, password, !viewedToday);
        if (result.status === "not-found") {
            return errorResponse(ApiError.notFound("分享不存在、已过期或已撤销"), {
                headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" },
            });
        }
        if (result.status === "need-password") {
            // 口令猜错计数：只有「带了口令却不对」才算一次猜测，
            // 公开页第一次 GET（没带口令）不该把访客当攻击者。
            // 触发锁定时这里的 429 会盖过下面的 401 —— 公开页拿到 429
            // 会显示「口令尝试次数过多…」，这是对的语义。
            if (password) {
                const tooMany = await bumpShareGuardFailure(api, sBucket);
                if (tooMany) return tooMany;
            }
            // ⚠️ needPassword 留在**顶层**：公开笔记页（PublicNotePage）就是按
            // `data.error` 是不是字符串来取提示语的，迁移后它读的是新形状，
            // 所以那个页面也一并改了（同时认新旧两种形状，老服务端不受影响）。
            return errorResponse(
                new ApiError(401, API_ERROR_CODES.unauthenticated, "需要访问口令"),
                {
                    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" },
                    extra: { needPassword: true },
                }
            );
        }
        if (password) {
            // 口令对了：清零，别让之前的手滑一直累积
            await clearShareGuard(api, sBucket);
        }
        const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" });
        if (!viewedToday) {
            // 防刷当日戳：活到 UTC 换天；Path=/api/ 覆盖取笔记与取附件两类请求
            headers.append("Set-Cookie", `${shareViewCookieName("note", token)}=${utcDayStamp()}; HttpOnly; SameSite=Strict; Path=/api/; Max-Age=${secondsUntilUtcMidnight()}${secureCookie ? "; Secure" : ""}`);
        }
        if (password && verifiedPassword) {
            // 口令已在上面的 getPublicNote 里校验通过；这里用同一份哈希签附件会话。
            const session = await issueShareAssetSession(token, verifiedPassword);
            // ⚠️ append 不是 set：上面可能已经签了防刷当日戳，set 会把它冲掉
            headers.append("Set-Cookie", `${shareAssetCookieName(token)}=${session}; HttpOnly; SameSite=Strict; Path=/api/note-shares/; Max-Age=1800${secureCookie ? "; Secure" : ""}`);
        }
        return Response.json(result.note, { status: 200, headers });
    }

    // 图标代理 - 公开路由，必须放在鉴权之前：
    // 浏览器用 <img src> 拉图标带不上 Authorization，被拦就是一片空白。
    // 作用是把第三方图标变成同源响应：跨域图片的 opaque response 读不出内容，
    // 前端的 IndexedDB blob 缓存用不上；走代理之后第一次抓完就存本地，
    // 二次打开图标零网络请求。
    if (path === "icon" && method === "GET") {
        return await proxyIcon(request);
    }

    // 批量取图标：把首屏十几个 <img> 各发一次请求塌缩成一次
    // （这条链路上每个请求要付 1~3 秒固定往返）。同样是公开路由，理由同上。
    if (path === "icons" && method === "GET") {
        return await proxyIcons(request);
    }

    // 最新版本探测（2026-12-13）：浏览器 CSP 的 connect-src 只放行 'self'，
    // 前端不能再直连 raw.githubusercontent.com（表现为「检查失败：Failed to fetch」）。
    // 这里走同源代理：URL 是编译期常量、不接受用户入参，出网统一 safeFetch
    // （SSRF 黑名单 + 重定向每跳重验 + 超时），按 IP 限流、5 分钟缓存。
    if (path === "system/latest-version" && method === "GET") {
        const bucket = `version:${clientBucket(request, trustXFF, trustXRealIp)}`;
        if (!allowVersionCheck(bucket)) {
            return Response.json(
                { ok: false, error: "检查过于频繁，请稍后再试" },
                { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } }
            );
        }
        const result = await fetchUpstreamVersion();
        if (!result.ok) {
            return Response.json(
                { ok: false, error: result.message },
                { status: result.status, headers: { "Cache-Control": "no-store" } }
            );
        }
        return Response.json(
            { ok: true, version: result.version },
            { headers: { "Cache-Control": "public, max-age=300" } }
        );
    }

    // CSP 违规上报 —— 浏览器发报告不带 Authorization，必须是公开路由。
    // 只记录不存储：违规详情进 Workers 日志（observability 已开启）。
    if (path === "csp-report" && method === "POST") {
        return await handleCspReport(request);
    }

    // 客户端错误上报（不鉴权：崩在登录态外的崩溃更不该被挡）
    if (path === "report-error" && method === "POST") {
        return await reportError(request, env);
    }

    // RUM（真实用户性能）上报：公开、永不失败。
    // 分享页与未登录用户也要能报；写库失败、body 非法都静默 204 ——
    // 性能采集不能反过来给用户制造错误。
    if (path === "rum" && method === "POST") {
        // 2026-12-16 P1：超限静默 204（与 csp-report 同策略），不给刷子任何反馈
        if (!allowRumReport(request)) return new Response(null, { status: 204 });
        try {
            const body = await readJsonBody<Record<string, unknown>>(request);
            const sample = sanitizeRumSample(body);
            if (sample) await recordRum(env.DB, sample);
        } catch {
            /* 静默：采集失败不影响页面 */
        }
        return new Response(null, { status: 204 });
    }

    // 登录路由 - 不需要验证
    if (path === "login" && method === "POST") {
        // 请求体可能是 `null`（合法 JSON 但不是对象）：validateLogin 会去读 .username，
        // 直接抛 TypeError → 500。走统一入口，早在入口就回 400。
        const loginData = await readJsonBody<LoginInput>(request);

        // 验证登录数据
        const validation = validateLogin(loginData);
        if (!validation.valid) {
            return errorResponse(ApiError.badRequest(`验证失败: ${validation.errors?.join(", ")}`));
        }

        // 还在锁定期就直接回绝，并告诉还要等多久。
        // 锁是按来源 IP 分的桶：陌生人乱猜不该把站点主人自己也挡在门外。
        //
        // ⚠️ P1-2 共享桶（login:global）：自托管同机反代且没开 TRUST_XFF 时所有用户
        // 共用一个桶 —— 硬锁等于任何一个人都能把全站登录挡门外 30 分钟。改用：
        //   ① 宽限次数提到 20（提高爆破成本，同时不误伤正常用户）；
        //   ② 锁定期不硬拒，改成每次响应前软节流（见下面的失败分支）——
        //      知道密码的人照样登得进来，爆破者每次被拖最多 10 秒。
        const bucket = clientBucket(request, trustXFF, trustXRealIp);
        const sharedBucket = bucket === LOGIN_GLOBAL_BUCKET;
        const freeAttempts = sharedBucket ? LOGIN_FREE_ATTEMPTS_SHARED : LOGIN_FREE_ATTEMPTS;
        const guard = await readLoginGuard(api, bucket);
        const now = Date.now();
        if (!sharedBucket && guard.until > now) {
            const waitSec = Math.ceil((guard.until - now) / 1000);
            return errorResponse(ApiError.rateLimited(`登录尝试过于频繁，请 ${waitSec} 秒后再试`), { headers: { "Retry-After": String(waitSec) } });
        }

        const result = await api.login(loginData as LoginRequest);
        if (result.success) {
            // 登录成功就清零，别让之前的手滑一直累积
            if (guard.count > 0)
                await writeLoginGuard(api, { count: 0, until: 0 }, bucket);
            await api.writeAudit("login.success", loginData.username || "", ip);

            // 登记这台设备：之后才好在「账号管理 → 登录设备」里把它单独踢下线。
            // 失败不影响登录（recordSession 内部吞异常）—— 记不上只是列表里少一行。
            if (result.token) {
                // deviceId：客户端持久设备 ID。判「是不是同一台设备」只认它 ——
                // 只用归一化 UA 会把另一台 Windows+Chrome 误判成同一台，互踢下线。
                await api.recordSession(
                    result.token,
                    request.headers.get("User-Agent") || "",
                    ip,
                    readDeviceId(loginData)
                );
            }

            // 令牌只放进 httpOnly cookie，不再回传给 JS（响应体里也不带 token）
            const ttl = loginData.remember ? REMEMBER_TOKEN_TTL : DEFAULT_TOKEN_TTL;
            const headers = new Headers({ "Cache-Control": "no-store" });
            const secure = secureCookie;
            if (result.token) {
                for (const cookie of sessionCookieHeaders(result.token, ttl, secure)) {
                    headers.append("Set-Cookie", cookie);
                }
            }
            return Response.json(
                {
                    success: true,
                    message: result.message,
                    // 首次部署强制改密只约束种子管理员本人；
                    // 之后注册的账号是自己设的密码，不该跟着一起被提示（见 http.ts 的说明）
                    mustChangePassword: await api.mustChangePassword(result.role),
                    // 多账号：把账号身份带回去，前端不用再单独问一次
                    username: result.username,
                    role: result.role,
                },
                { headers }
            );
        }

        await api.writeAudit("login.failed", loginData.username || "", ip);

        // 计数在 CAS 循环里算（bumpGuard）：外面算好再传进去，并发时后写的那份
        // 会把前一个请求的增量盖掉，爆破就能一直续杯。返回值才是真正写进去的次数。
        const bumped = await bumpGuard(
            api,
            LOGIN_GUARD_KEY,
            bucket,
            prev => {
                const count = prev.count + 1;
                const lockMs = computeLockAfterFailure(
                    count,
                    freeAttempts,
                    LOGIN_BASE_LOCK_MS,
                    LOGIN_MAX_LOCK_MS
                );
                return { count, until: lockMs > 0 ? Date.now() + lockMs : 0 };
            }
        );
        // 记不上计数也要给出正确文案：按「这次算第几次失败」兜一个
        const count = bumped ? bumped.count : guard.count + 1;
        const until = bumped ? bumped.until : 0;

        // 三种状态文案要分清楚：还能试几次 / 这是最后一次 / 已经锁了。
        // （之前按「剩余次数」判断，第 5 次还没真锁上却说「已暂时锁定」）
        // 共享桶的软节流：锁定期不拒绝请求，但让每次响应最多多等 10 秒 ——
        // 爆破被拖慢到 6 次/分钟以内，正确密码的登录在 api.login 里就已成功返回、
        // 清零计数，不受这个延迟影响（它只在失败分支跑）。
        // 封顶 10s：until 可能长达 30 分钟，真等满等于把 DoS 从「锁登录」变成「占连接」。
        if (sharedBucket && until > now) {
            const waitMs = Math.min(until - now, 10_000);
            if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
        }

        const left = freeAttempts - count;
        let message: string;
        let status = 401;
        if (!sharedBucket && until > 0) {
            const waitSec = Math.ceil((until - now) / 1000);
            message = `${result.message}，尝试次数过多，请 ${waitSec} 秒后再试`;
            status = 429;
        } else if (sharedBucket && count > freeAttempts) {
            message = `${result.message}（失败次数过多，响应已变慢；站点未启用来源识别时所有用户共享额度）`;
        } else if (left > 0) {
            message = `${result.message}（还可尝试 ${left} 次）`;
        } else {
            message = `${result.message}，已达尝试上限，再失败一次将被临时锁定`;
        }

        return Response.json(
            { ...result, message },
            {
                status,
                headers:
                    status === 429
                        ? { "Retry-After": String(Math.ceil((until - now) / 1000)) }
                        : undefined,
            }
        );
    }

    // 注册：公开路由，唯一的准入门槛是邀请码。
    // 放在鉴权之前（还没登录才要注册），但必须在邀请码校验上把好关。
    if (path === "auth/register" && method === "POST") {
        const data = (await readJsonBody(request)) as RegisterInput;
        const username = typeof data.username === "string" ? data.username.trim() : "";
        const password = typeof data.password === "string" ? data.password : "";
        const inviteCode =
            typeof data.inviteCode === "string" ? data.inviteCode.trim() : "";

        // 未启用鉴权的部署不开放注册：整站本来就是公开的，没有「账号」可言
        if (!api.isAuthEnabled()) {
            return errorResponse(ApiError.badRequest("当前站点未启用登录，无需注册"));
        }

        // 注册是唯一「不用任何凭据就能写库」的入口，必须限频：
        // 失败要写审计日志，成功要跑一次十万次 PBKDF2，两头都是资源。
        // 按来源 IP 分桶，跟登录那把锁互不影响。
        const rBucket = clientBucket(request, trustXFF, trustXRealIp);
        const regGuard = await readRegisterGuard(api, rBucket);
        const regNow = Date.now();
        if (regGuard.until > regNow) {
            const waitSec = Math.ceil((regGuard.until - regNow) / 1000);
            return errorResponse(ApiError.rateLimited(`注册尝试过于频繁，请 ${waitSec} 秒后再试`), { headers: { "Retry-After": String(waitSec) } });
        }

        const result = await api.registerUser(username, password, inviteCode);

        // 成功也计数：注册成功的代价（哈希 + 落库）不比失败小，
        // 一清零就变成「注册 → 计数归零 → 继续注册」的无限循环。
        // 同样走 bumpGuard：并发注册各算各的，不会互相把计数冲掉。
        await bumpGuard(api, REGISTER_GUARD_KEY, rBucket, prev => {
            const count = prev.count + 1;
            const lockMs = computeLockAfterFailure(
                count,
                REGISTER_FREE_ATTEMPTS,
                REGISTER_BASE_LOCK_MS,
                REGISTER_MAX_LOCK_MS
            );
            return { count, until: lockMs > 0 ? Date.now() + lockMs : 0 };
        });

        if (!result.success) {
            await api.writeAudit("auth.register.failed", username, ip, result.message);
            return Response.json(result, { status: 400 });
        }

        // 注册成功直接签一张令牌：让用户当场就能用，不用再回登录页输一遍
        const uid = result.user?.id ?? 0;
        const ttl = data.remember ? REMEMBER_TOKEN_TTL : DEFAULT_TOKEN_TTL;
        const token = await api.issueTokenForUser(uid, result.user?.username ?? username, ttl);
        const headers = new Headers({ "Cache-Control": "no-store" });
        const secure = secureCookie;
        for (const cookie of sessionCookieHeaders(token, ttl, secure)) {
            headers.append("Set-Cookie", cookie);
        }
        await api.recordSession(
            token,
            request.headers.get("User-Agent") || "",
            ip,
            readDeviceId(data)
        );
        await api.writeAudit("auth.register", username, ip, "注册成功");
        return Response.json(
            {
                success: true,
                message: "注册成功",
                user: result.user,
            },
            { headers }
        );
    }

    // 密钥恢复：用私钥签名的 JWS 令牌重置管理员密码（无需登录即可调用）
    // 服务器只持公钥、验签，没有私钥造不出合法 token，故公网入口安全。
    // 私钥一旦泄露仍可能被高频重试，所以按来源 IP 加一道短时熔断（见 loginGuard）。
    if (path === "auth/recover" && method === "POST") {
        const data = (await readJsonBody(request)) as RecoveryInput;
        const token = typeof data.token === "string" ? data.token.trim() : "";
        if (!token) {
            return errorResponse(ApiError.badRequest("请提供恢复令牌"));
        }
        const rBucket = clientBucket(request, trustXFF, trustXRealIp);
        const rGuard = await readRecoverGuard(api, rBucket);
        const rNow = Date.now();
        if (rGuard.until > rNow) {
            const waitSec = Math.ceil((rGuard.until - rNow) / 1000);
            return errorResponse(ApiError.rateLimited(`恢复请求过于频繁，请 ${waitSec} 秒后再试`), { headers: { "Retry-After": String(waitSec) } });
        }
        const clientKey =
            request.headers.get("CF-Connecting-IP") ||
            (trustXFF ? (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim() : "") ||
            "unknown";
        const result = await api.redeemRecoveryToken(token, clientKey);
        await api.writeAudit(
            result.success ? "auth.recover" : "auth.recover.failed",
            "",
            clientKey,
            result.message
        );
        if (result.success) {
            // 成功就清零失败计数
            if (rGuard.count > 0) await writeRecoverGuard(api, { count: 0, until: 0 }, rBucket);
        } else {
            // 失败累加，超阈值后按指数退避短暂锁定该来源
            await bumpGuard(api, RECOVER_GUARD_KEY, rBucket, prev => {
                const count = prev.count + 1;
                const lockMs = computeLockAfterFailure(
                    count,
                    RECOVER_FREE_ATTEMPTS,
                    RECOVER_BASE_LOCK_MS,
                    RECOVER_MAX_LOCK_MS
                );
                return { count, until: lockMs > 0 ? Date.now() + lockMs : 0 };
            });
        }
        return Response.json(result, { status: result.success ? 200 : 400 });
    }

    // 是否已配置恢复公钥（仅返回布尔，不下发公钥本身）
    if (path === "auth/recovery-status" && method === "GET") {
        // 带令牌时按「当前账号」回答：公钥是每个账号自己的，
        // 不认身份就只能回答「这个站点有没有人配过」——那会让新注册的账号
        // 也显示成「恢复密钥（已配置）」，可它手里根本没有对应的私钥。
        if (api.isAuthEnabled()) {
            const rawToken =
                readCookie(request, TOKEN_COOKIE) ?? readBearerToken(request);
            if (rawToken) {
                const verified = await api.verifyToken(rawToken);
                const uid = verified.valid ? verified.payload?.uid : undefined;
                api.setCurrentUser(typeof uid === "number" ? uid : null);
            }
        }
        return Response.json({ configured: await api.hasRecoveryKey() });
    }

    // 初始化数据库接口 - 不需要验证
    if (path === "init" && method === "GET") {
        // 未鉴权接口，先过一道限速：挡掉反复打接口探测的扫描。
        // 已初始化的请求（正常回源探测）不计次，避免锁正常用户。
        const initGuard = await readInitGuard(api, clientBucket(request, trustXFF, trustXRealIp));
        const initNow = Date.now();
        if (initGuard.until > initNow) {
            const waitSec = Math.ceil((initGuard.until - initNow) / 1000);
            return new Response("初始化请求过于频繁，请稍后再试", {
                status: 429,
                headers: { "Retry-After": String(waitSec) },
            });
        }

        const initResult = await api.initDB();

        // 不论是否已初始化都返回 200 + 同样字段 —— 让扫描器无法区分「未初始化部署」
        // 与「已初始化部署」，枚举失败。限速仍然生效（首次计次仍要走完整分支）
        if (!initResult.alreadyInitialized) {
            // 仅「首次真正初始化」才计次（已初始化分支不计次，避免误锁正常用户）
            await bumpGuard(api, INIT_GUARD_KEY, clientBucket(request, trustXFF, trustXRealIp), prev => {
                const count = prev.count + 1;
                const lockMs = computeLockAfterFailure(
                    count,
                    INIT_FREE_ATTEMPTS,
                    INIT_BASE_LOCK_MS,
                    INIT_MAX_LOCK_MS
                );
                return { count, until: lockMs > 0 ? Date.now() + lockMs : 0 };
            });
        }

        // 统一响应：调用方拿不到「这台是否已初始化」的信号
        //
        // maintenance 字段：维护模式开着的时候，前端要靠它挂一条常驻横幅
        // （写操作此时会被 503 拦下，用户需要知道是「维护中」而不是「站坏了」）。
        // 读这个键是纯读，维护模式下也走得通 —— 否则维护中连「为什么不能写」都看不到。
        const maintaining = (await api.getConfig(MAINTENANCE_ENABLED_KEY)) === "1";
        return Response.json(
            { ok: true, initialized: true, maintenance: maintaining },
            {
                headers: { "Cache-Control": "no-store" },
            }
        );
    }

    return null;
}
