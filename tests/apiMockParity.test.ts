// tests/apiMockParity.test.ts
// 「mock 与真机同源」的守卫（2026-10-22，3.3 第二批）。
//
// 3.3 的思路不是把 1500 行 mock 删掉，而是：**规则只准有一份实现**，两边都调它。
// 第一批做的是「文件夹防环」（folderRuleParity.test.ts），这批做了三处：
//
//   1. SQLite 时间格式 —— 原先 4 处手写、3 种写法（带毫秒 / 秒级）。
//      这些字符串是**拿来比较和排序的**（墓碑游标、审计 since），精度混进同一列，
//      同秒内的先后就分不出来，而且不会报错。
//   2. 前端错误归并 —— 真机版收集 paths（最多 3 条），mock 版压根没收集。
//      本地看着一切正常，其实少了一整列信息；source 的类型防御也不一致。
//   3. 笔记规则值 —— REVISION_KEEP_PER_NOTE mock 里原本硬编码 60（靠注释维系），
//      摘要截断一边 `>=` 一边 `>`，恰好等于上限时判断相反。
//
// 守卫钉两件事：规则真的只有一份（静态）+ 共享那份的行为对（行为）。
//
// ⚠️ 只断言字符串与数字：断言失败路径里不放 DOM 元素（node:assert 会 util.inspect 它）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { projectDir as findProjectDir } from "./helpers/notesSource";
import { sqlNow, sqlNowMs, toSqlTime, toSqlTimeLoose, sqlDay } from "../src/utils/sqlTime";
import { CLIENT_ERROR_MAX_PATHS, groupClientErrors } from "../src/utils/clientErrorGroups";
import {
    NOTE_LIST_MAX_LIMIT,
    NOTE_SUMMARY_CHARS,
    REVISION_KEEP_PER_NOTE,
    needsSummary,
    summarizeContent,
} from "../src/utils/noteLimits";
import { notesSnapshotFingerprint } from "../src/API/methods/notes/notesShared";

const here = dirname(fileURLToPath(import.meta.url));
const projectDir = () => findProjectDir(here);
const read = (rel: string) => readFileSync(resolve(projectDir(), rel), "utf8");

// ---------------- 静态：规则只有一份 ----------------

test("三处规则：两侧都 import 共享模块", () => {
    const pairs: Array<[string, string][]> = [
        [
            // R-04 拆分后，错误归并的演示实现搬到了 mock/ops.ts
            ["src/API/methods/audit.ts", "src/API/mock/ops.ts"],
            ["utils/clientErrorGroups", "groupClientErrors"],
        ],
        [
            // R-04 拆分后，笔记主体（分页/摘要/时间）搬到了 mock/notes.ts
            ["src/API/methods/notes/notesNote.ts", "src/API/mock/notes.ts"],
            ["utils/noteLimits", "needsSummary"],
        ],
        [
            ["src/API/methods/internals.ts", "src/API/mock/notes.ts"],
            ["utils/sqlTime", "sqlNow"],
        ],
    ];
    for (const [files, [mod, fn]] of pairs) {
        for (const f of files) {
            const src = read(f);
            assert.match(src, new RegExp(mod), `${f} 要引 ${mod}`);
            assert.match(src, new RegExp(fn), `${f} 要调 ${fn}`);
        }
    }
});

test("不再有内联手写的时间格式 / 硬编码的版本上限 / 自写的错误归并", () => {
    const mock = read("src/API/mock.ts");
    // R-04 后版本历史方法体在 notesOrg.ts、笔记主体在 notes.ts，守卫必须跟着搬
    const notesOrg = read("src/API/mock/notesOrg.ts");
    const mockNotes = read("src/API/mock/notes.ts");
    const notes = read("src/API/methods/notes.ts");
    // 反向验证：正则本身要能抓到旧写法（否则守卫是假的）
    assert.equal(/slice\(0, 19\)\.replace/.test("new Date().toISOString().slice(0, 19).replace"), true);
    assert.equal(/length > 200/.test("(x).length > 200"), true);

    assert.equal(/slice\(0, 19\)\.replace/.test(mock), false, "mock 主文件里不该再手写时间格式");
    assert.equal(/mine\.length - 60/.test(mock), false, "mock 主文件里不该再硬编码版本上限 60");
    assert.equal(/length > 200/.test(mock), false, "mock 主文件里不该再自己比 200");
    assert.match(notesOrg, /REVISION_KEEP_PER_NOTE/, "notesOrg.ts 必须用共享版本上限常量");
    assert.equal(/mine\.length - 60/.test(notesOrg), false, "notesOrg.ts 里不该再硬编码版本上限 60");
    assert.equal(/slice\(0, 19\)\.replace/.test(mockNotes), false, "mock/notes.ts 里不该再手写时间格式");
    assert.equal(/length > 200/.test(mockNotes), false, "mock/notes.ts 里不该再自己比 200");
    assert.equal(/slice\(0, 19\)\.replace/.test(notes), false, "notes 里不该再手写时间格式");
});

