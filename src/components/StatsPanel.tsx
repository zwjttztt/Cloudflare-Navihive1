// src/components/StatsPanel.tsx
// 「运营看板」面板（仅站点所有者）：把已有的审计流水、分享浏览计数与链接健康快照
// 拼成一块可读的仪表盘 —— 数据都在服务端聚好（GET /api/stats），这里只画图。
//
// 它原先是一个独立弹窗（StatsDashboardDialog）；「设置」菜单瘦身时与「访问统计」
// 合并成带标签页的「统计」入口（StatsHubDialog），内容抽成面板复用，弹窗外壳由 hub 提供。
// 面板只在被渲染（owner 切到对应标签页）时才发请求，普通账号看不到也就不会白跑一趟。
//
// 图表零依赖：30 天柱状图是手写 SVG，Top 榜是普通 div 条形。不为几张图引入
// 图表库 —— 首屏 304KB gzip 预算只剩 5% 余量，任何图表库都能把它吃穿。
import { useEffect, useState } from "react";
import {
    Box,
    Chip,
    CircularProgress,
    Typography,
} from "@mui/material";
import { NavigationClient } from "../API/client";
import type { OpsStats } from "../API/methods/audit";
import { SectionHeading } from "./dialogSection";
import { actionLabel } from "../utils/auditActionLabels";
import { dailySummary, deltaText, shareOf, weekOverWeek } from "../utils/statsInsights";
import { fmtBytes } from "../utils/format";

/** UTC 时间戳 -> YYYY-MM-DD（健康快照里的 at 是毫秒时间戳，不用 Intl，CI small-icu 也稳） */
function dayOf(at: number): string {
    return new Date(at).toISOString().slice(0, 10);
}

/** 近 30 天柱状图：一根柱一天，悬停出「日期：次数」提示 */
function DailyBars({ data }: { data: OpsStats["auditDaily"] }) {
    const max = Math.max(1, ...data.map(d => d.count));
    const W = 620;
    const H = 120;
    const top = 6;
    const bottom = 16;
    const bw = (W - 8) / Math.max(1, data.length);
    return (
        <svg
            viewBox={`0 0 ${W} ${H}`}
            role='img'
            aria-label='近 30 天审计活跃柱状图'
            style={{ width: "100%", height: "auto", display: "block" }}
        >
            {data.map((d, i) => {
                const h = Math.round((d.count / max) * (H - top - bottom));
                return (
                    <rect
                        key={d.day}
                        x={4 + i * bw}
                        y={H - bottom - h}
                        width={Math.max(1, bw - 2)}
                        height={Math.max(d.count > 0 ? 2 : 0, h)}
                        fill='var(--accent)'
                        opacity={d.count > 0 ? 1 : 0.15}
                    >
                        <title>{`${d.day}：${d.count} 次`}</title>
                    </rect>
                );
            })}
            <text x={4} y={H - 4} fontSize={10} fill='var(--text-secondary, #888)'>
                {data[0]?.day ?? ""}
            </text>
            <text x={W - 4} y={H - 4} fontSize={10} fill='var(--text-secondary, #888)' textAnchor='end'>
                {data[data.length - 1]?.day ?? ""}
            </text>
        </svg>
    );
}

/** Top 榜一行：名称 + 条形 + 数值（max<=0 表示不画条形，纯「名称 + 备注」行） */
function BarRow({ label, value, max, hint }: { label: string; value: number; max: number; hint?: string }) {
    const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
    return (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, py: "3px" }}>
            <Typography variant='body2' noWrap sx={{ width: "38%", flexShrink: 0 }} title={label}>
                {label}
            </Typography>
            <Box sx={{ flex: 1, bgcolor: max > 0 ? "action.hover" : "transparent", height: "8px", borderRadius: "4px", overflow: "hidden" }}>
                {max > 0 && <Box sx={{ width: `${pct}%`, bgcolor: "var(--accent)", height: "8px" }} />}
            </Box>
            <Typography variant='caption' color='text.secondary' sx={{ flexShrink: 0, minWidth: "32px", textAlign: "right" }}>
                {hint ?? value}
            </Typography>
        </Box>
    );
}

