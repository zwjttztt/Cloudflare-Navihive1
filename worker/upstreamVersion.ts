// worker/upstreamVersion.ts
// 「检查更新」的服务端代理：浏览器不再直连 GitHub。
//
// 起因（2026-12-13 用户截图报障）：站点 CSP 在 2026-12-08 收紧成 connect-src 'self'，
// 而 VersionUpgradeSection.fetchUpstreamVersion 还在浏览器里直连 raw.githubusercontent.com
// —— 被 CSP 静默拦下，界面只显示「检查失败：Failed to fetch」。
//
// 修复选择「同源代理」而不是放宽 CSP：
//   - 目标 URL 是**编译期常量**，不接受用户输入 —— 没有开放代理 / SSRF 面；
//   - 出网统一走 safeFetch（scheme/端口/host 黑名单 + 每跳重验重定向 + 超时）；
//   - 5 分钟进程内缓存：点一次就够，避免反复打扰上游；
//   - 按 IP 轻量限流：防止把它当免费 GitHub 代理刷。
//
// 部署形态：Workers 与自托管 Node 都走同一个 worker/index.ts 分发，
// 自托管在 server/entry.ts 里已 setFetchImpl / setEgressResolver —— safeFetch 两边都可用。
import { safeFetch } from "./safeFetch";

/** 仓库 main 分支的 package.json：version 字段即最新发布版本 */
const UPSTREAM_PACKAGE_URL = new URL(
    "https://raw.githubusercontent.com/zwjttztt/Cloudflare-Navihive1/main/package.json"
);

/** 进程内缓存（Workers isolate / Node 进程各一份，无需跨实例一致） */
const CACHE_TTL_MS = 5 * 60 * 1000;
let cached: { version: string; at: number } | null = null;

/** 轻量按 IP 限流：60 秒最多 8 次；Workers 重启会清零，够用 */
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 8;
const buckets = new Map<string, { count: number; until: number }>();

export type UpstreamVersionResult =
    | { ok: true; version: string; cached: boolean }
    | { ok: false; status: number; message: string };

/** 限流：返回 true = 放行。纯内存，键由 RouteCtx 的 clientBucket 提供 */
export function allowVersionCheck(key: string, now = Date.now()): boolean {
    const hit = buckets.get(key);
    if (!hit || hit.until <= now) {
        buckets.set(key, { count: 1, until: now + RATE_WINDOW_MS });
        // 顺手清理过期桶：不让它随 IP 数无限增长（分享页爬虫会喂很多 key）
        if (buckets.size > 512) {
            for (const [k, v] of buckets) if (v.until <= now) buckets.delete(k);
        }
        return true;
    }
    if (hit.count >= RATE_MAX) return false;
    hit.count += 1;
    return true;
}

/** 只认语义版本三段号；与前端 parseSemver 同规则，但这里不 import 前端模块（会把 MUI 拖进 Worker） */
function parseVersion(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const m = /^\s*v?(\d+)\.(\d+)\.(\d+)/.exec(raw);
    return m ? raw.trim() : null;
}

/** 取上游版本：先读缓存，未命中才 safeFetch。失败原因如实回给前端展示 */
export async function fetchUpstreamVersion(now = Date.now()): Promise<UpstreamVersionResult> {
    if (cached && now - cached.at < CACHE_TTL_MS) {
        return { ok: true, version: cached.version, cached: true };
    }
    const result = await safeFetch(UPSTREAM_PACKAGE_URL, {
        timeoutMs: 8000,
        headers: { Accept: "application/json" },
    });
    if (!result.ok) {
        return { ok: false, status: result.status, message: result.message };
    }
    try {
        // 上游 package.json 可能带一大堆无关字段：截到 64KB 再解析，防超大响应
        const text = (await result.response.text()).slice(0, 64 * 1024);
        const data = JSON.parse(text) as { version?: unknown };
        const version = parseVersion(data.version);
        if (!version) {
            return { ok: false, status: 502, message: "上游响应里没有可识别的版本号" };
        }
        cached = { version, at: now };
        return { ok: true, version, cached: false };
    } catch {
        return { ok: false, status: 502, message: "上游响应解析失败" };
    }
}

/** 仅供单测复位缓存与限流桶 */
export function resetUpstreamVersionState(): void {
    cached = null;
    buckets.clear();
}