// ---------------- 行为：时间格式 ----------------

test("sqlNow 是 SQLite 的秒级形状，且与 CURRENT_TIMESTAMP 一致（UTC）", () => {
    const s = sqlNow();
    assert.match(s, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, `实际 ${s}`);
    const d = new Date("2026-10-22T10:45:33.987Z");
    assert.equal(toSqlTime(d), "2026-10-22 10:45:33", "毫秒要截掉");
    assert.equal(toSqlTime(d, true), "2026-10-22 10:45:33.987", "毫秒版要带三位");
});

test("墓碑用毫秒版：同一秒里连续产生两条也能分出先后", () => {
    const a = sqlNowMs();
    assert.match(a, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/, `实际 ${a}`);
    // 秒级会相等，毫秒级能比较 —— 这正是墓碑需要精度的那条理由
    const d1 = new Date("2026-10-22T10:45:33.100Z");
    const d2 = new Date("2026-10-22T10:45:33.900Z");
    assert.equal(toSqlTime(d1), toSqlTime(d2), "秒级分不出同一秒里的两条");
    assert.ok(toSqlTime(d1, true) < toSqlTime(d2, true), "毫秒级能分出先后");
});

test("toSqlTimeLoose：客户端传什么形状都收，进 SQL 前拉齐", () => {
    assert.equal(toSqlTimeLoose("2026-10-22T10:45:33Z"), "2026-10-22 10:45:33");
    assert.equal(toSqlTimeLoose("2026-10-22T10:45:33.123Z"), "2026-10-22 10:45:33");
    assert.equal(toSqlTimeLoose("2026-10-22 10:45:33"), "2026-10-22 10:45:33", "本来就对的不动");
    assert.equal(toSqlTimeLoose(""), "");
    assert.equal(sqlDay(new Date("2026-10-22T23:59:59Z")), "2026-10-22");
});

// ---------------- 行为：错误归并（paths 是分叉点） ----------------

test("错误归并：同一 source|message 折起来计数，最近时间取最大", () => {
    const groups = groupClientErrors([
        { detail: '{"source":"save-error","message":"失败"}', created_at: "2026-10-22 10:00:00" },
        { detail: '{"source":"save-error","message":"失败"}', created_at: "2026-10-22 11:00:00" },
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].count, 2);
    assert.equal(groups[0].lastAt, "2026-10-22 11:00:00", "取最近一次");
});

test("错误归并：paths 要被收集（mock 原先漏了这一列）", () => {
    const groups = groupClientErrors([
        { detail: '{"source":"s","message":"m","path":"/a"}', created_at: "2026-10-22 10:00:00" },
        { detail: '{"source":"s","message":"m","path":"/b"}', created_at: "2026-10-22 10:01:00" },
        { detail: '{"source":"s","message":"m","path":"/c"}', created_at: "2026-10-22 10:02:00" },
        { detail: '{"source":"s","message":"m","path":"/d"}', created_at: "2026-10-22 10:03:00" },
    ]);
    assert.deepEqual(groups[0].paths, ["/a", "/b", "/c"], "最多记 3 条，按出现顺序");
    assert.equal(groups[0].paths.length, CLIENT_ERROR_MAX_PATHS);
});

test("错误归并：非 JSON 的 detail 整条当消息，不抛", () => {
    const groups = groupClientErrors([{ detail: "裸文本错误", created_at: "2026-10-22 10:00:00" }]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].source, "unknown");
    assert.equal(groups[0].message, "裸文本错误");
});

test("错误归并：source 不是字符串时按 unknown（两侧原来不一致）", () => {
    const groups = groupClientErrors([{ detail: '{"source":123,"message":"m"}', created_at: "2026-10-22 10:00:00" }]);
    assert.equal(groups[0].source, "unknown", "数字不该被当成来源名");
});

test("错误归并：次数多的排前面", () => {
    const rows = [
        { detail: '{"source":"a","message":"x"}', created_at: "2026-10-22 10:00:00" },
        { detail: '{"source":"b","message":"y"}', created_at: "2026-10-22 11:00:00" },
        { detail: '{"source":"b","message":"y"}', created_at: "2026-10-22 11:01:00" },
    ];
    const groups = groupClientErrors(rows);
    assert.equal(groups[0].source, "b", "刷得多的先看到");
});

// ---------------- 行为：笔记规则值 ----------------

test("版本上限只有一份：且 mock 与真机用的是同一个常量", () => {
    // 2026-11 审计整改：由 60 降到 20（同等可用性下快照存储约降 60%+）
    assert.equal(REVISION_KEEP_PER_NOTE, 20);
    assert.equal(NOTE_SUMMARY_CHARS, 200);
});

