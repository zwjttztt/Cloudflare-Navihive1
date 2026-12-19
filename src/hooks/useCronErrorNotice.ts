// src/hooks/useCronErrorNotice.ts
// 启动后提示一次「定时任务没跑成功」（39.3.2）。
//
// 从 useBackupController 里抽出来的**唯一一段必须常驻的副作用**：cron 失败发生在
// 后台（每周自动备份 / 死链巡检），用户不打开设置也该知道；而备份控制器本体
// 已经搬进打开设置才挂载的懒块。拆开之后首屏只承担这个小 hook，
// 导数据 / 加解密 / 网盘写入那十几 KB 跟着面板一起懒加载。
import { useEffect, useMemo, useRef } from "react";
import { CRON_LAST_ERROR_KEY } from "../API/configKeys";
import { pickCronError } from "../utils/cronErrorNotice";
import { cronErrorDismissed, dismissCronError } from "../utils/cronErrorDismiss";
import type { NotifyFn } from "../context/NotifyContext";

export function useCronErrorNotice(
    configs: Record<string, string>,
    notify: NotifyFn
): void {
    const cronError = useMemo(
        () => pickCronError(configs, CRON_LAST_ERROR_KEY),
        [configs]
    );
    const notifiedRef = useRef<string>("");

    useEffect(() => {
        if (!cronError) return;
        if (notifiedRef.current === cronError.message) return;
        // 「忽略一周」生效期内不弹：用户明确说知道了的消息别再骚扰。
        if (cronErrorDismissed(cronError.message)) return;
        notifiedRef.current = cronError.message;
        // 三个任务的名字都要列全：notesBackup 之前落进 else 分支被标成「死链巡检」
        const taskLabel =
            cronError.task === "backup"
                ? "每周自动备份"
                : cronError.task === "notesBackup"
                  ? "记事本自动备份"
                  : "死链巡检";
        notify(
            `${taskLabel}未成功：${cronError.message}`,
            "error",
            8000,
            { label: "忽略一周", onClick: () => dismissCronError(cronError.message) }
        );
    }, [cronError, notify]);
}
