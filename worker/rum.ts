/**
 * 真实用户性能指标（RUM，P0-2）。
 *
 * 目标不是做完整 APM，而是回答三个问题：
 *   1. 真实网络下 LCP 的 P75 是多少？
 *   2. INP 有没有长尾（交互卡顿）？
 *   3. CLS 是否被图片/字体顶跳？
 *
 * 存储刻意不建新表：按天写进 `configs` 的 `rum:YYYY-MM-DD`（JSON 数组，每天最多
 * MAX_SAMPLES 条）。个人站流量小，读改写足够；D1 单键写入是原子的，最坏情况是
 * 同刻并发丢一条样本，不影响分位数结论。要长期趋势再迁到独立表 / Logpush。
 *
 * 隐私：只存数值，不存 URL、UA、IP、账号。上报端点公开（分享页/未登录也要能报），
 * 查看端点仅 owner。
 */

import type { Env } from "../shared/env";
import { createMemoryLimiter } from "./rateLimit";
import { clientIp } from "./httpUtils";

// 2026-12-16 P1：公开上报端点按来源 IP 限流（与 csp-report / report-error 同一套 isolate 内窗口）。
// 每次上报都会做一次 D1 的 SELECT + UPSERT；没有上限时匿名脚本可以把它当「D1 写入放大器」。
// 超限静默丢弃（上限 30 次/10s/来源，正常页面一次访问最多 1~2 条）。
const rumLimiter = createMemoryLimiter({ windowMs: 10_000, max: 30, maxKeys: 2_000 });

export function allowRumReport(request: Request): boolean {
    return rumLimiter.allow(clientIp(request));
}

/** 测试用：清空窗口计数（生产不会调） */
export function resetRumLimitForTest(): void {
    rumLimiter.reset();
}

export const MAX_SAMPLES = 200;
export const RUM_DAYS = 7;

export interface RumSample {
    /** Largest Contentful Paint，毫秒 */
    lcp?: number;
    /** Interaction to Next Paint，毫秒 */
    inp?: number;
    /** Cumulative Layout Shift，无单位 */
    cls?: number;
    /** Time To First Byte，毫秒 */
    ttfb?: number;
    /** 采样时刻（ms），用于跨天归档；服务端会覆盖成自己的时钟 */
    t?: number;
}

const clamp = (value: unknown, max: number): number | undefined => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
    return Math.round(Math.min(value, max) * 100) / 100;
};

/** 只接受有限、非负、在合理上限内的数值；一个有效字段都没有就丢弃 */
export function sanitizeRumSample(input: unknown): RumSample | null {
    if (!input || typeof input !== "object") return null;
    const raw = input as Record<string, unknown>;
    const sample: RumSample = {};
    const lcp = clamp(raw.lcp, 120_000);
    const inp = clamp(raw.inp, 120_000);
    const cls = clamp(raw.cls, 10);
    const ttfb = clamp(raw.ttfb, 120_000);
    if (lcp !== undefined) sample.lcp = lcp;
    if (inp !== undefined) sample.inp = inp;
    if (cls !== undefined) sample.cls = cls;
    if (ttfb !== undefined) sample.ttfb = ttfb;
    if (
        sample.lcp === undefined &&
        sample.inp === undefined &&
        sample.ttfb === undefined &&
        sample.cls === undefined
    ) {
        return null;
    }
    return sample;
}

/** 线性插值分位数（与常见 RUM 报表口径一致，不取最近秩） */
export function percentile(values: number[], p: number): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const pos = (sorted.length - 1) * p;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo] ?? null;
    const a = sorted[lo] ?? 0;
    const b = sorted[hi] ?? a;
    return Math.round((a + (b - a) * (pos - lo)) * 100) / 100;
}

export function dayKey(date: Date): string {
    return `rum:${date.toISOString().slice(0, 10)}`;
}

/** 把样本追加进当天数组；超过上限丢最旧的（保留最近的真实表现） */
export async function recordRum(db: Env["DB"], sample: RumSample): Promise<void> {
    const key = dayKey(new Date());
    const row = await db.prepare("SELECT value FROM configs WHERE key = ?").bind(key).first<{ value: string }>();
    let list: RumSample[] = [];
    if (row?.value) {
        try {
            const parsed = JSON.parse(row.value);
            if (Array.isArray(parsed)) list = parsed as RumSample[];
        } catch {
            list = [];
        }
    }
    list.push({ ...sample, t: Date.now() });
    if (list.length > MAX_SAMPLES) list = list.slice(list.length - MAX_SAMPLES);
    await db
        .prepare(
            `INSERT INTO configs (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(key, JSON.stringify(list), Date.now())
        .run();
}

export interface RumSnapshot {
    days: number;
    samples: number;
    lcp: { p50: number | null; p75: number | null; p95: number | null };
    inp: { p50: number | null; p75: number | null; p95: number | null };
    cls: { p50: number | null; p75: number | null };
    ttfb: { p50: number | null; p75: number | null };
}

export async function rumSnapshot(db: Env["DB"], days = RUM_DAYS): Promise<RumSnapshot> {
    const keys: string[] = [];
    const now = Date.now();
    for (let i = 0; i < days; i++) keys.push(dayKey(new Date(now - i * 86_400_000)));
    const rows = await db
        .prepare(`SELECT key, value FROM configs WHERE key IN (${keys.map(() => "?").join(",")})`)
        .bind(...keys)
        .all<{ key: string; value: string }>();
    const all: RumSample[] = [];
    for (const row of rows.results ?? []) {
        try {
            const parsed = JSON.parse(row.value);
            if (Array.isArray(parsed)) all.push(...(parsed as RumSample[]));
        } catch {
            /* 坏行跳过，不能因为一条脏数据让整个看板 500 */
        }
    }
    const pick = (field: "lcp" | "inp" | "cls" | "ttfb") =>
        all.map(s => s[field]).filter((v): v is number => typeof v === "number");
    return {
        days,
        samples: all.length,
        lcp: { p50: percentile(pick("lcp"), 0.5), p75: percentile(pick("lcp"), 0.75), p95: percentile(pick("lcp"), 0.95) },
        inp: { p50: percentile(pick("inp"), 0.5), p75: percentile(pick("inp"), 0.75), p95: percentile(pick("inp"), 0.95) },
        cls: { p50: percentile(pick("cls"), 0.5), p75: percentile(pick("cls"), 0.75) },
        ttfb: { p50: percentile(pick("ttfb"), 0.5), p75: percentile(pick("ttfb"), 0.75) },
    };
}