// 小节标题走共用排版件（2026-10-31 收敛）：这里原来自己写了一份无竖条的
// SectionTitle，与设置中心其它屏的「竖条 + 标题」不是一套，同屏切换就能看出差别。
// 正文是多块并列（Chip 行、柱状图、条件分支），包不进一个 Stack，所以只用标题行；
// 各小节之间的垂直留白靠 sx 补，不动共用件的视觉。
const sectionGap = { mt: 2, mb: 1 };

/** RUM 聚合（owner 接口 /ops/rum）；老部署没有这条路由时保持 null */
interface RumDist {
    p50: number | null;
    p75: number | null;
    p95: number | null;
}

type RumLevel = "good" | "needs-improvement" | "poor" | "unknown";
type RumMetric = "fcp" | "lcp" | "inp" | "cls" | "ttfb";

interface RumVersionSnapshot {
    version: string;
    samples: number;
    fcp: RumDist;
    lcp: RumDist;
    inp: RumDist;
    cls: RumDist;
    ttfb: RumDist;
    level: Record<RumMetric, RumLevel>;
    alert: boolean;
}

interface RumSnapshot {
    days: number;
    samples: number;
    fcp: RumDist;
    lcp: RumDist;
    inp: RumDist;
    cls: RumDist;
    ttfb: RumDist;
    thresholds?: Record<RumMetric, { good: number; poor: number }>;
    minSamples?: number;
    versionCount?: number;
    versions?: RumVersionSnapshot[];
}

/** 阈值判定 → Chip 颜色：差是真的红（以前中间档与差档都返回 warning，caption 却写「红 = 差」） */
const LEVEL_COLOR: Record<RumLevel, "success" | "warning" | "error" | "default"> = {
    good: "success",
    "needs-improvement": "warning",
    poor: "error",
    unknown: "default",
};

const METRICS: Array<{ key: RumMetric; label: string; unit: string }> = [
    { key: "fcp", label: "FCP", unit: " ms" },
    { key: "lcp", label: "LCP", unit: " ms" },
    { key: "inp", label: "INP", unit: " ms" },
    { key: "cls", label: "CLS", unit: "" },
    { key: "ttfb", label: "TTFB", unit: " ms" },
];

/** 一个版本的指标 Chip 行：P75 + 颜色由服务端按阈值判（样本不足为 unknown → default） */
function RumMetricChips({ snapshot }: { snapshot: Pick<RumVersionSnapshot, RumMetric | "level"> }) {
    return (
        <>
            {METRICS.map(m => (
                <Chip
                    key={m.key}
                    size='small'
                    color={LEVEL_COLOR[snapshot.level[m.key]] ?? "default"}
                    label={`${m.label} P75 ${snapshot[m.key].p75 ?? "—"}${m.unit}`}
                />
            ))}
        </>
    );
}

