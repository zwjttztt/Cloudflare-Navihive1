// worker/csp.ts
// CSP 违规上报的接收端：浏览器遇到违反 Content-Security-Policy 的资源时，
// 会向 report-uri 指定的地址 POST 一份 JSON 报告（不带自定义头、不带凭据）。
// 这里只做「解析 + 打日志」，不落库 —— Workers 的 observability 已开启，
// console 输出可以直接在仪表盘里搜到，足以定位「哪条指令拦了什么」。
//
// 2026-12-19 P2：上报内容做**按签名聚合**。同一个页面里一条被拦的资源会重复产生
// 完全相同的报告（每次渲染 / 每个资源实例一条），逐条 warn 会把日志灌满，真正的
// 新违规反而被淹没。这里把「同一条违规签名」在窗口内合并：首条照常 warn，之后
// 每满 AGGREGATE_EVERY 条再补一行带 xN 的汇总，其余静默返回 204。

import { createMemoryLimiter } from "./rateLimit";
import { clientIp } from "./httpUtils";

// 这也是个公开端点：谁都能 POST，虽然只写日志不落库，但没有上限时
// 一堆报告能把 Workers 日志灌满，真正的违规反而被淹没。
// 用与错误上报同一套 isolate 内窗口，按来源 IP 分桶（刷子只会把自己刷出去）。
const cspLimiter = createMemoryLimiter({ windowMs: 10_000, max: 20, maxKeys: 2_000 });

/** 同一份违规签名在多久内算「重复」 */
const AGGREGATE_WINDOW_MS = 60_000;
/** 每攒够多少条重复再打一行汇总（首条永远打，避免唯一一次违规看不见） */
const AGGREGATE_EVERY = 20;
/** 聚合表上限：伪造不同签名也不能把 isolate 内存撑爆（LRU 淘汰最久未用的） */
const AGGREGATE_MAX_KEYS = 2_000;

interface AggregateBucket {
    at: number;
    count: number;
    /** 上次已经把 count 打进日志时的值，用来保证「每满 20 条只打一行」 */
    loggedAt: number;
}

const aggregates = new Map<string, AggregateBucket>();

/**
 * 记一次违规签名，返回本条是否该打日志以及窗口内累计条数。
 * 时间由调用方注入（测试可控）；签名只用**清洗后**的字段拼，不把原始上报内容带进 Map key。
 */
function recordAggregate(signature: string, now: number): { log: boolean; count: number } {
    const hit = aggregates.get(signature);
    if (!hit || now - hit.at > AGGREGATE_WINDOW_MS) {
        // 新窗口：先淘汰最久未用的一条，避免 Map 无限增长
        if (!hit && aggregates.size >= AGGREGATE_MAX_KEYS) {
            const oldest = aggregates.keys().next().value;
            if (oldest !== undefined) aggregates.delete(oldest);
        }
        aggregates.delete(signature);
        // loggedAt=0：首条已经打过日志，但计数差要等到第 AGGREGATE_EVERY 条才再次达标
        aggregates.set(signature, { at: now, count: 1, loggedAt: 0 });
        return { log: true, count: 1 };
    }

    hit.count += 1;
    // delete + set 刷新 LRU 位置（Map 已有 key 再 set 不会改变顺序）
    aggregates.delete(signature);
    aggregates.set(signature, hit);

    const shouldLog = hit.count - hit.loggedAt >= AGGREGATE_EVERY;
    if (shouldLog) hit.loggedAt = hit.count;
    return { log: shouldLog, count: hit.count };
}

/** 测试用：清空窗口计数与聚合表（生产不会调） */
export function resetCspLimitForTest(): void {
    cspLimiter.reset();
    aggregates.clear();
}

export async function handleCspReport(request: Request): Promise<Response> {
    // 超窗静默丢弃：上报失败不该影响页面，也不该让刷报告的人学到任何东西。
    // 取默认参数（trustXFF=true、trustXRealIp=false）：这里只做 isolate 内计数，
    // 而 X-Real-IP 在默认不信任时不会被读 —— 客户端自带的伪造头进不了分桶键
    // （自托管入口在 TRUST_XFF=0 时也会把 XFF 删掉，只剩 socket 对端那一档）。
    const ip = clientIp(request);
    if (!cspLimiter.allow(ip)) {
        return new Response(null, { status: 204 });
    }
    try {
        // 报告体积很小，设个上限防滥用；超限直接丢弃
        const raw = await request.text();
        if (raw.length <= 8192) {
            const parsed = JSON.parse(raw) as { "csp-report"?: Record<string, unknown> };
            const report = parsed["csp-report"];
            if (report && typeof report === "object") {
                // 2026-12-17 P2-L3：上报内容来自浏览器、可能被攻击者塞进换行伪造日志行，
                // 这里按 errorReport 的同款规则去控制字符 + 截断（不落库，只写 observability）。
                const clean = (value: unknown, max = 200): string => {
                    if (typeof value === "number" && Number.isFinite(value)) return String(value);
                    if (typeof value !== "string") return "?";
                    return (
                        // eslint-disable-next-line no-control-regex -- 上报日志必须去掉换行/控制字符，防伪造日志行
                        value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, max) || "?"
                    );
                };
                const directive = clean(report["violated-directive"] || report["effective-directive"]);
                const blocked = clean(report["blocked-uri"]);
                const source = clean(report["source-file"]);
                const line = clean(report["line-number"], 20);
                // 用 \u0000 分隔：字段都已去控制字符，不会和签名分隔符撞车。
                // IP 也进签名：聚合只吞「同一个人反复报同一件事」，换个来源仍要
                // 留下独立的一行（reportRateLimit.test.ts 钉住这条语义）。
                const signature = `${ip}\u0000${directive}\u0000${blocked}\u0000${source}\u0000${line}`;
                const { log, count } = recordAggregate(signature, Date.now());
                if (log) {
                    const prefix = count > 1 ? `[CSP] x${count}` : "[CSP]";
                    console.warn(
                        `${prefix} directive=${directive} blocked=${blocked} ` +
                            `source=${source}:${line}`
                    );
                }
            }
        }
    } catch {
        // 报告解析失败不影响响应
    }
    return new Response(null, { status: 204 });
}
