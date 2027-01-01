// tests/fatalErrors.test.ts
// 自托管进程级异常兜底（server/fatalErrors.ts + server/entry.ts 接线）。
//
// 2027-01-01 阶段 0：入口原来只处理 SIGINT/SIGTERM，没有 uncaughtException /
// unhandledRejection —— Node 22 默认会直接终止进程，只留一截裸栈，且带令牌的
// URL/错误消息会原样落日志。这里钉住「记录并脱敏 → 只触发一次 → 受控退出」。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    describeFatalError,
    installFatalErrorHandlers,
    type FatalErrorKind,
} from "../server/fatalErrors";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function projectDir(): string {
    let dir = HERE;
    for (let i = 0; i < 6; i++) {
        try {
            readFileSync(path.join(dir, "package.json"), "utf8");
            return dir;
        } catch {
            dir = path.dirname(dir);
        }
    }
    throw new Error("找不到项目根目录");
}

class FakeProcess {
    listeners = new Map<string, Array<(reason: unknown) => void>>();

    on(event: FatalErrorKind, listener: (reason: unknown) => void): void {
        const list = this.listeners.get(event) ?? [];
        list.push(listener);
        this.listeners.set(event, list);
    }

    emit(event: FatalErrorKind, reason: unknown): void {
        for (const listener of this.listeners.get(event) ?? []) listener(reason);
    }
}

test("describeFatalError：Error 取栈，字符串原样，其它对象安全序列化", () => {
    const err = new Error("boom");
    const text = describeFatalError(err);
    assert.match(text, /Error: boom/);
    assert.match(text, /fatalErrors/);

    assert.equal(describeFatalError("纯文本错误"), "纯文本错误");
    assert.equal(describeFatalError({ code: 500, msg: "对象错误" }), '{"code":500,"msg":"对象错误"}');
    assert.equal(describeFatalError(undefined), "undefined");

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.equal(describeFatalError(cyclic), "[object Object]");
});

test("describeFatalError：凭据脱敏、去控制字符、超长截断", () => {
    const raw =
        "GET https://api.example.com/cb?token=super-secret-value failed " +
        "Authorization: Bearer abcdefgh12345678 password=hunter2 " +
        "jwt=eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOjF9.signature-part\r\n\u0007\u001b[31m";
    const text = describeFatalError(raw);
    assert.ok(!text.includes("super-secret-value"), "URL 查询串必须被去掉");
    assert.ok(!text.includes("abcdefgh12345678"), "Bearer 令牌必须被脱敏");
    assert.ok(!text.includes("hunter2"), "password= 值必须被脱敏");
    assert.ok(!text.includes("eyJhbGciOiJIUzI1NiJ9."), "JWT 必须被脱敏");
    assert.ok(!text.includes("\u0007") && !text.includes("\u001b"), "控制字符必须去掉");
    assert.ok(text.includes("\n"), "换行保留，栈才可读");

    const huge = describeFatalError("x".repeat(10_000));
    assert.equal(huge.length, 4001, "超过 4KB 要截断并带省略号");
    assert.ok(huge.endsWith("…"));
});

test("installFatalErrorHandlers：首条异常触发一次，后续同类/异类都忽略", () => {
    const target = new FakeProcess();
    const calls: Array<{ kind: FatalErrorKind; detail: string }> = [];
    const state = installFatalErrorHandlers(target, (kind, detail) => {
        calls.push({ kind, detail });
    });
    assert.equal(state.triggered, false);

    target.emit("unhandledRejection", new Error("第一次拒绝"));
    target.emit("uncaughtException", new Error("第二次异常"));
    target.emit("unhandledRejection", "第三次");

    assert.equal(calls.length, 1, "只允许触发一次，避免关停过程中递归");
    assert.equal(state.triggered, true);
    assert.equal(calls[0]!.kind, "unhandledRejection");
    assert.match(calls[0]!.detail, /第一次拒绝/);

    // 换一个目标验证 uncaughtException 路径同样生效
    const target2 = new FakeProcess();
    const calls2: FatalErrorKind[] = [];
    installFatalErrorHandlers(target2, kind => {
        calls2.push(kind);
    });
    target2.emit("uncaughtException", new Error("未捕获"));
    assert.deepEqual(calls2, ["uncaughtException"]);
});

test("installFatalErrorHandlers：onFatal 自己抛错也不会向外传播", () => {
    const target = new FakeProcess();
    installFatalErrorHandlers(target, () => {
        throw new Error("兜底回调也炸了");
    });
    assert.doesNotThrow(() => target.emit("uncaughtException", new Error("原始异常")));
});

test("接线守卫：entry.ts 真的安装了两个兜底并走受控收尾", () => {
    const src = readFileSync(path.join(projectDir(), "server", "entry.ts"), "utf8");
    assert.match(src, /import\s+\{\s*installFatalErrorHandlers\s*\}\s+from\s+"\.\/fatalErrors"/);
    assert.match(src, /installFatalErrorHandlers\(process,/);
    assert.match(src, /beginShutdown\(1,\s*`捕获到未处理异常/);
    assert.match(src, /for \(const signal of \["SIGINT", "SIGTERM"\] as const\)/);
    assert.match(src, /process\.on\(signal,\s*\(\)\s*=>\s*beginShutdown\(0,/);
});
