// worker/safeFetch.ts
//
// 所有「Worker 代发请求」的入口（meta.ts 抓页面元信息、icon.ts 代理图标、webdav.ts 备份）
// 都通过本文件走。SSRF / DNS rebinding 防护都集中在这里：
//
//   - scheme 只放行 http/https
//   - 端口只放行 80/443
//   - hostname 每一跳都重新过 isBlockedHost（RFC1918、loopback、link-local、IPv6 ULA、
//     IPv4-mapped IPv6、组播/保留段等——见 util.ts 的注释）
//   - 手动跟随重定向（redirect:"manual"），每跳重验：redirect:"follow" 不会重验目标，
//     攻击者可借 302 把 Worker 引到 169.254.169.254 / 内网（SSRF）。上限 4 跳防无限循环
//   - 跨源重定向会剥掉凭据头（Authorization / Cookie / 各类 API key），
//     并且 301/302/303 跨源时把方法降级成 GET、丢掉 body ——
//     否则「A 站点的 302 → B 站点」会把给 A 的凭据原样交给 B
//   - 超时有两层：单跳 timeoutMs（默认 8s）+ 整段 totalTimeoutMs（默认 15s）。
//     只有单跳上限时，一串 302 可以把总耗时拖到 8s × 跳数
//   - Cloudflare Workers 的 egress 默认就会拦截已知内网段（RFC1918、loopback、link-local），
//     即使 hostname 通过 DNS rebinding 解析回内网 IP，底层也会被 Cloudflare 拦下；
//     上面的 hostname 黑名单是「纵深防御」层。两道加起来是「明文 hostname 不信 + 真实
//     出口 IP 不信」的双保险
//
// 调用方不要自己写 fetch + redirect loop —— 集中到这里是为了让所有出站请求共用同一套
// 安全策略，避免某条新路由忘了加校验。
//
// 出站 fetch 实现是可注入的（setFetchImpl）：自托管的 server/entry.ts 会在启动时
// 换成「undici Agent + 校验过的 IP 直连」的那个实现，把「校验用的解析」与
// 「连接用的解析」合并成一次（DNS rebinding 根治，见 server/egressDispatch.ts）。
// 不注入时（Cloudflare 侧、单测）就是全局 fetch，行为与以前完全一样。
//
// ⚠️ 注入只作用于本文件的 safeFetch。**故意不装全局 dispatcher**：WebDAV 的 davFetch
// 要支持用户 opt-in 的内网 NAS（webdav.allowPrivateNetwork），把它也钉到「禁止内网 IP」
// 的 lookup 上会直接废掉那个功能。那条例外的边界写在 SECURITY.md。

import { isBlockedHost } from "./util";

/** 最大重定向跳数（防无限循环 / 跳板探测） */
const DEFAULT_MAX_REDIRECTS = 4;
/** 默认单跳超时 */
const DEFAULT_TIMEOUT_MS = 8_000;
/**
 * 默认整段总超时（含所有重定向跳）；0 表示不限。
 *
 * 取 max(单跳, 15000) 而不是写死 15000，是为了不把调用方放大的单跳砍短 ——
 * AI 补全的单跳就是 25s（模型慢），写死 15s 会把它从「慢但能成」变成「必超时」。
 * 它挡的是另一种情况：4 跳 × 8s = 32s 这种被重定向串起来的长尾。
 */
const DEFAULT_TOTAL_TIMEOUT_MS = 15_000;

/**
 * 跨源重定向时必须剥掉的请求头：这些是「给上一个主机的凭据」，
 * 不该因为一次 302 就转手交给下一个主机。
 */
const CREDENTIAL_HEADERS = [
    "authorization",
    "proxy-authorization",
    "cookie",
    "cookie2",
    "x-api-key",
    "api-key",
    "x-auth-token",
    "x-csrf-token",
];

/** 剥掉凭据头；头名大小写不敏感，返回一份新对象（不改动调用方传入的 headers） */
function stripCredentials(
    headers?: Record<string, string>
): Record<string, string> | undefined {
    if (!headers) return undefined;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
        if (CREDENTIAL_HEADERS.includes(key.toLowerCase())) continue;
        out[key] = value;
    }
    return out;
}

