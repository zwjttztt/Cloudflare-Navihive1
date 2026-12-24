// worker/ai.ts
// 调模型的唯一出口。两种 provider（Workers AI 的 REST 接口 / OpenAI 兼容接口）
// 都收在这里，路由层只认 aiText / aiEmbed 两个函数和一种失败形状。
//
// 为什么走 HTTP 而不是 ai binding：
//   binding 必须写进 wrangler.jsonc，账号没开通 Workers AI 时**部署会直接失败** ——
//   为一个锦上添花的功能让整站上不了线，不划算。走 REST 的话配置是可选项：
//   没配就是「功能没开」，站点照常跑。代价是用户要自己去填一个 token，
//   换来的好处是 provider 也能换成任何 OpenAI 兼容的服务。

import { safeFetch } from "./safeFetch";
import type { AiSettings } from "../src/utils/aiConfig";
import { aiConfigProblem } from "../src/utils/aiConfig";

/** 文本生成的超时：8b 模型几百个 token 通常 2-4 秒，留足余量 */
const TEXT_TIMEOUT_MS = 25_000;
const EMBED_TIMEOUT_MS = 20_000;

/**
 * 站点补全专用预算：线上实测同一配置 / 同一 prompt 只要 0.5~3.2s，但偶发会
 * 撞满 25s 单跳硬超时（2026-11-11 用户报「AI 补全 API错误: 502」）。改成
 * 12s 单跳 + 一次重试，最坏 24s 出头，仍压在前端 30s 的补全超时之内；
 * 正常请求完全不受影响，其它 AI 端点仍用各自的原预算。
 */
export const SITE_META_TIMEOUT_MS = 12_000;
export const SITE_META_RETRIES = 1;
/** 一次最多嵌多少条：批量补向量时前端分批，这里再兜一道 */
export const EMBED_BATCH_MAX = 32;

export type AiFailReason =
    | "off"
    | "incomplete"
    | "blocked"
    | "timeout"
    | "network"
    | "http"
    | "empty"
    | "bad-response";

export type AiResult<T> =
    | { ok: true; data: T }
    | { ok: false; reason: AiFailReason; message: string; status: number };

function fail(reason: AiFailReason, message: string, status: number): AiResult<never> {
    return { ok: false, reason, message, status };
}

/**
 * 只有「这一趟压根没拿到响应」（超时）才值得重试。上游 4xx / 限流 / 密钥错 /
 * 模型答非所问重试多少次都是同一个结果，还白白烧额度。
 */
export function shouldRetryAiFailure(reason: AiFailReason): boolean {
    return reason === "timeout";
}

