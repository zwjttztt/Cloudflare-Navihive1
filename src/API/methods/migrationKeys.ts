// src/API/methods/migrationKeys.ts
// 迁移记账用的 configs 键名（R-04：从 migration.ts 抽出，供版本模块共享，避免循环依赖）。
/** 版本号存在 configs 里的键名 */
export const SCHEMA_VERSION_KEY = "schema.version";
/**
 * 「最低兼容读者」：迁移成功后由**当前代码**写入自己的 MIGRATION_VERSION。
 * 回滚到旧镜像时，旧代码读到比自己高的 minReader → 503，而不是拿旧结构去读新库。
 * 审计 P2-12（2026-12-02）。
 */
export const SCHEMA_MIN_READER_KEY = "schema.minReader";
/** 「已执行过的迁移步骤」集合存在 configs 里的键名（值是 JSON 字符串数组） */
export const MIGRATION_STEPS_KEY = "schema.steps";
