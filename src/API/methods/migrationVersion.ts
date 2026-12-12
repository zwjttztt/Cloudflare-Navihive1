// src/API/methods/migrationVersion.ts
// 结构版本 / 最低读者 / 已执行步骤的读写（R-04：migrationImpl partial 化的第一块）。
//
// 这些方法只碰 configs 表，不参与建表/补列/搬数据；独立成 partial 后，
// migration.ts 用 spread 合并回 migrationImpl，`this: NavigationAPI` 的类型不变。
import type { NavigationAPI } from "../http";
import { logger } from "../../../shared/logger";
import { MIGRATION_STEPS_KEY, SCHEMA_MIN_READER_KEY, SCHEMA_VERSION_KEY } from "./migrationKeys";

export const migrationVersionMethods = {
    readSchemaMinReader: async function (this: NavigationAPI): Promise<string | null> {
        try {
            const row = await this.db
                .prepare("SELECT value FROM configs WHERE key = ?")
                .bind(SCHEMA_MIN_READER_KEY)
                .first<{ value: string }>();
            return typeof row?.value === "string" && row.value ? row.value : null;
        } catch {
            return null;
        }
    },
    writeSchemaMinReader: async function (this: NavigationAPI, version: string): Promise<void> {
        try {
            await this.db
                .prepare(
                    `INSERT INTO configs (key, value, updated_at)
                     VALUES (?, ?, CURRENT_TIMESTAMP)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
                )
                .bind(SCHEMA_MIN_READER_KEY, version)
                .run();
        } catch (error) {
            logger.error("写入最低读者版本失败:", { err: error, component: "migration" })
        }
    },
    /** 读结构版本号；读不到返回 null */
    readSchemaVersion: async function (this: NavigationAPI ): Promise<string | null> {
        try {
            const row = await this.db
                .prepare("SELECT value FROM configs WHERE key = ?")
                .bind(SCHEMA_VERSION_KEY)
                .first<{ value: string }>();
            return typeof row?.value === "string" && row.value ? row.value : null;
        } catch {
            return null;
        }
    },

    /** 写结构版本号。写不进去不影响功能，只是下次冷启动要多跑一次迁移 */
    writeSchemaVersion: async function (this: NavigationAPI, version: string): Promise<void> {
        try {
            await this.db
                .prepare(
                    `INSERT INTO configs (key, value, updated_at)
                     VALUES (?, ?, CURRENT_TIMESTAMP)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
                )
                .bind(SCHEMA_VERSION_KEY, version)
                .run();
        } catch (error) {
            logger.error("写入结构版本号失败（下次冷启动会重跑一次迁移）:", { err: error, component: "migration" })
        }
    },
    /**
     * 读「已执行过的迁移步骤」集合。
     *
     * 存在 configs 的 `schema.steps` 里（一个 JSON 字符串数组）。复用现成的 configs 表
     * 而不是新建一张表：这张表早就在备份 / 导出里了，多一个键没有额外代价；
     * 而新建一张表本身又会引出「快路径会不会把它跳过去」这个新风险。
     *
     * 读不到 / JSON 坏了 / 类型不对，一律按**空集合**处理：宁可把跑过的步骤再跑一遍
     * （每一步自身都是幂等的），也不能因为一条脏记录就把该补的列永久跳过。
     */
    readMigrationSteps: async function (this: NavigationAPI ): Promise<string[]> {
        try {
            const row = await this.db
                .prepare("SELECT value FROM configs WHERE key = ?")
                .bind(MIGRATION_STEPS_KEY)
                .first<{ value: string }>();
            if (typeof row?.value !== "string" || !row.value) return [];
            const parsed: unknown = JSON.parse(row.value);
            if (!Array.isArray(parsed)) return [];
            return parsed.filter((id): id is string => typeof id === "string");
        } catch {
            return [];
        }
    },

    /** 写回「已执行过的迁移步骤」集合（整份覆盖）。写不进去只是下次多跑几步，不影响功能 */
    writeMigrationSteps: async function (this: NavigationAPI, ids: string[]): Promise<void> {
        try {
            await this.db
                .prepare(
                    `INSERT INTO configs (key, value, updated_at)
                     VALUES (?, ?, CURRENT_TIMESTAMP)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
                )
                .bind(MIGRATION_STEPS_KEY, JSON.stringify(ids))
                .run();
        } catch (error) {
            logger.error("写入迁移步骤集合失败（下次冷启动会重跑这几步）:", { err: error, component: "migration" })
        }
    },
};
