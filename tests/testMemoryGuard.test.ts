// tests/testMemoryGuard.test.ts
// 测试内存计划的守卫（2026-12-20 用户要求「控制一下测试不要一直爆内存」）。
//
// 本机反复 OOM 的三条根因，每条都要有可执行的判据钉住：
//   1. 单测并发默认 4 → 4 个 jsdom 各背一套 React/MUI（notes.dom 单文件峰值 ~937MB）；
//   2. 覆盖率 sourcemap inline + sourcesContent → 每条临时文件重复带 12MB 源码，
//      全量 1.5GB，c8 同步合并时 OOM（用例全过之后才挂）；
//   3. c8 默认同步读全部临时文件 → 换 --merge-async 逐文件增量合并。
// 纯函数在 script/testMemoryPlan.mjs，这里表驱动 + 对运行器/覆盖率脚本做静态钉住。

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readSrcFile } from "./helpers/source";
import {
    resolveTestConcurrency,
    resolveTestHeapMb,
    hasExplicitHeapLimit,
    testChildNodeArgs,
    coverageSourcemapOptions,
    C8_MERGE_ARGS,
    DEFAULT_TEST_CONCURRENCY,
    DEFAULT_TEST_HEAP_MB,
    MIN_TEST_CONCURRENCY,
    MAX_TEST_CONCURRENCY,
    MIN_TEST_HEAP_MB,
    MAX_TEST_HEAP_MB,
} from "../script/testMemoryPlan.mjs";

test("并发解析：不设 → 本地默认 2；合法值原样；非法/越界/小数回默认", () => {
    assert.equal(resolveTestConcurrency({}), DEFAULT_TEST_CONCURRENCY);
    assert.equal(DEFAULT_TEST_CONCURRENCY, 2, "本地默认必须是 2（4 个 jsdom 会把机器打爆）");
    assert.equal(resolveTestConcurrency({ NAVIHIVE_TEST_CONCURRENCY: "6" }), 6, "CI 的 6 必须原样生效");
    assert.equal(resolveTestConcurrency({ NAVIHIVE_TEST_CONCURRENCY: "1" }), MIN_TEST_CONCURRENCY);
    assert.equal(resolveTestConcurrency({ NAVIHIVE_TEST_CONCURRENCY: "0" }), DEFAULT_TEST_CONCURRENCY);
    assert.equal(resolveTestConcurrency({ NAVIHIVE_TEST_CONCURRENCY: "9" }), DEFAULT_TEST_CONCURRENCY);
    assert.equal(resolveTestConcurrency({ NAVIHIVE_TEST_CONCURRENCY: "2.5" }), DEFAULT_TEST_CONCURRENCY);
    assert.equal(resolveTestConcurrency({ NAVIHIVE_TEST_CONCURRENCY: "abc" }), DEFAULT_TEST_CONCURRENCY);
    assert.equal(MAX_TEST_CONCURRENCY, 8);
});

test("堆上限解析：默认 2048MB；NAVIHIVE_TEST_HEAP_MB 合法值生效；越界/非法回默认", () => {
    assert.equal(resolveTestHeapMb({}), DEFAULT_TEST_HEAP_MB);
    assert.equal(DEFAULT_TEST_HEAP_MB, 2048);
    assert.equal(resolveTestHeapMb({ NAVIHIVE_TEST_HEAP_MB: "1024" }), 1024);
    assert.equal(resolveTestHeapMb({ NAVIHIVE_TEST_HEAP_MB: "512" }), MIN_TEST_HEAP_MB);
    assert.equal(resolveTestHeapMb({ NAVIHIVE_TEST_HEAP_MB: "999999" }), DEFAULT_TEST_HEAP_MB);
    assert.equal(resolveTestHeapMb({ NAVIHIVE_TEST_HEAP_MB: "x" }), DEFAULT_TEST_HEAP_MB);
    assert.equal(resolveTestHeapMb({ NAVIHIVE_TEST_HEAP_MB: "256" }), DEFAULT_TEST_HEAP_MB);
    assert.equal(MAX_TEST_HEAP_MB, 8192);
});

