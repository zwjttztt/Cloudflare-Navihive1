// script/testMemoryPlan.d.mts
// testMemoryPlan.mjs 的类型声明（tests/testMemoryGuard.test.ts 用 TS import 它）。

export declare const DEFAULT_TEST_CONCURRENCY: number;
export declare const MIN_TEST_CONCURRENCY: number;
export declare const MAX_TEST_CONCURRENCY: number;

export declare const DEFAULT_TEST_HEAP_MB: number;
export declare const MIN_TEST_HEAP_MB: number;
export declare const MAX_TEST_HEAP_MB: number;

export interface MemoryEnv {
    NAVIHIVE_TEST_CONCURRENCY?: string;
    NAVIHIVE_TEST_HEAP_MB?: string;
    NODE_OPTIONS?: string;
}

export declare function resolveTestConcurrency(env?: MemoryEnv): number;
export declare function resolveTestHeapMb(env?: MemoryEnv): number;
export declare function hasExplicitHeapLimit(env?: MemoryEnv): boolean;
export declare function testChildNodeArgs(env?: MemoryEnv): string[];
export declare function coverageSourcemapOptions(): {
    sourcemap: "linked";
    sourcesContent: false;
};
export declare const C8_MERGE_ARGS: string[];
