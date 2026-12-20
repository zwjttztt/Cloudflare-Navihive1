// tests/virtualWindow.test.ts
// 虚拟化的区间计算。虚拟列表翻车的方式很固定：滚到底多渲染一行空白、
// 滚到顶算出负数下标、行高 0 时整窗 NaN —— 全是边界，全都不碰 DOM 就能验。

import test from "node:test";
import assert from "node:assert/strict";
import {
    VIRTUALIZE_THRESHOLD,
    columnsForView,
    computeRowWindow,
    computeWindow,
    shouldVirtualize,
} from "../src/utils/virtualWindow";

test("空列表与脏行高：整窗空，不抛 NaN", () => {
    const empty = computeWindow({ count: 0, rowHeight: 40, scrollTop: 0, viewportHeight: 600 });
    assert.deepEqual(empty, { start: 0, end: 0, padTop: 0, totalHeight: 0 });
    // 行高 0 是「调用方还没量到高度」：此时算区间毫无意义，退化成空窗
    const zero = computeWindow({ count: 100, rowHeight: 0, scrollTop: 0, viewportHeight: 600 });
    assert.equal(zero.end, 0);
    assert.equal(Number.isNaN(zero.padTop), false);
});

test("顶部：从 0 开始，padTop 为 0", () => {
    const w = computeWindow({ count: 100, rowHeight: 40, scrollTop: 0, viewportHeight: 600 });
    assert.equal(w.start, 0);
    assert.equal(w.padTop, 0);
    assert.equal(w.totalHeight, 4000);
    // 视口 600 / 行高 40 = 15 行，加 overscan 4 → end = 19
    assert.equal(w.end, 19);
});

test("中间：start/end 随滚动前移，padTop 撑出被跳过的高度", () => {
    const w = computeWindow({ count: 100, rowHeight: 40, scrollTop: 800, viewportHeight: 600 });
    assert.equal(w.start, 16); // 800/40=20，减 overscan 4
    assert.equal(w.padTop, 640); // 16 * 40
    assert.ok(w.end > w.start);
});

test("底部：end 不超过总数（多渲染一行空白就是可见 bug）", () => {
    const w = computeWindow({ count: 100, rowHeight: 40, scrollTop: 99999, viewportHeight: 600 });
    assert.equal(w.end, 100, "end 不能超过 count");
    assert.ok(w.start < 100);
    assert.equal(w.totalHeight, 4000);
});

test("负滚动与脏 count 都被夹到安全值", () => {
    const w = computeWindow({ count: 10, rowHeight: 40, scrollTop: -500, viewportHeight: 600 });
    assert.equal(w.start, 0);
    assert.equal(w.padTop, 0);
    const w2 = computeWindow({ count: -5, rowHeight: 40, scrollTop: 0, viewportHeight: 600 });
    assert.equal(w2.end, 0);
});

test("渲染条数有上限：不会因为滚到哪里就多渲染一堆", () => {
    const a = computeWindow({ count: 1000, rowHeight: 40, scrollTop: 0, viewportHeight: 600 });
    const mid1 = computeWindow({ count: 1000, rowHeight: 40, scrollTop: 20000, viewportHeight: 600 });
    const mid2 = computeWindow({ count: 1000, rowHeight: 40, scrollTop: 30000, viewportHeight: 600 });
    const b = computeWindow({ count: 1000, rowHeight: 40, scrollTop: 99999, viewportHeight: 600 });
    const rendered = (w: typeof a) => w.end - w.start;
    const cap = Math.ceil(600 / 40) + 4 * 2; // visible + 2*overscan
    for (const [name, w] of Object.entries({ a, mid1, mid2, b })) {
        assert.ok(rendered(w) <= cap, `${name} 渲染了 ${rendered(w)} 行，超过上限 ${cap}`);
    }
    // 远离两端时条数恒定（顶部 / 底部会少几个 overscan，那是应该的）
    assert.equal(rendered(mid1), rendered(mid2), "中间位置渲染条数该恒定");
    assert.ok(rendered(a) < cap, "顶部贴着边，该少渲染几个 overscan");
});

test("阈值：小列表不虚拟化（保持 DOM 结构与滚动行为原样）", () => {
    assert.equal(shouldVirtualize(VIRTUALIZE_THRESHOLD - 1), false);
    assert.equal(shouldVirtualize(VIRTUALIZE_THRESHOLD), true);
    assert.equal(shouldVirtualize(1000), true);
});

// ---------------- 行 / 列换算（站点卡片网格，2026-12-20） ----------------

test("列数按视口断点算，与 GroupCard 的列宽百分比一一对应", () => {
    // card：xs 50%→2、sm 33.33%→3、md/lg/xl 20%→5
    assert.equal(columnsForView("card", 599), 2);
    assert.equal(columnsForView("card", 600), 3);
    assert.equal(columnsForView("card", 899), 3);
    assert.equal(columnsForView("card", 900), 5);
    assert.equal(columnsForView("card", 1200), 5);
    assert.equal(columnsForView("card", 1920), 5);
    // wall：33.33%→3、25%→4、16.66%→6、12.5%→8、10%→10
    assert.equal(columnsForView("wall", 400), 3);
    assert.equal(columnsForView("wall", 600), 4);
    assert.equal(columnsForView("wall", 900), 6);
    assert.equal(columnsForView("wall", 1200), 8);
    assert.equal(columnsForView("wall", 1536), 10);
    // list：恒定 1 列
    assert.equal(columnsForView("list", 320), 1);
    assert.equal(columnsForView("list", 2560), 1);
    // 脏输入不抛：视口 0 / 负数 / NaN 都按最小档算
    assert.equal(columnsForView("card", 0), 2);
    assert.equal(columnsForView("card", -100), 2);
    assert.equal(columnsForView("card", Number.NaN), 2);
});

