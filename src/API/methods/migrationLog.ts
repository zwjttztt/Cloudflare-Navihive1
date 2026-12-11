// src/API/methods/migrationLog.ts
// 迁移运行日志（R-04 拆巨型文件：从 migration.ts 抽出）。
//
// 为什么单独一块：日志的读写是**纯副作用边界**（configs 一列 JSON、环形裁剪、
// 失败只 warn），与迁移步骤的 DDL/DML 无关。它的失败不能让迁移失败，这条约束
// 值得一个文件单独兜住。
import type { NavigationAPI } from "../http";
import { logger } from "../../../shared/logger";

/**
 * 迁移运行日志存在 configs 里的键名（D3，值是 JSON 数组，最近 50 条环形）。
 *
 * 为什么不新建表：`schema.version` / `schema.steps` 已经在做「跑到哪了」的记账，
 * 缺的只是「这一步花了多久、为什么没过」。新建表反而会引出「快路径会不会把它跳过去」
 * 这个新风险（本文件里那几段注释反复记的就是这类坑）。
 *
 * ⚠️ 只记**步骤 id / 成败 / 起止时刻 / 耗时 / 一句原因**：不记堆栈、不记绑定值 ——
 * 这条记录会跟着 configs 一起进备份文件，安全模块的失败细节不该往外走。
 */
export const MIGRATION_LOG_KEY = "schema.log";
/** 日志环形缓冲保留多少条（够看最近几轮冷启动就够，configs 单值不该无限增长） */
export const MIGRATION_LOG_KEEP = 50;
/** 每条失败原因的最大长度：一句可读的原因，不要整段噪声 */
export const MIGRATION_LOG_ERROR_MAX = 200;

/** 一条迁移运行记录 */
export interface MigrationLogEntry {
    /** 稳定步骤 id（与 MIGRATION_STEPS 里的 id 一致） */
    step: string;
    /** 这一步成功了吗 */
    ok: boolean;
    /** 开始时刻（毫秒时间戳） */
    at: number;
    /** 耗时（毫秒），成功的步骤也是有用的信号 */
    ms: number;
    /** 失败原因（截断到 200 字符，不含堆栈与绑定值） */
    err?: string;
}

/**
 * 把异常压成一句可读的原因：**不含堆栈、不含绑定值**。
 * 日志会落进 configs（跟着备份走），所以只留「哪一步、为什么」。
 */
export function describeMigrationError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/\s+/g, " ").trim().slice(0, MIGRATION_LOG_ERROR_MAX);
}

/**
 * 幂等 DDL 的「已经存在」类错误：只有这一种可以安全忽略。
 * 其它错误（磁盘满、只读库、语法错、列类型冲突）必须往上抛，
 * 否则 runMigrations 会把「没建成」当成「跑成功了」。
 */
export function isAlreadyExistsError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /already exists|duplicate column name/i.test(message);
}

/** 读迁移日志；读不到 / JSON 坏了 / 形状不对一律当空数组（日志坏了不该影响迁移） */
export async function readMigrationLog(api: NavigationAPI): Promise<MigrationLogEntry[]> {
    try {
        const row = await api.db
            .prepare("SELECT value FROM configs WHERE key = ?")
            .bind(MIGRATION_LOG_KEY)
            .first<{ value: string }>();
        if (typeof row?.value !== "string" || !row.value) return [];
        const parsed: unknown = JSON.parse(row.value);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((entry): entry is MigrationLogEntry => {
            if (!entry || typeof entry !== "object") return false;
            const candidate = entry as Partial<MigrationLogEntry>;
            return typeof candidate.step === "string" && typeof candidate.ok === "boolean";
        });
    } catch {
        return [];
    }
}

/**
 * 追加一段迁移日志。
 *
 * ⚠️ **写失败只 warn，绝不让迁移因此失败**：日志是诊断用的，不能变成新的故障点
 * （这一步跑在「结构已尽力补齐」之后，此时再抛错等于把一次成功迁移判成失败）。
 */
export async function appendMigrationLog(api: NavigationAPI, entries: MigrationLogEntry[]): Promise<void> {
    if (entries.length === 0) return;
    try {
        const existing = await readMigrationLog(api);
        const merged = [...existing, ...entries].slice(-MIGRATION_LOG_KEEP);
        await api.db
            .prepare(
                `INSERT INTO configs (key, value, updated_at)
                 VALUES (?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
            )
            .bind(MIGRATION_LOG_KEY, JSON.stringify(merged))
            .run();
    } catch (error) {
        logger.warn("写入迁移日志失败（不影响迁移结果）:", { err: error, component: "migration" });
    }
}
