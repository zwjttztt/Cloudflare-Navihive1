// worker/csp.ts
// CSP 违规上报的接收端：浏览器遇到违反 Content-Security-Policy 的资源时，
// 会向 report-uri 指定的地址 POST 一份 JSON 报告（不带自定义头、不带凭据）。
// 这里只做「解析 + 打日志」，不落库 —— Workers 的 observability 已开启，
// console 输出可以直接在仪表盘里搜到，足以定位「哪条指令拦了什么」。

import { createMemoryLimiter } from "./rateLimit";
import { clientIp } from "./httpUtils";

// 这也是个公开端点：谁都能 POST，虽然只写日志不落库，但没有上限时
// 一堆报告能把 Workers 日志灌满，真正的违规反而被淹没。
// 用与错误上报同一套 isolate 内窗口，按来源 IP 分桶（刷子只会把自己刷出去）。
const cspLimiter = createMemoryLimiter({ windowMs: 10_000, max: 20, maxKeys: 2_000 });

/** 测试用：清空窗口计数（生产不会调） */
export function resetCspLimitForTest(): void {
    cspLimiter.reset();
}

export async function handleCspReport(request: Request): Promise<Response> {
    // 超窗静默丢弃：上报失败不该影响页面，也不该让刷报告的人学到任何东西。
    // 取默认参数（trustXFF=true、trustXRealIp=false）：这里只做 isolate 内计数，
    // 而 X-Real-IP 在默认不信任时不会被读 —— 客户端自带的伪造头进不了分桶键
    // （自托管入口在 TRUST_XFF=0 时也会把 XFF 删掉，只剩 socket 对端那一档）。
    if (!cspLimiter.allow(clientIp(request))) {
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
                console.warn(
                    `[CSP] directive=${directive} blocked=${clean(report["blocked-uri"])} ` +
                        `source=${clean(report["source-file"])}:${clean(report["line-number"], 20)}`
                );
            }
        }
    } catch {
        // 报告解析失败不影响响应
    }
    return new Response(null, { status: 204 });
}