test("条目 → 行 → 窗口：首屏窗口从头开始，索引区间与上下占位对得上", () => {
    // 205 张卡、5 列 → 41 行；行高 120、视口 800 → visible=ceil(800/120)=7，overscan 4
    const w = computeRowWindow({
        count: 205,
        cols: 5,
        rowHeight: 120,
        scrollTop: 0,
        viewportHeight: 800,
        overscan: 4,
    });
    assert.equal(w.rows, 41, "ceil(205/5) = 41 行（最后一行不满）");
    assert.equal(w.cols, 5);
    assert.equal(w.start, 0);
    assert.equal(w.end, 11, "7 可见行 + 4 行 overscan");
    assert.equal(w.firstIndex, 0);
    assert.equal(w.lastIndex, 55, "11 行 × 5 列");
    assert.equal(w.padTop, 0);
    assert.equal(w.totalHeight, 41 * 120, "总高度按整行算");
    assert.equal(w.padBottom, (41 - 11) * 120, "下方被跳过的 30 行撑出占位");
    // padTop + 渲染行高的合计 + padBottom 必须等于总高度（滚动条不跳）
    assert.equal(
        w.padTop + (w.end - w.start) * 120 + w.padBottom,
        w.totalHeight
    );
});

test("滚动到中间：窗口随 scrollTop 前移，上下占位同步", () => {
    const w = computeRowWindow({
        count: 205,
        cols: 5,
        rowHeight: 120,
        scrollTop: 2400, // 2400/120 = 20 行
        viewportHeight: 800,
        overscan: 4,
    });
    assert.equal(w.start, 16, "20 - overscan 4");
    assert.equal(w.end, 31, "20 + 7 + 4");
    assert.equal(w.firstIndex, 80, "16 行 × 5 列");
    assert.equal(w.lastIndex, 155, "31 行 × 5 列");
    assert.equal(w.padTop, 16 * 120);
    assert.equal(w.padBottom, (41 - 31) * 120);
});

test("滚到底：end 夹到总行数，最后一项一定落在窗口里，padBottom 归零", () => {
    const w = computeRowWindow({
        count: 205,
        cols: 5,
        rowHeight: 120,
        scrollTop: 999999,
        viewportHeight: 800,
        overscan: 4,
    });
    assert.equal(w.end, 41, "不能超过总行数（多渲染一行空白就是可见 bug）");
    assert.equal(w.lastIndex, 205, "最后一张卡必须被渲染（索引 204 在 [firstIndex, 205) 里）");
    assert.ok(w.lastIndex > 204);
    assert.ok(w.firstIndex <= 204);
    assert.equal(w.padBottom, 0);
    // 末行不满 5 张：区间终点仍夹在 count
    const lastRowStart = 40 * 5;
    assert.ok(w.firstIndex <= lastRowStart);
});

test("行高未量到（0）与脏输入：不抛 NaN，窗口为空交回调用方回退", () => {
    const zero = computeRowWindow({
        count: 205,
        cols: 5,
        rowHeight: 0,
        scrollTop: 0,
        viewportHeight: 800,
    });
    assert.equal(zero.rows, 41, "行数仍然算得出来");
    assert.equal(zero.start, 0);
    assert.equal(zero.end, 0, "没行高就没有窗口（调用方走回退）");
    assert.equal(zero.firstIndex, 0);
    assert.equal(zero.lastIndex, 0);
    assert.equal(zero.padTop, 0);
    assert.equal(zero.padBottom, 0);
    assert.equal(Number.isNaN(zero.totalHeight), false);

    // 脏 cols / count：按至少 1 列、0 条目处理
    const dirty = computeRowWindow({
        count: 0,
        cols: 0,
        rowHeight: 120,
        scrollTop: 0,
        viewportHeight: 800,
    });
    assert.equal(dirty.cols, 1);
    assert.equal(dirty.rows, 0);
    assert.equal(dirty.end, 0);

    const negative = computeRowWindow({
        count: 10,
        cols: Number.NaN,
        rowHeight: 120,
        scrollTop: -500,
        viewportHeight: 800,
    });
    assert.equal(negative.cols, 1);
    assert.equal(negative.rows, 10);
    assert.equal(negative.start, 0, "负滚动按 0 算");
    assert.equal(negative.firstIndex, 0);
});

test("resize 语义：列数变多 → 行数变少，同一个总高度（行高不变时）", () => {
    const wide = computeRowWindow({
        count: 205,
        cols: columnsForView("card", 1300), // 5 列
        rowHeight: 120,
        scrollTop: 0,
        viewportHeight: 800,
        overscan: 4,
    });
    const narrow = computeRowWindow({
        count: 205,
        cols: columnsForView("card", 700), // 3 列
        rowHeight: 120,
        scrollTop: 0,
        viewportHeight: 800,
        overscan: 4,
    });
    assert.equal(wide.cols, 5);
    assert.equal(narrow.cols, 3);
    assert.equal(wide.rows, 41);
    assert.equal(narrow.rows, 69, "ceil(205/3) = 69");
    assert.ok(narrow.totalHeight > wide.totalHeight, "同样行高下列少 → 行多 → 总高度更高");
    assert.equal(narrow.lastIndex, 11 * 3, "窄屏一屏装得下的卡更少");
});
