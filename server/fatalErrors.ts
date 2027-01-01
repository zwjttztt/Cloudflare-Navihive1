// server/fatalErrors.ts
// 自托管进程的「最后一道兜底」：把未捕获异常 / 未处理的 Promise 拒绝变成
// 一条带上下文的日志 + 一次受控退出，而不是让 Node 默认把栈打到 stderr 后直接消失。
//
// 为什么单独成文件：server/entry.ts 一 import 就会建库、监听端口、注册定时器，
// 单测不能直接引它；把「事件 → 描述 → 只触发一次」这段纯逻辑放这里才能在假事件源上验证。
//
// 两条硬约束：
//   1. **绝不吞错**：记录后必须退出（exit code 1），由容器重启策略拉起；
//      进程留在「半死不活、定时任务/连接状态不可信」的状态比退出更危险。
//   2. **只触发一次**：关停过程中再次抛错（例如关库失败）不能递归进入 onFatal；
//      同时 onFatal 自己抛错也不能变成新的未捕获异常，否则会无限循环。
//
// 文案先经 shared/redact 抹掉 Bearer / JWT / URL query 等凭据，再截断到 4KB，
// 避免一个超大响应体对象或带令牌的 URL 把启动日志刷爆、或把凭据写进日志。

import { redactSecrets } from "../shared/redact";

export type FatalErrorKind = "uncaughtException" | "unhandledRejection";

/** 只需要 `on` 的最小事件源接口，Node 的 process 与单测里的假对象都满足 */
export interface FatalErrorTarget {
    on(event: FatalErrorKind, listener: (reason: unknown) => void): unknown;
}

/**
 * 把任意抛出值变成可读的一行/多行文本：
 * - Error → 优先 stack（含 message），没有 stack 再退回 name: message；
 * - 字符串 → 原样；
 * - 其它（对象/数字/undefined）→ 安全 JSON 字符串化，循环引用等失败再退回 String()。
 * 之后脱敏、去掉控制字符（保留换行与制表符，栈才看得清）、截断。
 */
export function describeFatalError(reason: unknown): string {
    let raw: string;
    if (reason instanceof Error) {
        raw = reason.stack || `${reason.name}: ${reason.message}`;
    } else if (typeof reason === "string") {
        raw = reason;
    } else {
        try {
            raw = JSON.stringify(reason) ?? String(reason);
        } catch {
            raw = String(reason);
        }
    }
    const redacted = redactSecrets(raw);
    let safe = "";
    for (const ch of redacted) {
        const code = ch.codePointAt(0) ?? 0;
        // 保留 \n \r \t，其余 C0 控制字符与 DEL 全部丢弃（防日志伪造行）
        if (code >= 0x20 || code === 0x0a || code === 0x0d || code === 0x09) safe += ch;
        if (code === 0x7f) continue;
    }
    return safe.length > 4000 ? `${safe.slice(0, 4000)}…` : safe;
}

/**
 * 在事件源上注册 uncaughtException / unhandledRejection。
 *
 * 返回一个可手动调用的「是否已触发」查询仅用于测试，不需要在生产里使用。
 * 第一次事件会调用 `onFatal(kind, detail)`；之后的事件静默忽略。
 */
export function installFatalErrorHandlers(
    target: FatalErrorTarget,
    onFatal: (kind: FatalErrorKind, detail: string) => void
): { readonly triggered: boolean } {
    let handled = false;
    const state = {
        get triggered() {
            return handled;
        },
    };
    const makeHandler = (kind: FatalErrorKind) => (reason: unknown) => {
        if (handled) return;
        handled = true;
        let detail: string;
        try {
            detail = describeFatalError(reason);
        } catch {
            detail = "(无法描述的错误对象)";
        }
        try {
            onFatal(kind, detail);
        } catch {
            // 兜底回调自己失败时不能再抛：外面已经处于未捕获异常路径，
            // 再抛会触发第二次 uncaughtException（虽然 handled 会拦住，但会让日志噪声更多）
        }
    };
    target.on("uncaughtException", makeHandler("uncaughtException"));
    target.on("unhandledRejection", makeHandler("unhandledRejection"));
    return state;
}