export default function StatsPanel({ client }: { client: NavigationClient }) {
    const [stats, setStats] = useState<OpsStats | null>(null);
    const [rum, setRum] = useState<RumSnapshot | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    // 面板挂载即拉数：hub 的标签页默认不渲染未选中的面板（keepMounted 关着），
    // 所以只有 owner 真的切到「运营看板」才会走到这里 —— 普通账号不会白发一趟请求。
    useEffect(() => {
        let alive = true;
        setLoading(true);
        setError("");
        // RUM 是独立接口：老部署没有 /ops/rum 时静默跳过，不能影响主看板。
        // 单测里的假 client 只实现 getOpsStats，没有 request —— 也要跳过。
        if (typeof client.request === "function") {
            client
                .request<RumSnapshot & { success?: boolean }>("ops/rum?days=7")
                .then(r => {
                    if (alive && r && typeof r.samples === "number") setRum(r);
                })
                .catch(() => {
                    /* 没有样本/接口未上线：不报错 */
                });
        }
        client
            .getOpsStats()
            .then(r => {
                if (!alive) return;
                // ⚠️ 老部署的 worker 还没这条路由时，兜底会回 `{success:true}`，
                // stats 是 undefined —— 不拦的话界面就是一个空面板，既没数据也没报错，
                // 用户只会以为「这功能坏了」。这里显式说清楚。
                if (r?.stats) {
                    setStats(r.stats);
                } else {
                    setError("当前部署还没有统计接口，请更新服务端后再试");
                }
            })
            .catch(e => {
                if (alive) setError(String((e as Error)?.message || e));
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
    }, [client]);

    const actionMax = Math.max(1, ...(stats?.auditTopActions.map(a => a.count) ?? [1]));
    const shareMax = Math.max(1, ...(stats?.shareTop.map(s => s.views) ?? [1]));

    // B9 看板增强（2026-10-22）：下面三个视角全部由已有数据派生，不动服务端接口。
    // 原始计数只回答「有多少」，回答不了「是变好还是变差」——
    // 环比看趋势、占比看结构、活跃度看使用强度，三者互补。
    const wow = stats ? weekOverWeek(stats.auditDaily) : null;
    const daily = stats ? dailySummary(stats.auditDaily) : null;
    const actionShares = stats
        ? shareOf(stats.auditTopActions.map(a => ({ key: a.action, count: a.count })))
        : [];

    return (
        <Box aria-label='运营看板'>
            {loading && (
                <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}>
                    <CircularProgress size={28} />
                </Box>
            )}
            {!loading && error && (
                <Typography variant='body2' color='error' sx={{ py: 2 }}>
                    {error}
                </Typography>
            )}
            {!loading && !error && stats && (
                <>
                    <SectionHeading title='内容概览' sx={sectionGap} />
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
                        <Chip size='small' label={`站点 ${stats.counts.sites}`} />
                        <Chip size='small' label={`分组 ${stats.counts.groups}`} />
                        <Chip size='small' label={`笔记 ${stats.counts.notes}`} />
                        <Chip
                            size='small'
                            label={`附件 ${stats.counts.attachments}（${fmtBytes(stats.counts.attachmentBytes)}）`}
                        />
                    </Box>

                    <SectionHeading title='审计活跃（近 30 天）' sx={sectionGap} />
                    {stats.auditDaily.some(d => d.count > 0) ? (
                        <DailyBars data={stats.auditDaily} />
                    ) : (
                        <Typography variant='body2' color='text.secondary'>
                            近 30 天没有审计记录
                        </Typography>
                    )}

                    {/* 趋势与强度：柱子给的是「每天多少」，这里补「整体往哪走」 */}
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 1 }}>
                        {wow && (
                            <Chip
                                size='small'
                                variant='outlined'
                                label={`近 7 天 ${wow.last7} 次 · ${deltaText(wow)}`}
                                color={
                                    wow.deltaPct === null || wow.deltaPct === 0
                                        ? "default"
                                        : wow.deltaPct > 0
                                          ? "success"
                                          : "warning"
                                }
                            />
                        )}
                        {daily && (
                            <>
                                <Chip size='small' variant='outlined' label={`活跃 ${daily.activeDays} 天`} />
                                <Chip size='small' variant='outlined' label={`日均 ${daily.avgOnActiveDays} 次`} />
                                {daily.peak && (
                                    <Chip
                                        size='small'
                                        variant='outlined'
                                        label={`峰值 ${daily.peak.count} 次 · ${daily.peak.day}`}
                                    />
                                )}
                            </>
                        )}
                    </Box>
                    {wow && !wow.enough && (
                        <Typography variant='caption' color='text.secondary'>
                            数据不足 14 天，环比只作参考
                        </Typography>
                    )}

                    <SectionHeading title='高频动作（右侧为该动作占比）' sx={sectionGap} />
                    {stats.auditTopActions.length > 0 ? (
                        stats.auditTopActions.map(a => (
                            <BarRow
                                key={a.action}
                                label={actionLabel(a.action)}
                                value={a.count}
                                max={actionMax}
                                hint={`${a.count} · ${actionShares.find(x => x.key === a.action)?.pct ?? 0}%`}
                            />
                        ))
                    ) : (
                        <Typography variant='body2' color='text.secondary'>
                            暂无数据
                        </Typography>
                    )}

                    <SectionHeading title='分享浏览 Top' sx={sectionGap} />
                    {stats.shareTop.length > 0 ? (
                        stats.shareTop.map((s, i) => (
                            <BarRow
                                key={`${s.kind}-${i}`}
                                label={`${s.kind === "note" ? "笔记" : "分组"} · ${s.title}`}
                                value={s.views}
                                max={shareMax}
                            />
                        ))
                    ) : (
                        <Typography variant='body2' color='text.secondary'>
                            还没有产生浏览的分享
                        </Typography>
                    )}

                    <SectionHeading title='真实用户性能（近 7 天 · 按版本）' sx={sectionGap} />
                    {rum && rum.samples > 0 ? (
                        <>
                            {rum.versions && rum.versions.length > 0 ? (
                                rum.versions.map(v => (
                                    <Box
                                        key={v.version}
                                        data-rum-version={v.version}
                                        sx={{ mb: 1.5 }}
                                    >
                                        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
                                            <Typography variant='body2' sx={{ fontWeight: 600 }}>
                                                {v.version === "unknown" ? "未知版本（旧样本）" : v.version}
                                            </Typography>
                                            <Chip size='small' variant='outlined' label={`样本 ${v.samples}`} />
                                            {v.alert && (
                                                <Chip
                                                    size='small'
                                                    color='error'
                                                    label='超过阈值'
                                                    data-rum-alert='true'
                                                />
                                            )}
                                        </Box>
                                        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 0.5 }}>
                                            <RumMetricChips snapshot={v} />
                                        </Box>
                                    </Box>
                                ))
                            ) : (
                                // 老部署的 /ops/rum 只回顶层聚合，没有 versions 字段：仍按旧形状展示
                                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
                                    <RumMetricChips
                                        snapshot={{
                                            fcp: rum.fcp ?? { p50: null, p75: null, p95: null },
                                            lcp: rum.lcp,
                                            inp: rum.inp,
                                            cls: rum.cls,
                                            ttfb: rum.ttfb,
                                            level: { fcp: "unknown", lcp: "unknown", inp: "unknown", cls: "unknown", ttfb: "unknown" },
                                        }}
                                    />
                                    <Chip size='small' variant='outlined' label={`样本 ${rum.samples}`} />
                                </Box>
                            )}
                            {rum.versionCount !== undefined && rum.versionCount > (rum.versions?.length ?? 0) && (
                                <Typography variant='caption' color='text.secondary' sx={{ display: "block" }}>
                                    共有 {rum.versionCount} 个版本的样本，这里只列出样本最多的 {rum.versions?.length ?? 0} 个；版本混算的
                                    顶层汇总仅供参考，不下阈值结论。
                                </Typography>
                            )}
                            <Typography variant='caption' color='text.secondary' sx={{ display: "block", mt: 0.5 }}>
                                只统计数值与构建版本号，不含 URL / IP / 账号。绿 ≤ 良好线，黄 = 待改进，红 = 超过差线（单版本 P75，
                                {rum.minSamples !== undefined ? `至少 ${rum.minSamples} 个样本才判定` : "样本不足灰显不下结论"}）。
                            </Typography>
                        </>
                    ) : (
                        <Typography variant='body2' color='text.secondary'>
                            还没有性能样本：用几天后这里会出现按版本分组的 FCP / LCP / INP / CLS P75 与阈值判定。
                        </Typography>
                    )}

                    <SectionHeading title='链接健康' sx={sectionGap} />
                    {stats.health.total > 0 ? (
                        <>
                            <Box sx={{ display: "flex", gap: 1, mb: 1 }}>
                                <Chip
                                    size='small'
                                    color={stats.health.deadCount > 0 ? "warning" : "success"}
                                    label={`疑似失效 ${stats.health.deadCount}`}
                                />
                                <Chip size='small' label={`已探测 ${stats.health.total}`} />
                            </Box>
                            {stats.health.deadLatest.slice(0, 10).map(d => (
                                <BarRow key={d.url} label={d.url} value={d.at} max={0} hint={dayOf(d.at)} />
                            ))}
                        </>
                    ) : (
                        <Typography variant='body2' color='text.secondary'>
                            尚未开启链接健康同步（设置里打开后这里显示探测结果）
                        </Typography>
                    )}
                </>
            )}
        </Box>
    );
}
