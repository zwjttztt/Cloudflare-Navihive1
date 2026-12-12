// src/API/methods/migrationIndexSteps.ts
// 建索引 + 用户/会话补列的迁移步骤（R-04：migrationImpl partial 化的第三块）。
//
// 这些步骤都幂等、失败可忽略（索引只影响性能、补列并发时已存在也正常）；
// 与调度/日志分开后，仍通过 migrationImpl.createIndexes 等方法暴露。
import type { NavigationAPI } from "../http";
import { logger } from "../../../shared/logger";
import { INDEX_STATEMENTS } from "./internals";

export const migrationIndexStepMethods = {
    /**
     * 建索引。索引纯粹是性能优化，任何一条失败都不该让站点起不来，
     * 所以整批失败就退回逐条、逐条再失败就只记日志继续。
     */
    createIndexes: async function (this: NavigationAPI ): Promise<void> {
        const statements = INDEX_STATEMENTS;
        try {
            await this.db.batch(statements.map(sql => this.db.prepare(sql)));
        } catch (error) {
            logger.error("批量建索引失败，回退逐条执行:", { err: error, component: "migration" })
            for (const sql of statements) {
                try {
                    await this.db.exec(sql);
                } catch (indexError) {
                    // 索引缺失只是查询变慢，不影响功能，不阻断启动
                    logger.error("创建索引失败（已忽略）:", { err: indexError, extra: [sql], component: "migration" })
                }
            }
        }
    },

    /**
     * users 表补列（幂等）：token_version。
     *
     * 令牌版本原本是全站一份（configs.auth.tokenVersion），于是「任一账号改密 / 密钥恢复 /
     * 注销」都会把所有人的会话一起踢掉 —— 多账号上线后这就成了互相干扰。
     * 改成每个账号一份后，A 改密只作废 A 的令牌；没有账号上下文时（老令牌、单管理员
     * configs 凭据）仍然走全站那份，行为不变。
     */
    migrateAccountSecurityColumns: async function (this: NavigationAPI ): Promise<void> {
        const wanted: { name: string; type: string }[] = [
            { name: "token_version", type: "INTEGER NOT NULL DEFAULT 0" },
        ];
        for (const column of wanted) {
            if (await this.hasColumn("users", column.name)) continue;
            try {
                await this.db.exec(`ALTER TABLE users ADD COLUMN ${column.name} ${column.type}`);
            } catch {
                // 并发迁移时列可能已存在，忽略
            }
        }
    },

    /**
     * users 表补列（幂等，按列是否已经存在决定发不发 ALTER）：
     *   last_active_at —— 最后活跃时间（秒），「记住我」静默恢复也会刷新；
     *   status         —— active / disabled，停用的账号登录会被拒但数据保留；
     *   disabledAt     —— 被停用的时间，清除倒计时的锚点。
     */
    /**
     * user_sessions 补 device_id 列（2026-10-22，幂等）。
     *
     * 为什么必须补列：判「是不是同一台设备」从归一化 UA 改成客户端持久设备 ID。
     * 老库里没有这一列，SELECT 会直接报错（不是返回 NULL），所以必须先 ALTER。
     * 版本号已 +1，快路径（版本相等就跳过）会失效一次，补完即恢复。
     */
    migrateSessionDeviceColumn: async function (this: NavigationAPI ): Promise<void> {
        if (await this.hasColumn("user_sessions", "device_id")) return;
        try {
            await this.db.exec("ALTER TABLE user_sessions ADD COLUMN device_id TEXT");
        } catch {
            // 并发迁移时列可能已存在，忽略
        }
    },

    migrateInactiveColumns: async function (this: NavigationAPI ): Promise<void> {
        const wanted: { name: string; type: string }[] = [
            { name: "last_active_at", type: "INTEGER" },
            { name: "status", type: "TEXT NOT NULL DEFAULT 'active'" },
            { name: "disabled_at", type: "INTEGER" },
        ];
        for (const column of wanted) {
            if (await this.hasColumn("users", column.name)) continue;
            try {
                await this.db.exec(`ALTER TABLE users ADD COLUMN ${column.name} ${column.type}`);
            } catch {
                // 并发迁移时列可能已存在，忽略
            }
        }
    },
};
