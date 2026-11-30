// src/utils/cronErrorNotice.ts
// cron 失败留痕的读取与类型（39.3.2 从 backupScope.ts 挪出来）。
//
// 为什么要单独一个叶子模块：`useCronErrorNotice` 必须留在首屏（启动后就要提示一次
// "自动备份失败了"），而 `useBackupController` 已经搬进「打开设置才挂载」的懒块。
// 两边共用同一个 pick 实现，不能各写一份 —— 判定漂移的后果是「设置里说失败了，
// 启动却不提示」这类互相打架。这个模块只有 JSON 解析，没有备份导出的重依赖。

/** 最近一次定时任务失败留痕 */
export interface CronError {
    task: string;
    message: string;
    at?: string;
}

/**
 * 取最近一次定时任务（每周自动备份 / 死链巡检）的失败留痕。
 * 坏 JSON 当作没有留痕（不能让一条脏配置把启动提示搞崩）。
 */
export function pickCronError(
    configs: Record<string, string>,
    prefix: string,
    tasks: string[] = ["backup", "linkSweep"]
): CronError | null {
    for (const task of tasks) {
        const raw = configs[`${prefix}.${task}`];
        if (!raw) continue;
        try {
            const parsed = JSON.parse(raw) as {
                task?: string;
                message?: string;
                at?: string;
            };
            if (parsed && typeof parsed.message === "string" && parsed.message) {
                return { task: parsed.task || task, message: parsed.message, at: parsed.at };
            }
        } catch {
            // 坏 JSON 当作没有留痕
        }
    }
    return null;
}