/**
 * 出站前的「解析 IP 复核」钩子（2026-10-24 全站复查行动项，自托管 SSRF 闭环）。
 *
 * 背景：isBlockedHost 判的是 **hostname**，挡不住「首次解析是公网、实际连接时被
 * DNS rebinding 换回内网 IP」。Cloudflare Workers 有平台层 egress 拦截兜底，
 * 自托管 Node 没有 —— 那一层只剩 hostname 黑名单。
 *
 * 为什么是注入而不是 safeFetch 自己 import node:dns：
 *   - worker 构建/运行时没有 node:dns，动态 import 在 workerd 下会 reject；
 *   - 单测跑在 Node 下，内置解析会让测试真去查 DNS、变慢还依赖网络。
 * 由 server/entry.ts 启动时注册 Node 版实现（dns.lookup + 黑名单复核 + 60s 缓存），
 * Cloudflare 侧与测试环境不注册，行为零变化。
 *
 * ⚠️ 这道复核本身是缓解不是根治：lookup 与 fetch 内部再次解析之间仍有窗口。
 *   根治做法是让连接也用这份解析结果 —— 自托管侧由 server/egressDispatch.ts 通过
 *   setFetchImpl 注入「undici Agent + 校验过的 IP」，两道合起来才闭环；
 *   Cloudflare 侧本来就是平台层 egress 拦截兜底，不需要这段。
 * 语义：返回 false = 拒绝这次出站（blocked）。
 */
export type EgressResolver = (hostname: string) => Promise<boolean>;

let egressResolver: EgressResolver | null = null;

/** 注册 / 注销出站解析复核（传 null 注销）。只有自托管 server 会注册。 */
export function setEgressResolver(fn: EgressResolver | null): void {
    egressResolver = fn;
}

/**
 * 出站 fetch 的形状：只收 href 字符串 + 标准 RequestInit，返回标准 Response。
 *
 * 用窄接口而不是 `typeof fetch`：注入方（server/egressDispatch.ts）拿到的是
 * undici 自己的 fetch，入参还多一个 dispatcher；把它收成调用方够用的最小面，
 * 两边的类型才对得上，也不会把 undici 的类型拖进 worker 侧编译。
 */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * 当前生效的出站 fetch 实现。null = 用运行时的全局 fetch（Cloudflare / 单测 / 默认）。
 * ⚠️ 只在**进程内**有意义：它是模块级变量，Workers 里每个 isolate 各自一份，
 * 而那侧本来就没人调用 setFetchImpl（零成本、行为不变）。
 */
let fetchImpl: FetchLike | null = null;

/**
 * 注册 / 注销出站 fetch 实现（传 null 恢复全局 fetch）。
 *
 * 只有自托管 server 会注册（server/entry.ts 启动时装上 undici dispatcher 版本，
 * 理由见 server/egressDispatch.ts 的文件头）。不注册 = 走全局 fetch，
 * 和这个函数存在之前完全一致。
 */
export function setFetchImpl(fn: FetchLike | null): void {
    fetchImpl = fn;
}

/**
 * 出站闭环没装成时的**fail-closed 闸门**（2026-12-19）。
 *
 * 背景：自托管的 DNS rebinding 根治依赖 undici 的 connect.lookup。以前 undici 缺失
 * 时只是 warn 一句，然后继续用全局 fetch —— 主机名黑名单还在，但「校验 IP」与
 * 「连接 IP」之间重新出现窗口，等于在最需要防护的时候悄悄降级成缓解模式。
 * 现在由 server/entry.ts 在装不上 dispatcher 时写入原因：safeFetch 直接拒绝所有
 * 出站请求，不再退回全局 fetch。WebDAV 的 davFetch 走 isEgressAllowed，不受这道闸门影响。
 */
let egressBlockedReason: string | null = null;

/** 设置 / 解除出站闸门（传 null 恢复）。生产只在 dispatcher 安装失败时调用。 */
export function setEgressBlocked(reason: string | null): void {
    egressBlockedReason = reason;
}

/** 发一跳请求：注入了就用注入实现，否则用全局 fetch。 */
function doFetch(input: string, init: RequestInit): Promise<Response> {
    if (fetchImpl) return fetchImpl(input, init);
    return fetch(input, init);
}

