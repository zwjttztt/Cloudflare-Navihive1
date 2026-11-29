// tests/auditBatch2026_11_29.test.ts
// 2026-11-29 审查批次（A1/A2/B2/C1）的回归用例。
//
// 四条都不是「新功能」，是「原来就会静默错的地方补一道闸」：
//   A1 `visits[siteId].days` 只增不删 → 保留窗口裁剪 + 「窗口必须覆盖热力图」的联动断言
//   A2 统计面板的 exists / nameOf 从线性扫描改成索引查表 → 反向守卫（不许写回扫全表）
//   B2 失败清单「重试」不再复用 opId → 否则 24 小时内重放同一份失败响应
//   C1 `sanitizeIconUrl` 改白名单口径 → 剥控制字符、data: 只放行图片形态
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
    VISIT_DAYS_KEEP,
    bumpVisitDay,
    dayKey,
    pruneVisitDays,
    pruneVisits,
    type VisitStat,
} from "../src/context/uiPrefsStore";
import { sanitizeIconUrl } from "../src/API/http";
import {
    clearFailedMutations,
    enqueueMutation,
    failedMutations,
    flushOfflineQueue,
    retryFailedMutation,
    setAccountUid,
    takeAll,
    type MutationApi,
} from "../src/API/offlineQueue";
import { projectDir } from "./helpers/notesSource";

const DAY_MS = 86_400_000;

/** 每个用例前清掉模块级单例队列与失败清单，账号回匿名 */
const reset = () => {
    setAccountUid(null);
    takeAll();
    clearFailedMutations();
};

/** 构造 n 天前的日期键 */
function daysAgoKey(n: number, now = Date.now()): string {
    return dayKey(now - n * DAY_MS);
}

// ================= A1：days 保留窗口 =================

test("A1：pruneVisitDays 丢掉窗口外的键，窗口内的原样保留", () => {
    const now = Date.now();
    const days: Record<string, number> = {
        [daysAgoKey(1, now)]: 3,
        [daysAgoKey(VISIT_DAYS_KEEP - 1, now)]: 2, // 窗口最后一格，必须留
        [daysAgoKey(VISIT_DAYS_KEEP + 30, now)]: 9, // 早就出窗了
        [daysAgoKey(400, now)]: 5,
    };
    const pruned = pruneVisitDays(days, now);
    assert.equal(pruned[daysAgoKey(1, now)], 3);
    assert.equal(pruned[daysAgoKey(VISIT_DAYS_KEEP - 1, now)], 2);
    assert.equal(pruned[daysAgoKey(VISIT_DAYS_KEEP + 30, now)], undefined);
    assert.equal(pruned[daysAgoKey(400, now)], undefined);
    assert.equal(Object.keys(pruned).length, 2);
});

test("A1：没有过期键时返回同一个引用（recordVisit 在热路径上，不该白造对象）", () => {
    const now = Date.now();
    const days: Record<string, number> = { [daysAgoKey(0, now)]: 1 };
    assert.equal(pruneVisitDays(days, now), days);
    // undefined / 空对象也要能安全进来
    assert.deepEqual(pruneVisitDays(undefined, now), {});
});

test("A1：bumpVisitDay 先裁再累加，且不会把今天的计数弄丢", () => {
    const now = Date.now();
    const today = dayKey(now);
    const days = { [today]: 4, [daysAgoKey(500, now)]: 7 };
    const next = bumpVisitDay(days, now);
    assert.equal(next[today], 5);
    assert.equal(next[daysAgoKey(500, now)], undefined, "500 天前的键必须被裁掉");
    // 原对象不能被改写（调用方还在用它拼下一份 visits）
    assert.equal(days[today], 4);
});

test("A1：pruneVisits 按站点逐个裁剪；全都没变时返回原引用", () => {
    const now = Date.now();
    const today = dayKey(now);
    const visits: Record<string, VisitStat> = {
        "1": { count: 10, last: now, days: { [today]: 2 } },
        "2": { count: 3, last: now, days: { [today]: 1, [daysAgoKey(999, now)]: 8 } },
    };
    const pruned = pruneVisits(visits, now);
    assert.equal(pruned["1"], visits["1"], "干净的那份保持原引用");
    assert.notEqual(pruned["2"], visits["2"], "脏的那份要换新对象");
    assert.equal(pruned["2"].days?.[daysAgoKey(999, now)], undefined);
    assert.equal(pruned["2"].count, 3, "count 不受 days 裁剪影响");

    const clean: Record<string, VisitStat> = { "3": { count: 1, last: now, days: { [today]: 1 } } };
    assert.equal(pruneVisits(clean, now), clean);
});