/** 端点 URL：openai-compatible 用用户填的地址；workers-ai 拼 Cloudflare 的 REST 地址 */
function endpointFor(settings: AiSettings, path: string): { url: URL } | { error: string } {
    if (settings.provider === "workers-ai") {
        const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
            settings.cfAccount
        )}/ai/run/${path}`;
        try {
            return { url: new URL(base) };
        } catch {
            return { error: "Cloudflare 账号 ID 看着不对" };
        }
    }
    // openai-compatible：endpoint 是 base URL（…/v1），后面接 /chat/completions 或 /embeddings
    const base = settings.endpoint.replace(/\/+$/, "");
    try {
        return { url: new URL(`${base}${path}`) };
    } catch {
        return { error: "接口地址不是一个合法 URL" };
    }
}

function authHeaders(settings: AiSettings): Record<string, string> {
    return settings.provider === "workers-ai"
        ? { Authorization: `Bearer ${settings.cfToken}`, "Content-Type": "application/json" }
        : { Authorization: `Bearer ${settings.apiKey}`, "Content-Type": "application/json" };
}

/**
 * 上游明确说「模型没了」的两种状态：410 已下线、404 模型名/地址不对。
 *
 * 2026-12-24 线上事故：配置里的 ai.textModel 停留在 @cf/meta/llama-3.2-3b-instruct，
 * Workers AI 回 410 → safeFetch 归一成 502「目标返回 410」→ 经 Cloudflare 代理时
 * 源站 502 的响应体会被边缘换成 HTML 错误页，前端只剩「服务器暂时开小差（502）」，
 * 没人看得出是模型下线。所以这类「改配置就能好」的失败改成 400 + 可行动文案：
 *   - 400 不会被边缘替换，原因能原样到界面；
 *   - 说清是哪个模型、去哪换，而不是让人反复重试。
 * 其它上游错误（401 / 429 / 500 等）保持原状态，不在这道分流里。
 */
function modelUnavailable(
    settings: AiSettings,
    path: string,
    upstreamStatus: number
): AiResult<never> | null {
    if (upstreamStatus !== 410 && upstreamStatus !== 404) return null;
    const model =
        settings.provider === "workers-ai"
            ? path
            : path.includes("embedding")
              ? settings.embedModel
              : settings.textModel;
    if (upstreamStatus === 410) {
        const offline =
            settings.provider === "workers-ai" ? "已被 Cloudflare 下线" : "已被服务商下线";
        return fail(
            "http",
            `模型「${model}」${offline}（410），请到「AI 设置」换一个可用模型`,
            400
        );
    }
    return fail(
        "http",
        `模型「${model}」找不到（404），请检查「AI 设置」里的模型名和接口地址`,
        400
    );
}

/** 统一的出站调用：超时 / 被拦 / 非 2xx 都变成同一种失败，路由层不用各写一遍 */
async function callAi(
    settings: AiSettings,
    path: string,
    body: unknown,
    timeoutMs: number
): Promise<AiResult<Response>> {
    const problem = aiConfigProblem(settings);
    if (problem) return fail("incomplete", problem, 400);

    const target = endpointFor(settings, path);
    if ("error" in target) return fail("incomplete", target.error, 400);

    const result = await safeFetch(target.url, {
        timeoutMs,
        // 模型服务偶尔会 307 到就近节点，总预算给单跳之外的跳转留一点余量；
        // 不写就按 max(timeoutMs, 15s) 走，正好卡死在单跳上限上
        totalTimeoutMs: timeoutMs + 5_000,
        headers: authHeaders(settings),
        fetchInit: { method: "POST", body: JSON.stringify(body) },
    });
    if (!result.ok) {
        // blocked = 目标被 SSRF 黑名单挡下（内网 / 非 80-443 端口）；
        // timeout = 这一趟没拿到响应，是唯一值得重试的一类（见 shouldRetryAiFailure）。
        // ⚠️ 别把上游非 2xx（safeFetch 的 kind:"http"）也归成 timeout —— 密钥失效、
        // 限流、模型服务报错重试只会重复烧额度，得原样把具体原因交回上层。
        const reason: AiFailReason =
            result.kind === "blocked" ? "blocked" : result.kind === "timeout" ? "timeout" : "network";
        if (result.kind === "http") {
            const gone = modelUnavailable(settings, path, result.upstreamStatus);
            if (gone) return gone;
        }
        return fail(reason, result.message, result.status);
    }
    if (!result.response.ok) {
        const gone = modelUnavailable(settings, path, result.response.status);
        if (gone) return gone;
        const text = await result.response.text().catch(() => "");
        return fail("http", `模型服务返回 ${result.response.status}：${text.slice(0, 200)}`, 502);
    }
    return { ok: true, data: result.response };
}

/** 文本生成：给一段提示词，拿到模型的回答原文（解析交给 utils/aiMeta） */
export async function aiText(
    settings: AiSettings,
    prompt: string,
    opts?: { maxTokens?: number; timeoutMs?: number; retries?: number }
): Promise<AiResult<string>> {
    const maxTokens = opts?.maxTokens ?? 700;
    const timeoutMs = opts?.timeoutMs ?? TEXT_TIMEOUT_MS;
    const retries = opts?.retries ?? 0;
    // workers-ai 也走 chat messages 格式（2026-12-15 用户报「AI 补全还是 502」）：
    // 旧的 `{ prompt }` 是文本续写接口，部分模型（如已下线的 llama-3.2-3b）在这条路上会
    // 不停续写出好几个重复 JSON —— parseSiteMeta 解不出来 → 502。
    // 实测同一模型用 messages 一次就回干净的单条 JSON（~0.5s）。
    const body =
        settings.provider === "workers-ai"
            ? {
                  messages: [{ role: "user", content: prompt }],
                  max_tokens: maxTokens,
                  temperature: 0.2,
              }
            : {
                  model: settings.textModel,
                  messages: [{ role: "user", content: prompt }],
                  temperature: 0.2,
                  max_tokens: maxTokens,
              };
    const path = settings.provider === "workers-ai" ? settings.textModel : "/chat/completions";
    let res = await callAi(settings, path, body, timeoutMs);
    // 偶发的出站抖动一次重试就能自愈；4xx / 模型胡说重试只是重复烧额度，
    // 闸门收在 shouldRetryAiFailure 一处，别在调用点各写一遍。
    for (let attempt = 0; attempt < retries && !res.ok && shouldRetryAiFailure(res.reason); attempt++) {
        res = await callAi(settings, path, body, timeoutMs);
    }
    if (!res.ok) return res;

    const response = res.data;
    let payload: unknown;
    try {
        payload = await response.json();
    } catch {
        return fail("bad-response", "模型返回的不是 JSON", 502);
    }

    // 两种响应形状都认（2026-12-17 修复：v44.2.0 的 chat 改造把 openai-compatible 也一并
    // 收进 `payload.result`，但真实 OpenAI 兼容接口的 `choices` 在**顶层** —— 文本模型因此
    // 永远「模型没给出内容」；嵌入那边一直读顶层 `data`，所以只有文本半边坏：
    //   - Workers AI REST：{ success, result: { response } } 或 { result: { choices: [...] } }
    //   - OpenAI 兼容：{ choices: [{ message: { content } }] }（也兼容网关包一层 result 的形态）
    type ChatChoice = { message?: { content?: unknown }; text?: unknown };
    const root = payload as {
        response?: unknown;
        choices?: ChatChoice[];
        result?: { response?: unknown; choices?: ChatChoice[] };
    };
    const nested = root?.result;
    const choice = nested?.choices?.[0] ?? root?.choices?.[0];
    const pickText = (c?: ChatChoice): string | undefined => {
        const content = c?.message?.content ?? c?.text;
        return typeof content === "string" ? content : undefined;
    };
    const rawText =
        settings.provider === "workers-ai"
            ? (typeof nested?.response === "string" ? nested.response : undefined) ??
              pickText(nested?.choices?.[0]) ??
              (typeof root?.response === "string" ? root.response : undefined) ??
              pickText(root?.choices?.[0])
            : pickText(choice);
    const text = typeof rawText === "string" ? rawText : undefined;
    if (typeof text !== "string" || !text.trim()) {
        return fail("empty", "模型没给出内容", 502);
    }
    return { ok: true, data: text };
}

/** 批量嵌入：返回与输入等长的向量数组 */
export async function aiEmbed(
    settings: AiSettings,
    texts: string[]
): Promise<AiResult<number[][]>> {
    if (texts.length === 0) return { ok: true, data: [] };
    if (texts.length > EMBED_BATCH_MAX) {
        return fail("incomplete", `一次最多嵌 ${EMBED_BATCH_MAX} 条`, 400);
    }
    const body =
        settings.provider === "workers-ai"
            ? { text: texts }
            : { model: settings.embedModel, input: texts };
    const path = settings.provider === "workers-ai" ? settings.embedModel : "/embeddings";
    const res = await callAi(settings, path, body, EMBED_TIMEOUT_MS);
    if (!res.ok) return res;

    let payload: unknown;
    try {
        payload = await res.data.json();
    } catch {
        return fail("bad-response", "模型返回的不是 JSON", 502);
    }

    // Workers AI: { result: { data: number[][], shape: [n, dim] } }
    // OpenAI 兼容: { data: [{ embedding: number[], index }] }（顺序不保证，按 index 归位）
    const rows =
        settings.provider === "workers-ai"
            ? ((payload as { result?: { data?: number[][] } })?.result?.data ?? [])
            : (() => {
                  const list = (payload as { data?: { embedding?: number[]; index?: number }[] })
                      ?.data;
                  if (!Array.isArray(list)) return [];
                  return list
                      .slice()
                      .sort((a, b) => (a?.index ?? 0) - (b?.index ?? 0))
                      .map(item => item?.embedding ?? []);
              })();

    if (!Array.isArray(rows) || rows.length === 0) {
        return fail("bad-response", "模型没返回向量", 502);
    }
    const vectors = rows.filter(row => Array.isArray(row) && row.length > 0).map(row =>
        row.map(n => (Number.isFinite(n) ? Math.round(n * 1e4) / 1e4 : 0))
    );
    if (vectors.length !== texts.length) {
        return fail("bad-response", `要了 ${texts.length} 条向量，只回来 ${vectors.length} 条`, 502);
    }
    return { ok: true, data: vectors };
}