test("子进程参数：没显式堆上限才补 --max-old-space-size；用户设了不覆盖", () => {
    assert.deepEqual(testChildNodeArgs({}), [`--max-old-space-size=${DEFAULT_TEST_HEAP_MB}`]);
    assert.deepEqual(
        testChildNodeArgs({ NAVIHIVE_TEST_HEAP_MB: "1024" }),
        ["--max-old-space-size=1024"]
    );
    // 用户显式设了 NODE_OPTIONS 堆上限 → 尊重用户，不追加（NODE_OPTIONS 优先级更高）
    const withLimit = { NODE_OPTIONS: "--max-old-space-size=4096" };
    assert.equal(hasExplicitHeapLimit(withLimit), true);
    assert.deepEqual(testChildNodeArgs(withLimit), []);
    // 写法变体也要认：空格分隔、前面还有别的参数
    assert.equal(hasExplicitHeapLimit({ NODE_OPTIONS: "--max-old-space-size 3072" }), true);
    assert.equal(hasExplicitHeapLimit({ NODE_OPTIONS: "--trace-warnings --max-old-space-size=3072" }), true);
    // 没有堆上限时即使 NODE_OPTIONS 有别的参数也要补
    assert.deepEqual(
        testChildNodeArgs({ NODE_OPTIONS: "--trace-warnings" }),
        [`--max-old-space-size=${DEFAULT_TEST_HEAP_MB}`]
    );
});

test("覆盖率 sourcemap：linked + 不带 sourcesContent（不再 inline 重复 12MB 源码）", () => {
    const opts = coverageSourcemapOptions();
    assert.equal(opts.sourcemap, "linked", "必须 linked：inline 会把整套源码重复进每条临时文件");
    assert.equal(opts.sourcesContent, false, "必须关 sourcesContent：c8 按 sources 从磁盘读");
    assert.deepEqual(C8_MERGE_ARGS, ["--merge-async"], "c8 必须逐文件增量合并，防生成报告阶段 OOM");
});

// 剥注释：先剥行注释再剥块注释（顺序与其它守卫一致）。
// 注意：本文件注释里不要出现块注释的结束符字面量 —— 会把上面的注释提前截断。
function stripComments(src: string): string {
    return src
        .split("\n")
        .map(line => {
            const at = line.indexOf("//");
            return at === -1 ? line : line.slice(0, at);
        })
        .join("\n")
        .replace(/\/\*[\s\S]*?\*\//g, "");
}

test("单测运行器接上了内存计划（静态守卫：删掉任一处都会红）", () => {
    const src = readSrcFile(path.join("script", "unit-tests.mjs"));
    const code = stripComments(src);
    assert.match(code, /resolveTestConcurrency\(process\.env\)/, "并发必须走统一解析（不能再写死 4）");
    assert.match(code, /testChildNodeArgs\(process\.env\)/, "子进程必须带默认堆上限参数");
    assert.match(code, /coverageSourcemapOptions\(\)/, "覆盖率 sourcemap 必须走统一选项");
    assert.doesNotMatch(code, /sourcemap:\s*"inline"/, "不许再退回 inline sourcemap（OOM 根因）");
    // spawn 是 spawn 不是 fork：参数只能放 args 里（execArgv 会被忽略）
    assert.doesNotMatch(code, /execArgv\s*:/, "spawn 不认 execArgv，堆上限必须放 args");
});

test("覆盖率脚本传了 --merge-async（静态守卫）", () => {
    const src = readSrcFile(path.join("script", "coverage.mjs"));
    const code = stripComments(src);
    assert.match(code, /\.\.\.C8_MERGE_ARGS/, "c8Args 必须带 C8_MERGE_ARGS");
    assert.match(code, /NAVIHIVE_COVERAGE:\s*"1"/, "覆盖率模式仍要打开 sourcemap 保留产物");
});