/**
 * 供 safeFetch **之外**的出站路径（目前是 WebDAV 的 davFetch）复用同一份复核。
 *
 * 为什么需要这个导出：davFetch 因为要支持非标准端口、内嵌凭据与 WebDAV 方法语义，
 * 没有走 safeFetch，但它同样面临「hostname 挡得住、解析结果挡不住」的问题。
 * 以前这条路径完全不复核，等于自托管注册的那道 DNS 校验只覆盖了图标与 AI。
 * 没注册 resolver 时（Cloudflare / 测试）返回 true —— 行为零变化。
 */
export async function isEgressAllowed(hostname: string): Promise<boolean> {
    if (!egressResolver) return true;
    return await egressResolver(hostname);
}

export interface SafeFetchOptions {
    /** 自定义最大跳数（默认 4） */
    maxRedirects?: number;
    /** 自定义单次 fetch 超时（默认 8000ms）。设为 0 表示不限 */
    timeoutMs?: number;
    /**
     * 整段请求的总超时（默认 15000ms），从第一次发请求起算，覆盖所有重定向跳。
     * 设为 0 表示不限总时长。单跳 timeoutMs 与剩余预算取小的那个生效。
     */
    totalTimeoutMs?: number;
    /** 透传给 fetch 的 header（UA、Accept、Cookie 等） */
    headers?: Record<string, string>;
    /** fetch 选项透传（如 body、method）；默认 GET */
    fetchInit?: Omit<RequestInit, "redirect" | "headers" | "signal">;
}

/**
 * safeFetch 的返回。让调用方处理错误而不是抛异常 —— 出站请求里「目标不可达」是常态，
 * 抛出去会让 caller 写 try/catch 包裹，handler 末端还要 catch-all，这里把错误归一化。
 */
export type SafeFetchResult =
    | { ok: true; response: Response }
    | {
          ok: false;
          /** blocked: hostname 被黑名单拦下 / 端口非 80-443 / scheme 非 http(s) */
          kind: "blocked";
          status: 400;
          message: string;
      }
    | {
          ok: false;
          /** redirect: 跳数耗尽 / Location 缺失 / Location 不是合法 URL */
          kind: "redirect";
          status: 502;
          message: string;
      }
    | {
          ok: false;
          /** invalid: 起始 URL 不合法 */
          kind: "invalid";
          status: 400;
          message: string;
      }
    | {
          ok: false;
          /** timeout: fetch 超时 / 网络错 */
          kind: "timeout";
          status: 502;
          message: string;
      }
    | {
          ok: false;
          /** http: 拿到响应但 status 非 2xx */
          kind: "http";
          status: 502;
          message: string;
          upstreamStatus: number;
      };

/**
 * 给目标 URL 做一次「过黑名单 + 手动 redirect + 超时」的 fetch。
 *
 * 返回 ok=true 时 response.body 仍然可读（不会被消费）；调用方负责处理大小限制、
 * 编码解析等。
 */
