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

/** 版本标签上限：语义版本 + 短哈希（如 `v45.4.0+57c0460`）远小于这个长度 */
export const MAX_VERSION_LEN = 40;
/** 无版本旧样本 / 版本未知的归组名 */
export const UNKNOWN_VERSION = "unknown";
/** 单个版本最多保留的字符集：字母数字与 `._+-`，防止把任意文本写进看板 */
const VERSION_RE = /^[A-Za-z0-9._+-]{1,40}$/;

/**
 * Web Vitals 阈值（官方「良好 / 待改进 / 差」分界线）：
 *   LCP 2500 / 4000 ms，INP 200 / 500 ms，CLS 0.1 / 0.25，TTFB 800 / 1800 ms。
 * 判定只对「单版本内」的 P75 生效 —— 把不同版本的样本混在一起算，
 * 新版本变差会被旧版本的好数据平均掉（假绿），旧版本拉后腿又会误报（假红）。
 */
export const RUM_THRESHOLDS = {
    fcp: { good: 1800, poor: 3000 },
    lcp: { good: 2500, poor: 4000 },
    inp: { good: 200, poor: 500 },
    cls: { good: 0.1, poor: 0.25 },
    ttfb: { good: 800, poor: 1800 },
} as const;

/** 判定一个版本至少要有的样本数：几条样本的 P75 抖动很大，不下结论 */
export const MIN_VERDICT_SAMPLES = 5;

/** 快照里最多列出的版本数（按样本数降序，其余版本并入顶层聚合） */
export const MAX_SNAPSHOT_VERSIONS = 6;

export type RumMetric = "fcp" | "lcp" | "inp" | "cls" | "ttfb";
export type RumLevel = "good" | "needs-improvement" | "poor" | "unknown";

export interface RumSample {
    /** First Contentful Paint，毫秒 */
    fcp?: number;
    /** Largest Contentful Paint，毫秒 */
    lcp?: number;
    /** Interaction to Next Paint，毫秒 */
    inp?: number;
    /** Cumulative Layout Shift，无单位 */
    cls?: number;
    /** Time To First Byte，毫秒 */
    ttfb?: number;
    /** 上报页面的构建版本（如 `v45.4.0+57c0460`）；旧样本没有该字段 */
    v?: string;
    /** 采样时刻（ms），用于跨天归档；服务端会覆盖成自己的时钟 */
    t?: number;
}

const clamp = (value: unknown, max: number): number | undefined => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
    return Math.round(Math.min(value, max) * 100) / 100;
};

/** 版本标签清洗：只留合规的短字符串；不合规就当没有（样本仍保留，归 unknown） */
export function sanitizeRumVersion(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const v = value.trim();
    if (!v || v.length > MAX_VERSION_LEN) return undefined;
    return VERSION_RE.test(v) ? v : undefined;
}