test("A1：保留窗口必须覆盖访问热力图（否则热力图会凭空缺格）", () => {
    // 热力图的窗口是 VisitsPanel 里的 `WEEKS * 7` 天。这里直接读源码取那个常量，
    // 而不是在测试里再抄一个 8 —— 抄一份就又成了一个会漂的数字。
    const src = readFileSync(join(projectDir(), "src/components/VisitsPanel.tsx"), "utf8");
    const weeks = /const WEEKS = (\d+);/.exec(src);
    assert.ok(weeks, "VisitsPanel.tsx 里找不到 `const WEEKS = N;`，守卫需要更新锚点");
    const heatmapDays = Number(weeks[1]) * 7;
    assert.ok(
        VISIT_DAYS_KEEP > heatmapDays,
        `VISIT_DAYS_KEEP(${VISIT_DAYS_KEEP}) 必须大于热力图窗口(${heatmapDays} 天)，` +
            "否则热力图最后几列永远是空的"
    );
});

// ================= A2：exists / nameOf 不再线性扫全表 =================

test("A2：统计面板的 exists / nameOf 走索引，不再回退到 groups.some(g => g.sites.some(…))", () => {
    const src = readFileSync(join(projectDir(), "src/components/navCenterDialogProps.ts"), "utf8");
    // 反向守卫：这两种写法都是 O(分组 × 站点)，而 exists 是**每个访问条目调一次**。
    assert.equal(
        /groups\.some\(\s*g\s*=>\s*g\.sites\.some\(/.test(src),
        false,
        "exists 又变回线性扫描了：应查 siteIndex（见 A2 的注释）"
    );
    assert.equal(
        /for \(const group of groups\) \{\s*const hit = group\.sites\.find\(/.test(src),
        false,
        "nameOf 又变回逐组 find 了：应查 siteIndex"
    );
    assert.match(src, /const siteIndex = new Map</, "找不到 siteIndex 索引的构造");
});

// ================= B2：人工重试换新 opId =================

test("B2：retryFailedMutation 生成新的 opId（复用会让 24h 内重试变成重放）", async () => {
    reset();
    // 先造一条真的失败项：flushOfflineQueue 遇到 4xx 会把它移进失败清单
    const api: MutationApi = {
        setConfig: async () => {
            throw Object.assign(new Error("bad request"), { status: 400 });
        },
    };
    enqueueMutation("setConfig", ["k", "v"]);
    await flushOfflineQueue(api);

    const failed = failedMutations();
    assert.equal(failed.length, 1, "前置：确实进了失败清单");
    const oldOpId = failed[0].opId;
    assert.ok(oldOpId, "前置：失败项带 opId");

    assert.equal(retryFailedMutation(oldOpId), true, "重试应当把它放回队列");
    const queue = takeAll();
    assert.equal(queue.length, 1);
    assert.notEqual(
        queue[0].opId,
        oldOpId,
        "重试必须换新 opId，否则服务端认得出这个键、直接把上次那份失败响应当成结果回放"
    );
    assert.ok((queue[0].opId ?? "").length >= 8, "新 opId 要是合法的幂等键形态");
    assert.equal(queue[0].attempts, 0, "重试要重新计数");
});

// ================= C1：sanitizeIconUrl 白名单口径 =================

test("C1：sanitizeIconUrl 剥控制字符后判定（前缀黑名单挡不住 java\\nscript:）", () => {
    assert.equal(sanitizeIconUrl("java\nscript:alert(1)"), "");
    assert.equal(sanitizeIconUrl("java\tscript:alert(1)"), "");
    assert.equal(sanitizeIconUrl(" JavaScript:alert(1)"), "");
});

test("C1：data: 只放行图片形态（正向白名单），非图片一律丢", () => {
    assert.equal(sanitizeIconUrl("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
    assert.equal(sanitizeIconUrl("data:image/svg+xml;base64,AAAA"), "data:image/svg+xml;base64,AAAA");
    assert.equal(sanitizeIconUrl("data:image/webp,AAA"), "data:image/webp,AAA");
    assert.equal(sanitizeIconUrl("data:text/html,<script>alert(1)</script>"), "");
    assert.equal(sanitizeIconUrl("data:text/plain,hello"), "");
    assert.equal(sanitizeIconUrl("data:application/javascript,alert(1)"), "");
});

test("C1：无协议的相对路径 / 裸域名原样保留，有协议的交给站点链接同一套白名单", () => {
    assert.equal(sanitizeIconUrl("/api/icon?site=1"), "/api/icon?site=1");
    assert.equal(sanitizeIconUrl("icons/a.png"), "icons/a.png", "手写的相对路径不能被补成 https://icons/a.png");
    assert.equal(sanitizeIconUrl("https://cdn.com/a.png"), "https://cdn.com/a.png");
    assert.equal(sanitizeIconUrl("http://cdn.com/a.png"), "http://cdn.com/a.png");
    assert.equal(sanitizeIconUrl("ftp://cdn.com/a.png"), "", "http(s) 之外一律拒");
    assert.equal(sanitizeIconUrl("file:///etc/passwd"), "");
    assert.equal(sanitizeIconUrl("vbscript:msgbox"), "");
    assert.equal(sanitizeIconUrl(""), "");
});
