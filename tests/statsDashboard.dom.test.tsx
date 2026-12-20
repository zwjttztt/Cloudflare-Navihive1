// tests/statsDashboard.dom.test.tsx
// 「运营看板」面板（StatsPanel）渲染语义：
//   - 四个区块齐全，计数/Top 榜/健康列表按数据渲染；
//   - 30 天柱状图固定 30 根柱（SVG rect），空数据有占位文案；
//   - 接口失败显示错误文案而不是白屏。
// 面板原先是一个独立弹窗（StatsDashboardDialog），2026-10-15 与「访问统计」
// 合并成 StatsHubDialog 的标签页，内容抽成面板 —— 断言整体搬过来，外壳换成面板。
// 图表是零依赖手写 SVG —— 这里同时守住「没人偷偷引入图表库」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import StatsPanel from "../src/components/StatsPanel";
import type { NavigationClient } from "../src/API/client";
import type { OpsStats } from "../src/API/methods/audit";
import type { OpsStatsResponse } from "../src/API/responses";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function cleanup() {
    act(() => root?.unmount());
    if (host) host.remove();
    host = null;
    root = null;
}

const sample: OpsStats = {
    counts: { sites: 12, groups: 3, notes: 40, attachments: 7, attachmentBytes: 2048 * 1024 },
    auditDaily: Array.from({ length: 30 }, (_, i) => ({
        day: `2026-09-${String(12 + i).padStart(2, "0")}`,
        count: i === 29 ? 5 : i % 3,
    })),
    auditTopActions: [
        { action: "login", count: 20 },
        { action: "create-site", count: 4 },
    ],
    shareTop: [
        { kind: "group", title: "开发资源", views: 9 },
        { kind: "note", title: "读书笔记", views: 5 },
    ],
    health: {
        total: 3,
        deadCount: 1,
        deadLatest: [{ url: "https://dead.example", at: Date.UTC(2026, 9, 11) }],
    },
};

function makeClient(impl: () => Promise<OpsStatsResponse>): NavigationClient {
    return { getOpsStats: impl } as unknown as NavigationClient;
}

async function mount(client: NavigationClient) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
        root!.render(<StatsPanel client={client} />);
    });
    // 数据在 effect 里异步拉：轮询到出现「内容概览」或错误文案为止（CI 慢机友好）。
    const queryPanel = () => document.querySelector("[aria-label='运营看板']");
    for (let i = 0; i < 40; i++) {
        const text = queryPanel()?.textContent ?? "";
        if (text.includes("内容概览") || text.includes("仅站点所有者")) break;
        await new Promise(r => setTimeout(r, 25));
    }
    return queryPanel;
}

test("运营看板：四区块按数据渲染，柱状图 30 根柱", async () => {
    try {
        const queryPanel = await mount(makeClient(() => Promise.resolve({ success: true, stats: sample })));
        const panel = queryPanel();
        assert.ok(panel, "面板应渲染且带 aria-label");
        const text = panel!.textContent ?? "";
        assert.ok(text.includes("站点 12"), "内容概览应含站点计数");
        assert.ok(text.includes("附件 7（2.0 MB）"));
        assert.ok(text.includes("高频动作"));
        assert.ok(text.includes("login"));
        assert.ok(text.includes("分组 · 开发资源"), "分享 Top 应标注 kind 前缀");
        assert.ok(text.includes("笔记 · 读书笔记"));
        assert.ok(text.includes("疑似失效 1"));
        assert.ok(text.includes("https://dead.example"));
        const rects = panel!.querySelectorAll("svg rect");
        assert.equal(rects.length, 30, "30 天柱状图固定 30 根柱");
    } finally {
        cleanup();
    }
});

test("运营看板：接口失败显示错误文案；空数据显示占位", async () => {
    try {
        const queryPanel = await mount(makeClient(() => Promise.reject(new Error("仅站点所有者可以查看统计看板"))));
        const text = queryPanel()?.textContent ?? "";
        assert.ok(text.includes("仅站点所有者可以查看统计看板"), "错误要可见，不能白屏");
        assert.ok(!text.includes("站点 12"));

        cleanup();
        const queryPanel2 = await mount(makeClient(() =>
            Promise.resolve({
                success: true,
                stats: {
                    counts: { sites: 0, groups: 0, notes: 0, attachments: 0, attachmentBytes: 0 },
                    auditDaily: Array.from({ length: 30 }, (_, i) => ({ day: `d${i}`, count: 0 })),
                    auditTopActions: [],
                    shareTop: [],
                    health: { total: 0, deadCount: 0, deadLatest: [] },
                } satisfies OpsStats,
            })
        ));
        const text2 = queryPanel2()?.textContent ?? "";
        assert.ok(text2.includes("近 30 天没有审计记录"));
        assert.ok(text2.includes("暂无数据"));
        assert.ok(text2.includes("还没有产生浏览的分享"));
    } finally {
        cleanup();
    }
});