/** 只接受有限、非负、在合理上限内的数值；一个有效字段都没有就丢弃 */
export function sanitizeRumSample(input: unknown): RumSample | null {
    if (!input || typeof input !== "object") return null;
    const raw = input as Record<string, unknown>;
    const sample: RumSample = {};
    const fcp = clamp(raw.fcp, 120_000);
    const lcp = clamp(raw.lcp, 120_000);
    const inp = clamp(raw.inp, 120_000);
    const cls = clamp(raw.cls, 10);
    const ttfb = clamp(raw.ttfb, 120_000);
    if (fcp !== undefined) sample.fcp = fcp;
    if (lcp !== undefined) sample.lcp = lcp;
    if (inp !== undefined) sample.inp = inp;
    if (cls !== undefined) sample.cls = cls;
    if (ttfb !== undefined) sample.ttfb = ttfb;
    if (
        sample.fcp === undefined &&
        sample.lcp === undefined &&
        sample.inp === undefined &&
        sample.ttfb === undefined &&
        sample.cls === undefined
    ) {
        return null;
    }
    const version = sanitizeRumVersion(raw.v);
    if (version) sample.v = version;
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

/** 单指标分位数（fcp/lcp/inp/ttfb 为毫秒，cls 无单位） */
export interface RumDist {
    p50: number | null;
    p75: number | null;
    p95: number | null;
}

export interface RumSnapshot {
    days: number;
    samples: number;
    fcp: RumDist;
    lcp: RumDist;
    inp: RumDist;
    cls: RumDist;
    ttfb: RumDist;
    /** 判定用的阈值（与前端展示同源，避免两边写死后漂移） */
    thresholds: typeof RUM_THRESHOLDS;
    /** 单个版本下结论所需的最少样本数 */
    minSamples: number;
    /** 样本覆盖的版本总数（versions 只列样本最多的前几个） */
    versionCount: number;
    /** 按构建版本分组的聚合与阈值判定（避免版本混用导致假红假绿） */
    versions: RumVersionSnapshot[];
}

export interface RumVersionSnapshot {
    version: string;
    samples: number;
    fcp: RumDist;
    lcp: RumDist;
    inp: RumDist;
    cls: RumDist;
    ttfb: RumDist;
    /** 各指标 P75 的阈值判定；样本不足 minSamples 时为 unknown */
    level: Record<RumMetric, RumLevel>;
    /** 样本足够且任一指标为 poor：看板应给出告警样式 */
    alert: boolean;
}

/** P75 相对官方阈值的判定；无值或样本不足不下结论（unknown） */
export function rumLevel(metric: RumMetric, p75: number | null, samples: number): RumLevel {
    if (p75 === null || samples < MIN_VERDICT_SAMPLES) return "unknown";
    const limit = RUM_THRESHOLDS[metric];
    if (p75 <= limit.good) return "good";
    if (p75 <= limit.poor) return "needs-improvement";
    return "poor";
}

function dist(values: number[]): RumDist {
    return { p50: percentile(values, 0.5), p75: percentile(values, 0.75), p95: percentile(values, 0.95) };
}

function aggregate(samples: RumSample[]): Omit<RumSnapshot, "days" | "samples" | "thresholds" | "minSamples" | "versionCount" | "versions"> {
    const pick = (field: RumMetric) => samples.map(s => s[field]).filter((v): v is number => typeof v === "number");
    return {
        fcp: dist(pick("fcp")),
        lcp: dist(pick("lcp")),
        inp: dist(pick("inp")),
        cls: dist(pick("cls")),
        ttfb: dist(pick("ttfb")),
    };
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

    // 按版本分组：旧样本没有 v → 归 unknown（混版聚合会把好坏平均掉，只放顶层参考，不下结论）
    const groups = new Map<string, RumSample[]>();
    for (const sample of all) {
        const version = sanitizeRumVersion(sample.v) ?? UNKNOWN_VERSION;
        const list = groups.get(version);
        if (list) list.push(sample);
        else groups.set(version, [sample]);
    }
    const versions: RumVersionSnapshot[] = [...groups.entries()]
        .map(([version, list]) => {
            const agg = aggregate(list);
            const level: Record<RumMetric, RumLevel> = {
                fcp: rumLevel("fcp", agg.fcp.p75, list.length),
                lcp: rumLevel("lcp", agg.lcp.p75, list.length),
                inp: rumLevel("inp", agg.inp.p75, list.length),
                cls: rumLevel("cls", agg.cls.p75, list.length),
                ttfb: rumLevel("ttfb", agg.ttfb.p75, list.length),
            };
            return {
                version,
                samples: list.length,
                ...agg,
                level,
                alert: Object.values(level).includes("poor"),
            };
        })
        .sort((a, b) => b.samples - a.samples || a.version.localeCompare(b.version))
        .slice(0, MAX_SNAPSHOT_VERSIONS);

    return {
        days,
        samples: all.length,
        ...aggregate(all),
        thresholds: RUM_THRESHOLDS,
        minSamples: MIN_VERDICT_SAMPLES,
        versionCount: groups.size,
        versions,
    };
}
