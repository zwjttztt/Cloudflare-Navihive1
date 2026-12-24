// script/ai-fault-preload.mjs
// 只给 script/ai-fault-e2e.mjs 用的测试预加载：把 AI 出站请求换成可控的**故障**响应。
//
// 与 script/auth-flows-preload.mjs 同一套路（那个负责成功路径），差别只在：
//   · 这里按请求体里的 `model` 决定行为，所以测试脚本不用重启进程，只改配置里的
//     `ai.textModel` / `ai.embedModel` 就能切换故障档位；
//   · 每次拦截都往 NAVIHIVE_AI_FAULT_LOG 追加一行，测试脚本据此数「上游真的被打了几次」，
//     用来证明「默认关一个字节都不发」「非超时不重试」「超时恰好重试一次」。
//
// 仍然不绕过产品代码的出站校验：请求先经 safeFetch（hostname 白名单 / SSRF 复核），
// 到注入的 undici fetch 才被这里接住。只在测试 spawn 的自托管子进程里生效。

import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.NAVIHIVE_E2E_ROOT || process.cwd();
const PKG_JSON = path.join(ROOT, "package.json");
const requireFromRoot = createRequire(PKG_JSON);
const AI_BASE = (process.env.NAVIHIVE_AI_MOCK_BASE || "https://1.1.1.1/v1").replace(/\/+$/, "");
const LOG_FILE = process.env.NAVIHIVE_AI_FAULT_LOG || path.join(HERE, "..", ".ai-fault-e2e.log");

function urlOf(input) {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    if (input && typeof input.url === "string") return input.url;
    return "";
}

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });
}

function appendLog(entry) {
    try {
        fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n", "utf8");
    } catch {
        // 日志写不进去不影响请求行为
    }
}

/** 一直挂到调用方的 AbortSignal 超时（模拟模型服务不响应） */
function hangUntilAborted(init) {
    return new Promise((_, reject) => {
        const signal = init && init.signal;
        const abort = () => {
            reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
        };
        if (!signal) return; // 没有 signal 就真挂着，直到进程被杀
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
    });
}

globalThis.__NAVIHIVE_AI_FAULT_FETCH__ = async (input, init) => {
    const url = urlOf(input);
    if (!(url === AI_BASE || url.startsWith(AI_BASE + "/"))) return null;
    let payload = {};
    try {
        payload = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
    } catch {
        // 非 JSON 体按空对象处理
    }
    const isEmbed = url.endsWith("/embeddings");
    const model = typeof payload.model === "string" ? payload.model : "";
    appendLog({ url, isEmbed, model });
    let mode = model;
    if (!mode.startsWith("mock-")) {
        // 未指定档位（如 ai/test 探针的默认模型）一律按正常响应
        mode = "mock-ok";
    }

    if (mode === "mock-hang") return await hangUntilAborted(init);
    if (mode === "mock-net-throw") throw new TypeError("fetch failed (fault injection)");
    if (mode === "mock-http-500") {
        return new Response("upstream internal error (fault injection)", {
            status: 500,
            headers: { "content-type": "text/plain" },
        });
    }
    if (mode === "mock-http-401") {
        return new Response("invalid api key (fault injection)", {
            status: 401,
            headers: { "content-type": "text/plain" },
        });
    }
    if (mode === "mock-http-410") {
        return new Response(
            JSON.stringify({ errors: [{ message: "AiError: Model has been deprecated (fault injection)" }] }),
            { status: 410, headers: { "content-type": "application/json" } }
        );
    }
    if (mode === "mock-bad-json") {
        return new Response("<html><body>not json (fault injection)</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
        });
    }
    if (mode === "mock-empty") {
        if (isEmbed) return jsonResponse({ data: [] });
        return jsonResponse({ choices: [{ index: 0, message: { role: "assistant", content: "   " } }] });
    }

    // mock-ok：正常响应（文本给可解析的补全 JSON，嵌入给等长向量）
    if (isEmbed) {
        const inputs = Array.isArray(payload.input) ? payload.input : [payload.input ?? ""];
        return jsonResponse({
            object: "list",
            data: inputs.map((_, index) => ({ object: "embedding", index, embedding: [0.1, 0.2, 0.3] })),
        });
    }
    return jsonResponse({
        id: "chatcmpl-ai-fault",
        object: "chat.completion",
        choices: [
            {
                index: 0,
                message: {
                    role: "assistant",
                    content: JSON.stringify({
                        name: "正常路径补全",
                        description: "mock 上游正常时的补全结果",
                        tags: [],
                    }),
                },
                finish_reason: "stop",
            },
        ],
    });
};

const handle = globalThis.__NAVIHIVE_AI_FAULT_FETCH__;

// ---- 第 2 层：全局 fetch 包装（兜底路径）----
const realGlobalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const handled = await handle(input, init);
    if (handled) return handled;
    return realGlobalFetch(input, init);
};

// ---- 第 1 层：让 `import("undici")` 拿到包装后的模块 ----
let realUndiciPath = "";
try {
    realUndiciPath = requireFromRoot.resolve("undici");
} catch {
    // 解析不到就只剩全局 fetch 包装
}

const MOCK_SPECIFIER = "navihive-ai-fault-undici";

if (realUndiciPath && typeof registerHooks === "function") {
    try {
        registerHooks({
            resolve(specifier, context, nextResolve) {
                if (specifier === "undici") return { url: MOCK_SPECIFIER, shortCircuit: true };
                return nextResolve(specifier, context);
            },
            load(url, context, nextLoad) {
                if (url !== MOCK_SPECIFIER) return nextLoad(url, context);
                const source = [
                    'import { createRequire } from "node:module";',
                    `const require = createRequire(${JSON.stringify(PKG_JSON)});`,
                    `const real = require(${JSON.stringify(realUndiciPath)});`,
                    "const handle = globalThis.__NAVIHIVE_AI_FAULT_FETCH__;",
                    "export const Agent = real.Agent;",
                    "export const fetch = async (input, init) => {",
                    "    const handled = handle ? await handle(input, init) : null;",
                    "    if (handled) return handled;",
                    "    return real.fetch(input, init);",
                    "};",
                    "export default { Agent, fetch };",
                ].join("\n");
                return { format: "module", source, shortCircuit: true };
            },
        });
    } catch {
        const undici = requireFromRoot("undici");
        const realFetch = undici.fetch;
        undici.fetch = async (input, init) => {
            const handled = await handle(input, init);
            if (handled) return handled;
            return realFetch(input, init);
        };
    }
} else if (realUndiciPath) {
    const undici = requireFromRoot("undici");
    const realFetch = undici.fetch;
    undici.fetch = async (input, init) => {
        const handled = await handle(input, init);
        if (handled) return handled;
        return realFetch(input, init);
    };
}