export async function safeFetch(
    target: URL,
    options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
    // fail-closed：出站闭环没装成就一律不出去，别让降级模式成为 SSRF 的入口
    if (egressBlockedReason) {
        return {
            ok: false,
            kind: "blocked",
            status: 400,
            message: `出站防护未就绪：${egressBlockedReason}`,
        };
    }

    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const totalTimeoutMs =
        options.totalTimeoutMs ??
        // 单跳不限（timeoutMs=0，icon 代理大文件）时总时长也不限，
        // 否则沿用调用方的意图，只是不让多跳把它叠加放大
        (timeoutMs > 0 ? Math.max(timeoutMs, DEFAULT_TOTAL_TIMEOUT_MS) : 0);

    // 初始 URL 已经做过 new URL，传进来肯定是合法的，这里只判 scheme / port / host
    let current = target;
    let upstream: Response | null = null;
    // 跨源跳转后要剥掉凭据、必要时降级方法，所以这两样是可变的
    let headers = options.headers;
    let method = options.fetchInit?.method ?? "GET";
    let body = options.fetchInit?.body;
    const startedAt = Date.now();

    for (let hop = 0; hop <= maxRedirects; hop++) {
        // 每跳都重新校验（hostname 才是关键，不要相信 Location 头里的 scheme/port）
        if (current.protocol !== "http:" && current.protocol !== "https:") {
            return {
                ok: false,
                kind: "blocked",
                status: 400,
                message: "只支持 http/https",
            };
        }
        if (current.port && !["80", "443"].includes(current.port)) {
            return {
                ok: false,
                kind: "blocked",
                status: 400,
                message: "不支持的端口",
            };
        }
        if (isBlockedHost(current.hostname)) {
            return {
                ok: false,
                kind: "blocked",
                status: 400,
                message: "不允许访问内网地址",
            };
        }
        // 自托管专属的第二道：把 hostname 解析出来逐 IP 复核（见 setEgressResolver 注释）。
        // Cloudflare 侧平台层已拦，不注册就是零成本。
        if (egressResolver && !(await egressResolver(current.hostname))) {
            return {
                ok: false,
                kind: "blocked",
                status: 400,
                message: "不允许访问内网地址",
            };
        }

        // 整段预算：先扣掉已经花掉的时间，剩下的才是这一跳能用的。
        // 只有单跳上限时，一串 302 可以把总耗时拖到 timeoutMs × 跳数。
        let perHopTimeout = timeoutMs;
        if (totalTimeoutMs > 0) {
            const remaining = totalTimeoutMs - (Date.now() - startedAt);
            if (remaining <= 0) {
                return {
                    ok: false,
                    kind: "timeout",
                    status: 502,
                    message: "整段请求超时",
                };
            }
            perHopTimeout = timeoutMs > 0 ? Math.min(timeoutMs, remaining) : remaining;
        }

        // 组装 fetch 选项。timeoutMs=0 且 totalTimeoutMs=0 表示不限超时（icon 代理偶尔大文件需要）
        const init: RequestInit = {
            redirect: "manual",
            ...(options.fetchInit ?? {}),
            headers,
            method,
            body,
        };
        if (perHopTimeout > 0) {
            init.signal = AbortSignal.timeout(perHopTimeout);
        }

        let res: Response;
        try {
            // ⚠️ 走 doFetch 而不是裸 fetch：自托管侧注入了「连接用校验过的 IP」的实现，
            // 这一层就是 DNS rebinding 的闭环（见文件头与本文件的 setFetchImpl）。
            res = await doFetch(current.href, init);
        } catch (error) {
            const isTimeout =
                error instanceof DOMException &&
                (error.name === "TimeoutError" || error.name === "AbortError");
            return {
                ok: false,
                kind: isTimeout ? "timeout" : "timeout",
                status: 502,
                message: isTimeout ? "抓取超时" : "抓取失败",
            };
        }

        if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location");
            if (!loc) {
                return {
                    ok: false,
                    kind: "redirect",
                    status: 502,
                    message: "重定向缺少 Location",
                };
            }
            if (hop === maxRedirects) {
                return {
                    ok: false,
                    kind: "redirect",
                    status: 502,
                    message: "重定向次数过多或被跳板",
                };
            }
            let next: URL;
            try {
                next = new URL(loc, current.href);
            } catch {
                return {
                    ok: false,
                    kind: "redirect",
                    status: 502,
                    message: "重定向地址不合法",
                };
            }

            // 跨主机跳转：给上一个主机的凭据不能跟着走
            if (next.origin !== current.origin) {
                headers = stripCredentials(headers);
                // 301/302/303 的标准语义就是「用 GET 重新取」，跨源时更要丢掉 body，
                // 否则一次跳转就把 POST 的内容发到了另一个主机
                if (res.status === 301 || res.status === 302 || res.status === 303) {
                    if (method !== "GET") method = "GET";
                    body = undefined;
                }
            }
            current = next;
            continue;
        }

        upstream = res;
        break;
    }

    if (!upstream) {
        return {
            ok: false,
            kind: "redirect",
            status: 502,
            message: "未能拿到上游响应",
        };
    }

    if (!upstream.ok) {
        return {
            ok: false,
            kind: "http",
            status: 502,
            message: `目标返回 ${upstream.status}`,
            upstreamStatus: upstream.status,
        };
    }

    return { ok: true, response: upstream };
}