test("运营看板：有 RUM 样本时展示 P75，接口缺失时退回占位", async () => {
    // 这是老部署 /ops/rum 的形状（只有顶层聚合、没有 versions）：新看板要兼容，仍显示 P75（灰）
    const client = {
        getOpsStats: async () => ({ success: true, stats: sample }),
        request: async () => ({
            success: true,
            days: 7,
            samples: 5,
            lcp: { p50: 1200, p75: 2000, p95: 3000 },
            inp: { p50: 80, p75: 160, p95: 300 },
            cls: { p50: 0.02, p75: 0.06 },
            ttfb: { p50: 120, p75: 180 },
        }),
    } as unknown as NavigationClient;
    await mount(client);
    for (let i = 0; i < 40; i++) {
        const text = document.querySelector("[aria-label='运营看板']")?.textContent ?? "";
        if (text.includes("LCP P75 2000")) break;
        await new Promise(r => setTimeout(r, 25));
    }
    const text = document.querySelector("[aria-label='运营看板']")?.textContent ?? "";
    assert.equal(text.includes("真实用户性能（近 7 天"), true);
    assert.equal(text.includes("LCP P75 2000 ms"), true);
    assert.equal(text.includes("INP P75 160 ms"), true);
    assert.equal(text.includes("样本 5"), true);
    cleanup();
});

test("运营看板：RUM 新形状按版本分组，差档红标 + 告警，样本不足不下结论", async () => {
    const goodDist = (p75: number) => ({ p50: p75 - 10, p75, p95: p75 + 10 });
    const rumPayload = {
        success: true,
        days: 7,
        samples: 14,
        fcp: goodDist(900),
        lcp: goodDist(4500),
        inp: goodDist(120),
        cls: goodDist(0.05),
        ttfb: goodDist(200),
        thresholds: {
            fcp: { good: 1800, poor: 3000 },
            lcp: { good: 2500, poor: 4000 },
            inp: { good: 200, poor: 500 },
            cls: { good: 0.1, poor: 0.25 },
            ttfb: { good: 800, poor: 1800 },
        },
        minSamples: 5,
        versionCount: 3,
        versions: [
            {
                version: "v45.4.0+abc1234",
                samples: 7,
                fcp: goodDist(900),
                lcp: goodDist(4500),
                inp: goodDist(320),
                cls: goodDist(0.05),
                ttfb: goodDist(200),
                level: { fcp: "good", lcp: "poor", inp: "needs-improvement", cls: "good", ttfb: "good" },
                alert: true,
            },
            {
                version: "unknown",
                samples: 5,
                fcp: goodDist(900),
                lcp: goodDist(1800),
                inp: goodDist(100),
                cls: goodDist(0.02),
                ttfb: goodDist(150),
                level: { fcp: "good", lcp: "good", inp: "good", cls: "good", ttfb: "good" },
                alert: false,
            },
            {
                version: "v45.4.1+def5678",
                samples: 2,
                fcp: goodDist(900),
                lcp: goodDist(1900),
                inp: goodDist(100),
                cls: goodDist(0.02),
                ttfb: goodDist(150),
                level: { fcp: "unknown", lcp: "unknown", inp: "unknown", cls: "unknown", ttfb: "unknown" },
                alert: false,
            },
        ],
    };
    const client = {
        getOpsStats: async () => ({ success: true, stats: sample }),
        request: async () => rumPayload,
    } as unknown as NavigationClient;
    await mount(client);
    for (let i = 0; i < 40; i++) {
        const text = document.querySelector("[aria-label='运营看板']")?.textContent ?? "";
        if (text.includes("LCP P75 4500")) break;
        await new Promise(r => setTimeout(r, 25));
    }
    const panel = document.querySelector("[aria-label='运营看板']");
    const text = panel?.textContent ?? "";
    const rows = [...(panel?.querySelectorAll("[data-rum-version]") ?? [])];
    assert.equal(rows.length, 3, "按版本分 3 组");
    assert.deepEqual(
        rows.map(r => r.getAttribute("data-rum-version")),
        ["v45.4.0+abc1234", "unknown", "v45.4.1+def5678"],
        "版本行带 data-rum-version"
    );
    assert.ok(text.includes("LCP P75 4500 ms"), "差版本显示自己的 P75");
    assert.ok(text.includes("INP P75 320 ms"));
    assert.ok(text.includes("未知版本（旧样本）"), "unknown 组有中文说明");
    assert.equal(panel?.querySelectorAll("[data-rum-alert='true']").length, 1, "只有差版本亮告警标");
    assert.ok(text.includes("超过阈值"));
    // 阈值来自服务端同源配置（不再前端写死 2500/4000）
    assert.ok(text.includes("至少 5 个样本才判定"), "caption 写明最少样本门槛");
    // 截断提示：versionCount 3 > versions.length 3 → 不显示截断文案
    assert.ok(!text.includes("这里只列出样本最多的"));
    cleanup();
});
