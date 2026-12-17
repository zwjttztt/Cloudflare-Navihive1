// script/auth-flows-preload.mjs
// 只给 script/auth-flows-e2e.mjs 用的测试预加载：把「AI 出站请求」换成本地 mock 响应。
//
// 为什么需要它：
//   真实登录后的浏览器回归要覆盖「AI 设置 → 测试连接 → 添加站点时 AI 补全」，
//   但 AI 端点走 safeFetch 的 SSRF 约束（必须公网 host + 80/443 端口），
//   本地回归环境又不能真的连外部模型服务（没有稳定凭据，也不该花钱/受网络抖动影响）。
//   所以在**测试启动的自托管进程**里，通过 NODE_OPTIONS=--import 预加载本文件：
//   只把 undici 的 fetch 包装一层，命中测试专用的公网端点（默认 https://1.1.1.1/v1）
//   时返回固定 JSON，其余请求原样交给真实的 undici fetch。
//
// ⚠️ 这不是产品代码的降级开关：
//   - 产品代码里的 safeFetch / SSRF 校验 / egress dispatcher 全都没有被绕过，
//     请求仍然先经过 hostname 黑名单（1.1.1.1 是公网 IP，合法通过）与 IP 解析复核；
//   - 只在测试子进程生效（NODE_OPTIONS 只在我们 spawn 的 server 上设置）；
//   - WebDAV 等其它出站走的是全局 fetch，不受这里的包装影响。
//
// 环境变量：
//   NAVIHIVE_AI_MOCK_BASE  要拦截的端点前缀（默认 https://1.1.1.1/v1）
//   NAVIHIVE_E2E_ROOT      仓库根目录（用于 createRequire 解析 undici）

import { createRequire } from "node:module";
import path from "node:path";

const ROOT = process.env.NAVIHIVE_E2E_ROOT || process.cwd();
const requireFromRoot = createRequire(path.join(ROOT, "package.json"));
const undici = requireFromRoot("undici");
const realFetch = undici.fetch;

const AI_BASE = (process.env.NAVIHIVE_AI_MOCK_BASE || "https://1.1.1.1/v1").replace(/\/+$/, "");

function jsonResponse(body) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
    });
}

undici.fetch = async (input, init) => {
    const url =
        typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input && typeof input.url === "string"
                ? input.url
                : "";

    if (url === AI_BASE || url.startsWith(AI_BASE + "/")) {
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
            // ai/test 的探针提示词是「只回复两个字：OK」；其余（站点补全）返回结构化补全 JSON。
            const content = promptText.includes("只回复两个字")
                ? "OK"
                : JSON.stringify({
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
    }

    return realFetch(input, init);
};
