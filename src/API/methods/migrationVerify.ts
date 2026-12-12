// src/API/methods/migrationVerify.ts
// 迁移后的结构自检（R-04：migrationImpl partial 化的第二块）。
//
// 只读 sqlite_master / pragma_table_info，不写版本号；与执行阶段分开后，
// 调用方仍通过 migrationImpl.verifySchema 使用，`this: NavigationAPI` 类型不变。
import type { NavigationAPI } from "../http";
import {
    REQUIRED_COLUMNS,
    REQUIRED_INDEXES,
    REQUIRED_TABLES,
    type SchemaVerification,
} from "./migrationSchema";

export const migrationVerifyMethods = {
    /**
     * 迁移后结构自检：只读，不写任何版本号。
     *
     * 判据刻意分两级：
     *   - 缺表 / 缺列 → `problems`，调用方必须拒绝推进 schema.version；
     *   - 缺索引 → `warnings`，只影响性能，不阻断启动。
     * 这样既能把「吞错迁移」挡在版本推进之前，又不会因为一条索引建不上把站点锁死。
     */
    verifySchema: async function (this: NavigationAPI, includeColumns = true): Promise<SchemaVerification> {
        const problems: string[] = [];
        const warnings: string[] = [];
        const rows = await this.db
            .prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','index')")
            .all<{ name: string; type: string }>();
        const existing = new Set((rows.results || []).map(row => row.name));
        // 有些测试替身 / 极简适配器不实现 sqlite_master，查询会安静地回空数组。
        // 这种情况下退回「逐表 SELECT 1 LIMIT 0」探测：真库缺表会抛 no such table，
        // 替身则会正常返回空结果 —— 既不让测试假红，也不放弃真库的检查。
        const introspectionAvailable = existing.size > 0;

        let checkedTables = 0;
        let checkedColumns = 0;

        if (introspectionAvailable) {
            for (const table of REQUIRED_TABLES) {
                checkedTables += 1;
                if (!existing.has(table)) problems.push(`缺表 ${table}`);
            }
            for (const index of REQUIRED_INDEXES) {
                if (!existing.has(index)) warnings.push(`缺索引 ${index}`);
            }
            if (includeColumns) {
                for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
                    // 表本身缺失已经报过，不再逐列重复报
                    if (!existing.has(table)) continue;
                    // 表名来自本文件的常量清单，不是用户输入；这里只做结构核对。
                    const info = await this.db
                        .prepare(`SELECT name FROM pragma_table_info('${table}')`)
                        .all<{ name: string }>();
                    const names = new Set((info.results || []).map(row => row.name));
                    for (const column of columns) {
                        checkedColumns += 1;
                        if (!names.has(column)) problems.push(`缺列 ${table}.${column}`);
                    }
                }
            }
        } else if (!includeColumns) {
            // 快路径（版本号已一致）只做一次 sqlite_master 查询。适配器不返回对象清单时
            // 宁可跳过，也不要在每次冷启动上排 30 多条探测查询 —— 那会把「快路径」
            // 变成慢路径。慢路径（刚跑完迁移）才值得逐表探测。
            warnings.push("快路径结构自检跳过：适配器未返回 sqlite_master");
        } else {
            warnings.push("结构自检退化为逐表探测（适配器未返回 sqlite_master）");
            for (const table of REQUIRED_TABLES) {
                checkedTables += 1;
                try {
                    await this.db.prepare(`SELECT 1 FROM "${table}" LIMIT 0`).all<unknown>();
                } catch {
                    problems.push(`缺表 ${table}`);
                }
            }
            if (includeColumns) {
                for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
                    for (const column of columns) {
                        checkedColumns += 1;
                        try {
                            await this.db
                                .prepare(`SELECT "${column}" FROM "${table}" LIMIT 0`)
                                .all<unknown>();
                        } catch {
                            problems.push(`缺列 ${table}.${column}`);
                        }
                    }
                }
            }
        }

        return {
            ok: problems.length === 0,
            problems,
            warnings,
            checkedTables,
            checkedIndexes: introspectionAvailable ? REQUIRED_INDEXES.length : 0,
            checkedColumns,
        };
    },
};
