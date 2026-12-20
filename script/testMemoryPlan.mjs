// script/testMemoryPlan.mjs
// 单测 / 覆盖率运行时的内存计划（纯函数，不碰 fs / process 副作用）。
//
// 为什么单独抽出来：2026-12-20 用户明确要求「控制一下测试不要一直爆内存」。
// 本机反复 OOM 的两条根因都在运行器参数上，而参数散落在 unit-tests.mjs /
// coverage.mjs 里没法被单测钉住：
//   1. 本地默认并发 4 个 jsdom 进程，每个都加载一整套 React/MUI（实测最重的
//      notes.dom.test.tsx 单文件峰值 ~937MB），4 个叠在一起能把机器打爆；
//   2. 覆盖率模式给每个 bundle 内联 sourcemap **且带 sourcesContent**，一份
//      bundle 的临时覆盖率 JSON 能到 24MB（全量 523 个文件 1.5GB），c8 默认又把
//      所有临时文件一次性读进内存合并 → 用例全过之后在生成报告时 OOM。
//
// 所以这里集中三件事：
//   · 并发默认值：本地 2（CI 会显式设 NAVIHIVE_TEST_CONCURRENCY=6，不受影响）；
//   · 子进程堆上限：没显式设 NODE_OPTIONS 时默认 2048MB，给每个测试进程封顶；
//   · 覆盖率 sourcemap：linked + 不带 sourcesContent（c8 会按 sources 从磁盘读原文件）。
// 逻辑以本文件为准；类型声明见 script/testMemoryPlan.d.mts。

/** 本地默认并发（CI 显式设 6；本机不设时用 2，避免 4 个 jsdom 同时起） */
export const DEFAULT_TEST_CONCURRENCY = 2;
export const MIN_TEST_CONCURRENCY = 1;
export const MAX_TEST_CONCURRENCY = 8;

/** 测试子进程默认堆上限（MB）；可用 NAVIHIVE_TEST_HEAP_MB 覆盖 */
export const DEFAULT_TEST_HEAP_MB = 2048;
export const MIN_TEST_HEAP_MB = 512;
export const MAX_TEST_HEAP_MB = 8192;

/** 读 NAVIHIVE_TEST_CONCURRENCY；非法 / 越界回默认值（不静默接受 0 或 999） */
export function resolveTestConcurrency(env = process.env) {
    const n = Number(env?.NAVIHIVE_TEST_CONCURRENCY);
    if (Number.isInteger(n) && n >= MIN_TEST_CONCURRENCY && n <= MAX_TEST_CONCURRENCY) return n;
    return DEFAULT_TEST_CONCURRENCY;
}

/** 读 NAVIHIVE_TEST_HEAP_MB；非法 / 越界回默认值 */
export function resolveTestHeapMb(env = process.env) {
    const n = Number(env?.NAVIHIVE_TEST_HEAP_MB);
    if (Number.isInteger(n) && n >= MIN_TEST_HEAP_MB && n <= MAX_TEST_HEAP_MB) return n;
    return DEFAULT_TEST_HEAP_MB;
}

/** NODE_OPTIONS 里是否已经显式给了堆上限（给了就不覆盖用户的选择） */
export function hasExplicitHeapLimit(env = process.env) {
    return /--max-old-space-size(?:=|\s|$)/.test(String(env?.NODE_OPTIONS || ""));
}

/** 传给 node --test 子进程的参数（仅堆上限；并发由 --test-concurrency 单独传） */
export function testChildNodeArgs(env = process.env) {
    const args = [];
    if (!hasExplicitHeapLimit(env)) args.push(`--max-old-space-size=${resolveTestHeapMb(env)}`);
    return args;
}

/**
 * 覆盖率模式下的 esbuild sourcemap 选项。
 *
 * 不能用 `sourcemap: "inline"` + 默认 sourcesContent：那会把每个 bundle 引入的
 * 全部模块源码（最大的一份 12MB）重复塞进每条 coverage 临时文件，V8 的
 * source-map-cache 随之膨胀到 GB 级。linked 会写 `//# sourceMappingURL=xxx.mjs.map`
 * 注释（c8 靠它重映射），sourcesContent:false 则让 v8-to-istanbul 按 sources
 * 从磁盘读原文件 —— 实测单文件临时数据 3.55MB → 1.44MB，覆盖率结果一致。
 */
export function coverageSourcemapOptions() {
    return { sourcemap: "linked", sourcesContent: false };
}

/** 传给 c8 的防 OOM 参数：逐文件增量合并，不把全部临时 JSON 一次读进内存 */
export const C8_MERGE_ARGS = ["--merge-async"];
