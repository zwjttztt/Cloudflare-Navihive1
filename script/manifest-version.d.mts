// script/manifest-version.d.mts
// manifest-version.mjs 的类型声明（约定同 script/bump-version-lib.d.mts）。
// 实现是 .mjs：vite.config.ts 与 tests/manifestVersion.test.ts 都要 import 它，
// 没有这份声明的话 strict 模式下 tsc 报 TS7016（implicit any）。逻辑与注释以 .mjs 为准。

/**
 * 给 manifest 的每个 icon.src 追加（或就地替换）`?v=<version>` 查询参数。
 * 没有 icons 字段 / 版本号为空 / 非法项原样返回。
 */
export declare function versionManifestIcons(jsonText: string, version: string): string;