test("摘要判定用 >=：恰好等于上限时也算被截断（mock 原先是 >）", () => {
    assert.equal(needsSummary("x".repeat(NOTE_SUMMARY_CHARS - 1)), false);
    assert.equal(needsSummary("x".repeat(NOTE_SUMMARY_CHARS)), true, "恰好等于上限要算截断");
    assert.equal(needsSummary("x".repeat(NOTE_SUMMARY_CHARS + 50)), true);
    assert.equal(needsSummary(null), false, "空/未定义不能抛");
    assert.equal(summarizeContent("y".repeat(500)).length, NOTE_SUMMARY_CHARS);
});

// ---------------- 备份范围：mock 与真实链路同一道关（2026-10-24） ----------------

test("备份范围：mock 的导出导入与真实链路共用 backupScope", () => {
    // 2026-10-24 之前 mock 的 exportData 是 {...mockConfigs} 全量吐、importData
    // 全量收 —— 演示模式下「敏感键不进备份」这条规则形同虚设，备份范围的改动
    // （AI 整组进备份、webdav 不进）在演示模式验证不到。现在两侧共用同一判定。
    // R-04 拆分后导出/导入搬到 mock/system.ts（状态以 configs 注入）
    const mock = read("src/API/mock/system.ts");
    assert.match(mock, /pickExportConfigs\(configs/, "mock 导出必须走 pickExportConfigs");
    assert.match(mock, /pickImportConfigEntries\(/, "mock 导入必须走 pickImportConfigEntries");
    // 真实链路两侧也都在用同一份（防将来某边又抄一份自己的）
    const scope = read("src/utils/backupScope.ts");
    assert.match(scope, /export function pickExportConfigs/);
    assert.match(scope, /export function pickImportConfigEntries/);
});

// ---------------- 2026-10-28 批次二：分页规则与轮询指纹 ----------------

test("分页规则只有一份：mock 与真机都 import NOTE_LIST_MAX_LIMIT，不许各写一个数", () => {
    const real = read("src/API/methods/notes/notesNote.ts");
    // R-04 拆分后分页逻辑在 mock/notes.ts
    const mock = read("src/API/mock/notes.ts");
    for (const [file, src] of [
        ["methods/notes/notesNote.ts", real],
        ["mock/notes.ts", mock],
    ] as const) {
        assert.match(src, /NOTE_LIST_MAX_LIMIT/, `${file} 要用共享的每页上限常量`);
        assert.match(src, /noteLimits/, `${file} 要从 utils/noteLimits 引，别自己写 500`);
    }
    assert.equal(NOTE_LIST_MAX_LIMIT, 500);
    // 反向验证：不许出现「自己写死一个 500 当上限」的写法
    assert.equal(/Math\.min\([^)]*,\s*500\s*\)/.test(real), false, "真机不该硬编码 500");
    assert.equal(/Math\.min\([^)]*,\s*500\s*\)/.test(mock), false, "mock 不该硬编码 500");
});

test("列表排序的 id 兜底列：mock 与真机必须一致（分页靠它定序）", () => {
    // 真机 SQL：ORDER BY pinned DESC, order_num, id
    // mock 原先只到 order_num —— 同 order_num 的两条在两边可能排出不同顺序，
    // 分页一旦顺序不确定就会重复/漏条目，而本地演示看不出来。
    const real = read("src/API/methods/notes/notesNote.ts");
    const mock = read("src/API/mock/notes.ts");
    assert.match(real, /ORDER BY pinned DESC, order_num, id/, "真机排序要保持 id 兜底（覆盖索引也照这个建的）");
    assert.match(mock, /\(a\.id \?\? 0\) - \(b\.id \?\? 0\)/, "mock 排序也要有 id 兜底");
});

test("轮询指纹只有一份实现：mock 与真机都调 notesSnapshotFingerprint", () => {
    const real = read("src/API/methods/notes/notesBackup.ts");
    const mock = read("src/API/mock/notes.ts");
    for (const [file, src] of [
        ["methods/notes/notesBackup.ts", real],
        ["mock/notes.ts", mock],
    ] as const) {
        assert.match(src, /notesSnapshotFingerprint/, `${file} 必须用共享的指纹实现`);
    }
    // 行为：同一份快照算出来的指纹一致，且是定长十六进制（能直接进日志/URL）
    const fp = notesSnapshotFingerprint(
        [{ id: 1, parent_id: null, name: "工作", order_num: 0, icon: null, color: null }],
        [{ id: 2, name: "待办", color: null }],
        { 7: [2] }
    );
    assert.match(fp, /^[0-9a-f]{8}$/);
});
