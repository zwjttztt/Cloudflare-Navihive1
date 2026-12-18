// script/auth-flows-preload.mjs
// 只给 script/auth-flows-e2e.mjs 用的测试预加载：把「AI 出站请求」换成本地 mock 响应。
//
// 为什么需要它：
//   真实登录后的浏览器回归要覆盖「AI 设置 → 测试连接 → 添加站点时 AI 补全」，
//   但 AI 端点走 safeFetch 的 SSRF 约束（必须公网 host + 80/443 端口），
//   本地回归环境又不能真的连外部模型服务（没有稳定凭据，也不该花钱/受网络抖动影响）。
//   所以在**测试启动的自托管进程**里，通过 NODE_OPTIONS=--import 预加载本文件，
//   只对测试专用的公网端点（默认 https://1.1.1.1/v1）返回固定 JSON，其余请求原样放行。
//
// ⚠️ 这不是产品代码的降级开关：
//   - 产品代码里的 safeFetch / SSRF 校验 / egress dispatcher 全都没有被绕过，
//     请求仍然先经过 hostname 黑名单（1.1.1.1 是公网 IP，合法通过）与 IP 解析复核；
//   - 只在测试子进程生效（NODE_OPTIONS 只在我们 spawn 的 server 上设置）；
//   - WebDAV 等其它出站走的是全局 fetch，不受这里的 AI 前缀拦截影响。
//
// 两层拦截（2026-12-17 补：CI 的 Node 22.22.2 上第一层不稳）：
//   1. ESM 模块钩子（registerHooks，Node ≥22.15）：把 `import("undici")` 解析到一个
//      包装模块 —— Agent 用真实 undici，fetch 先问 AI mock、未命中原样转发真实 fetch。
//      这是 egress dispatcher 实际走的那条路（server/entry.ts 注入 setFetchImpl）。
//   2. 全局 fetch 包装：兜底 dispatcher 未安装（or 其它直接走全局 fetch 的路径）。
//
// 环境变量：
//   NAVIHIVE_AI_MOCK_BASE  要拦截的端点前缀（默认 https://1.1.1.1/v1）
//   NAVIHIVE_E2E_ROOT      仓库根目录（用于 createRequire 解析 undici）

import { createRequire, registerHooks } from "node:module";
import path from "node:path";

const ROOT = process.env.NAVIHIVE_E2E_ROOT || process.cwd();
const PKG_JSON = path.join(ROOT, "package.json");
const requireFromRoot = createRequire(PKG_JSON);
const AI_BASE = (process.env.NAVIHIVE_AI_MOCK_BASE || "https://1.1.1.1/v1").replace(/\/+$/, "");

function urlOf(input) {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    if (input && typeof input.url === "string") return input.url;
    return "";
}

function jsonResponse(body) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
    });
}

/**
 * 命中 AI mock 端点时返回 Response；否则返回 null（调用方转发真实 fetch）。
 * 挂在 globalThis 上是为了让模块钩子生成出来的 wrapper 能复用同一份实现。
 */
globalThis.__NAVIHIVE_AI_MOCK_FETCH__ = async (input, init) => {
    const url = urlOf(input);
    if (!(url === AI_BASE || url.startsWith(AI_BASE + "/"))) return null;
    let payload = {};
    try {
        payload = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
    } catch {
        // 不是 JSON 体：按空对象处理
    }
    if (url.endsWith("/embeddings")) {
        const inputs = Array.isArray(payload.input) ? payload.input : [payload.input ?? ""];
        return jsonResponse({
            object: "list",
            data: inputs.map((_, index) => ({
                object: "embedding",
                index,
                embedding: [0.12, 0.34, 0.56, 0.78],
            })),
            model: payload.model || "mock-embed-model",
        });
    }
    if (url.endsWith("/chat/completions")) {
        const messages = Array.isArray(payload.messages) ? payload.messages : [];
        const promptText = messages.map(m => String(m?.content ?? "")).join("\n");
        const content = promptText.includes("只回复两个字")
            ? // ai/test 的探针提示词是「只回复两个字：OK」
              "OK"
            : promptText.includes("请给每个网站建议标签")
              ? // ai/suggest-tags 的批量标签建议：给列表里第一个站点返回一个固定建议标签
                JSON.stringify({
                    sites: (() => {
                        const ids = [...promptText.matchAll(/- id=(\d+)/g)].map(m => Number(m[1]));
                        return ids.slice(0, 1).map(id => ({ id, tags: ["AI整理"], group: "" }));
                    })(),
                })
              : // 其余（站点补全）返回结构化补全 JSON
                JSON.stringify({
                    name: "AI 补全站点",
                    description: "由本地 mock 模型补全的站点描述",
                    group: "",
                    tags: ["回归"],
                });
        return jsonResponse({
            id: "chatcmpl-auth-e2e",
            object: "chat.completion",
            model: payload.model || "mock-text-model",
            choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        });
    }
    return jsonResponse({ ok: true });
};

const handle = globalThis.__NAVIHIVE_AI_MOCK_FETCH__;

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

const MOCK_SPECIFIER = "navihive-auth-e2e-undici";

if (realUndiciPath && typeof registerHooks === "function") {
    try {
        registerHooks({
            resolve(specifier, context, nextResolve) {
                if (specifier === "undici") {
                    return { url: MOCK_SPECIFIER, shortCircuit: true };
                }
                return nextResolve(specifier, context);
            },
            load(url, context, nextLoad) {
                if (url !== MOCK_SPECIFIER) return nextLoad(url, context);
                const source = [
                    'import { createRequire } from "node:module";',
                    `const require = createRequire(${JSON.stringify(PKG_JSON)});`,
                    `const real = require(${JSON.stringify(realUndiciPath)});`,
                    "const handle = globalThis.__NAVIHIVE_AI_MOCK_FETCH__;",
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
        // 钩子注册失败：退回直接改 CJS 导出的 fetch（本地 Node 上验证过有效）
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
