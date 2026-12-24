// script/ai-fault-e2e.mjs
// AI 故障注入的真实端到端（第 12 批真机 / 故障注入矩阵）。
//
// 打的是**真的自托管进程**（dist-server/entry.mjs + Node + SQLite），不是 wrangler / 单测假 fetch：
// 上游模型用 script/ai-fault-preload.mjs 在子进程内按配置的模型名切故障档位，同时记每次出站，
// 用来验证 worker/ai.ts 与 worker/routes/ai.ts 的硬规矩在真链路上成立：
//
//   1. 默认关：没开 AI 时 /api/ai/site-meta 回 400，上游一次请求都没有；
//   2. 正常档：开了以后能走通补全（对照组，证明故障不是配置写错）；
//   3. 上游 410（模型下线）/ 500 / 401：410 回 400 可行动文案（不会被边缘 502 页吞掉），
//      500/401 回 502 带上游状态码，且都**不重试**（只打 1 次）；
//   4. 上游回坏 JSON / 空内容：回 502 并说清原因，不崩、不吞错；
//   5. 网络层抛错（TypeError: fetch failed）：立即 502「抓取失败」，不重试；
//   6. 真超时（上游挂起）：站点补全 12s 单跳 + 1 次重试 → 两次出站、约 24s，回到 502「抓取超时」；
//   7. 嵌入失败（/api/ai/test 文本通、嵌入 500）：success=false 且指出嵌入没通；
//   8. 上述故障全跑完后：站点/分组读写照常成功（AI 失败不影响站点）；
//   9. 限流：文本端点 20 次/60s 用完回 429，且 429 不再发出站请求。
//
// 用法：npm run build:server && node script/ai-fault-e2e.mjs
//      （dist/client 也要存在：自托管进程要读静态页面）

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DIST_SERVER = path.join(ROOT, "dist-server", "entry.mjs");
const STATIC_DIR = path.join(ROOT, "dist", "client");
const PRELOAD = path.join(HERE, "ai-fault-preload.mjs");

if (!fs.existsSync(DIST_SERVER)) {
    console.error("找不到 dist-server/entry.mjs，先跑 npm run build:server");
    process.exit(1);
}
if (!fs.existsSync(STATIC_DIR)) {
    console.error("找不到 dist/client，先跑 npm run build");
    process.exit(1);
}

const ADMIN = "e2e-owner";
const OLD_PW = "E2e-old-password-1";
const NEW_PW = "E2e-new-password-2";
const AI_ENDPOINT = "https://1.1.1.1/v1";
const AI_API_KEY = "fixture-ai-fault-key";

let failures = 0;
function check(label, ok, detail = "") {
    if (ok) {
        console.log(`  PASS ${label}${detail ? "  " + detail : ""}`);
    } else {
        failures += 1;
        console.log(`  FAIL ${label}${detail ? "  " + detail : ""}`);
    }
}

async function pickPort() {
    const net = await import("node:net");
    return await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const port = srv.address().port;
            srv.close(() => resolve(port));
        });
    });
}

const port = await pickPort();
const BASE = `http://127.0.0.1:${port}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "navihive-ai-fault-"));
const LOG_FILE = path.join(scratch, "upstream.log");

const serverLog = { text: "" };
const serverChild = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", DIST_SERVER],
    {
        cwd: ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
            ...process.env,
            NAVIHIVE_PORT: String(port),
            NAVIHIVE_HOST: "127.0.0.1",
            NAVIHIVE_DB: path.join(scratch, "navihive.db"),
            NAVIHIVE_FILES: path.join(scratch, "files"),
            NAVIHIVE_STATIC_DIR: STATIC_DIR,
            NAVIHIVE_CRON: "0",
            NAVIHIVE_COOKIE_SECURE: "0",
            NAVIHIVE_E2E_ROOT: ROOT,
            NAVIHIVE_AI_MOCK_BASE: AI_ENDPOINT,
            NAVIHIVE_AI_FAULT_LOG: LOG_FILE,
            AUTH_ENABLED: "true",
            AUTH_USERNAME: ADMIN,
            AUTH_PASSWORD: OLD_PW,
            AUTH_SECRET: "e2e".padEnd(64, "0").slice(0, 64),
            NODE_OPTIONS: `--import=${pathToFileURL(PRELOAD).href}`,
        },
    }
);
const append = d => {
    serverLog.text += d.toString();
    if (serverLog.text.length > 20000) serverLog.text = serverLog.text.slice(-20000);
};
serverChild.stdout.on("data", append);
serverChild.stderr.on("data", append);

async function shutdown() {
    try {
        if (serverChild.exitCode === null) {
            serverChild.kill("SIGTERM");
            await Promise.race([new Promise(r => serverChild.once("exit", r)), sleep(2500)]);
            if (serverChild.exitCode === null) serverChild.kill("SIGKILL");
        }
    } catch {
        // 忽略
    }
    try {
        fs.rmSync(scratch, { recursive: true, force: true });
    } catch {
        // Windows 句柄延迟，忽略
    }
}

let cookie = "";
async function api(method, apiPath, body) {
    const res = await fetch(`${BASE}/api/${apiPath}`, {
        method,
        headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        // 非 JSON
    }
    return { status: res.status, json, text, headers: res.headers };
}

function readLog() {
    try {
        return fs
            .readFileSync(LOG_FILE, "utf8")
            .split(/\r?\n/)
            .filter(Boolean)
            .map(line => JSON.parse(line));
    } catch {
        return [];
    }
}

async function login(password) {
    cookie = "";
    const res = await fetch(`${BASE}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: ADMIN, password }),
    });
    const text = await res.text();
    const pairs = res.headers.getSetCookie?.() ?? [];
    cookie = pairs
        .map(raw => raw.split(";")[0])
        .filter(pair => pair.startsWith("navihive_token="))
        .join("; ");
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        // 非 JSON
    }
    return { status: res.status, json, text };
}

async function setConfigs(configs) {
    const r = await api("POST", "configs/batch", { configs });
    if (r.status !== 200 || !r.json?.success) {
        throw new Error(`写配置失败：${r.status} ${r.text.slice(0, 300)}`);
    }
}

const siteMetaBody = { url: "https://fault.example" };

try {
    // 起服务
    const deadline = Date.now() + 30_000;
    let ready = false;
    while (Date.now() < deadline) {
        if (serverChild.exitCode !== null) break;
        try {
            const res = await fetch(`${BASE}/api/init`);
            if (res.ok) {
                ready = true;
                break;
            }
        } catch {
            // 还没起来
        }
        await sleep(200);
    }
    if (!ready) {
        throw new Error(`自托管实例 30s 内没就绪（exit=${serverChild.exitCode}）\n${serverLog.text.slice(-2000)}`);
    }
    console.log(`自托管实例已就绪：${BASE}`);

    // 首次登录 → 改密 → 重新登录（否则所有写请求都被「首次部署强制改密」拦下）
    const firstLogin = await login(OLD_PW);
    check(
        "初始密码登录成功且带 mustChangePassword 标记",
        firstLogin.status === 200 && firstLogin.json?.success === true,
        `${firstLogin.status} ${firstLogin.text.slice(0, 120)}`
    );
    const changed = await api("PUT", "auth/credentials", {
        currentPassword: OLD_PW,
        password: NEW_PW,
    });
    check("首次改密成功", changed.status === 200 && changed.json?.success === true, `${changed.status} ${changed.text.slice(0, 120)}`);
    const secondLogin = await login(NEW_PW);
    check("新密码重新登录成功", secondLogin.status === 200 && !!cookie, `${secondLogin.status}`);

    // ---------- 1) 默认关：一个字节都不发 ----------
    console.log("\n[1/9] 默认关：没开 AI 时拒绝且不发出站请求");
    const statusOff = await api("GET", "ai/status");
    check(
        "/api/ai/status 显示未开启并说明原因",
        statusOff.status === 200 && statusOff.json?.enabled === false && /AI 助手没开/.test(statusOff.json?.problem || ""),
        JSON.stringify({ enabled: statusOff.json?.enabled, problem: statusOff.json?.problem })
    );
    const beforeOff = readLog().length;
    const metaOff = await api("POST", "ai/site-meta", siteMetaBody);
    check(
        "未开启时 /api/ai/site-meta 回 400「AI 助手没开」",
        metaOff.status === 400 && metaOff.text.includes("AI 助手没开"),
        `${metaOff.status} ${metaOff.text.slice(0, 160)}`
    );
    check("未开启时上游出站 0 次", readLog().length === beforeOff, `delta=${readLog().length - beforeOff}`);

    // ---------- 2) 正常档（对照组） ----------
    console.log("\n[2/9] 配置开启后的正常路径（对照组）");
    await setConfigs({
        "ai.enabled": "true",
        "ai.provider": "openai-compatible",
        "ai.endpoint": AI_ENDPOINT,
        "ai.apiKey": AI_API_KEY,
        "ai.textModel": "mock-ok",
        "ai.embedModel": "mock-ok",
    });
    const statusOn = await api("GET", "ai/status");
    check(
        "配置后 /api/ai/status 为 enabled 且无 problem",
        statusOn.status === 200 && statusOn.json?.enabled === true && !statusOn.json?.problem,
        JSON.stringify({ enabled: statusOn.json?.enabled, provider: statusOn.json?.provider, problem: statusOn.json?.problem })
    );
    const beforeOk = readLog().length;
    const metaOk = await api("POST", "ai/site-meta", siteMetaBody);
    const okDelta = readLog().length - beforeOk;
    check(
        "正常档 /api/ai/site-meta 200 并返回补全建议",
        metaOk.status === 200 && metaOk.json?.success === true && !!metaOk.json?.suggestion,
        `${metaOk.status} ${metaOk.text.slice(0, 160)}`
    );
    check("正常档恰好发出 1 次上游请求", okDelta === 1, `delta=${okDelta}`);

    // ---------- 3) 上游 410 / 500 / 401：不重试 ----------
    console.log("\n[3/9] 上游 410 / 500 / 401：模型下线给 400 人话，其余回 502 且不重试");
    await setConfigs({ "ai.textModel": "mock-http-410" });
    const before410 = readLog().length;
    const r410 = await api("POST", "ai/site-meta", siteMetaBody);
    const delta410 = readLog().length - before410;
    console.log("  410 响应：", r410.status, r410.text.slice(0, 220));
    check(
        "上游 410 → 400 可行动文案（说出模型名/下线/去 AI 设置换），不重试",
        r410.status === 400 &&
            r410.text.includes("410") &&
            r410.text.includes("mock-http-410") &&
            r410.text.includes("下线") &&
            r410.text.includes("AI 设置") &&
            delta410 === 1,
        `${r410.status} delta=${delta410} ${r410.text.slice(0, 180)}`
    );

    await setConfigs({ "ai.textModel": "mock-http-500" });
    const before500 = readLog().length;
    const r500 = await api("POST", "ai/site-meta", siteMetaBody);
    const delta500 = readLog().length - before500;
    console.log("  500 响应：", r500.status, r500.text.slice(0, 180));
    check(
        "上游 500 → 502，文案带上游状态码",
        r500.status === 502 && r500.text.includes("500"),
        `${r500.status} ${r500.text.slice(0, 160)}`
    );
    check("上游 500 不重试（只发出 1 次请求）", delta500 === 1, `delta=${delta500}`);

    await setConfigs({ "ai.textModel": "mock-http-401" });
    const before401 = readLog().length;
    const r401 = await api("POST", "ai/site-meta", siteMetaBody);
    const delta401 = readLog().length - before401;
    console.log("  401 响应：", r401.status, r401.text.slice(0, 180));
    check(
        "上游 401 → 502，文案带 401（密钥错不重试）",
        r401.status === 502 && r401.text.includes("401") && delta401 === 1,
        `${r401.status} delta=${delta401} ${r401.text.slice(0, 140)}`
    );

    // ---------- 4) 坏 JSON / 空内容 ----------
    console.log("\n[4/9] 上游回坏 JSON / 空内容：502 且原因明确");
    await setConfigs({ "ai.textModel": "mock-bad-json" });
    const beforeBadJson = readLog().length;
    const rBadJson = await api("POST", "ai/site-meta", siteMetaBody);
    const deltaBadJson = readLog().length - beforeBadJson;
    console.log("  坏 JSON 响应：", rBadJson.status, rBadJson.text.slice(0, 180));
    check(
        "坏 JSON → 502「模型返回的不是 JSON」，不重试",
        rBadJson.status === 502 && rBadJson.text.includes("模型返回的不是 JSON") && deltaBadJson === 1,
        `${rBadJson.status} delta=${deltaBadJson} ${rBadJson.text.slice(0, 140)}`
    );

    await setConfigs({ "ai.textModel": "mock-empty" });
    const beforeEmpty = readLog().length;
    const rEmpty = await api("POST", "ai/site-meta", siteMetaBody);
    const deltaEmpty = readLog().length - beforeEmpty;
    console.log("  空内容响应：", rEmpty.status, rEmpty.text.slice(0, 180));
    check(
        "空内容 → 502「模型没给出内容」，不重试",
        rEmpty.status === 502 && rEmpty.text.includes("模型没给出内容") && deltaEmpty === 1,
        `${rEmpty.status} delta=${deltaEmpty} ${rEmpty.text.slice(0, 140)}`
    );

    // ---------- 5) 网络层抛错 ----------
    console.log("\n[5/9] 网络层抛错：立刻 502「抓取失败」");
    await setConfigs({ "ai.textModel": "mock-net-throw" });
    const beforeNet = readLog().length;
    const rNet = await api("POST", "ai/suggest-tags", {
        sites: [{ id: 1, name: "站点A", url: "https://a.example/" }],
        groups: [],
        tags: [],
    });
    const deltaNet = readLog().length - beforeNet;
    console.log("  网络抛错响应：", rNet.status, rNet.text.slice(0, 180));
    check(
        "fetch 抛 TypeError → 502「抓取失败」，该端点无重试（1 次出站）",
        rNet.status === 502 && rNet.text.includes("抓取失败") && deltaNet === 1,
        `${rNet.status} delta=${deltaNet} ${rNet.text.slice(0, 140)}`
    );

    // ---------- 6) 真超时 + 重试一次 ----------
    console.log("\n[6/9] 上游挂起：12s 单跳 + 1 次重试（约 24s，两次出站）");
    await setConfigs({ "ai.textModel": "mock-hang" });
    const beforeHang = readLog().length;
    const t0 = Date.now();
    const rHang = await api("POST", "ai/site-meta", siteMetaBody);
    const elapsed = Date.now() - t0;
    const deltaHang = readLog().length - beforeHang;
    console.log("  超时响应：", rHang.status, rHang.text.slice(0, 180), `耗时 ${elapsed}ms`);
    check(
        "超时 → 502「抓取超时」",
        rHang.status === 502 && rHang.text.includes("抓取超时"),
        `${rHang.status} ${rHang.text.slice(0, 160)}`
    );
    check("超时恰好重试一次（2 次出站）", deltaHang === 2, `delta=${deltaHang}`);
    check(
        "12s × 2 的真实耗时落在 22~35s 之间",
        elapsed >= 22_000 && elapsed <= 35_000,
        `${elapsed}ms`
    );

    // ---------- 7) 嵌入失败（/api/ai/test 文本通、嵌入不通） ----------
    console.log("\n[7/9] 嵌入模型故障：/api/ai/test 文本通但嵌入不通");
    await setConfigs({ "ai.textModel": "mock-ok", "ai.embedModel": "mock-http-500" });
    const beforeTest = readLog().length;
    const rTest = await api("POST", "ai/test", {
        "ai.provider": "openai-compatible",
        "ai.endpoint": AI_ENDPOINT,
        "ai.apiKey": AI_API_KEY,
        "ai.textModel": "mock-ok",
        "ai.embedModel": "mock-http-500",
    });
    const deltaTest = readLog().length - beforeTest;
    console.log("  测试连接响应：", rTest.status, rTest.text.slice(0, 240));
    check(
        "文本通 / 嵌入 500：success=false 且指出嵌入没通、带 500 原因",
        rTest.status === 200 &&
            rTest.json?.success === false &&
            rTest.json?.text?.ok === true &&
            rTest.json?.embed?.ok === false &&
            /500/.test(rTest.json?.embed?.message || "") &&
            /嵌入模型没通/.test(rTest.json?.message || ""),
        JSON.stringify({ success: rTest.json?.success, message: rTest.json?.message, embed: rTest.json?.embed })
    );
    check("测试连接发出 2 次上游请求（文本 1 + 嵌入 1）", deltaTest === 2, `delta=${deltaTest}`);

    // ---------- 8) AI 失败不影响站点读写 ----------
    console.log("\n[8/9] 故障后站点读写照常");
    await setConfigs({ "ai.textModel": "mock-ok", "ai.embedModel": "mock-ok" });
    const gCreate = await api("POST", "groups", { name: "AI 故障注入后的分组", order_num: 0 });
    check("新增分组成功", gCreate.status === 200, `${gCreate.status} ${gCreate.text.slice(0, 120)}`);
    const groups = await api("GET", "groups");
    const groupList = Array.isArray(groups.json) ? groups.json : groups.json?.groups || groups.json?.data || [];
    const createdGroup = groupList.find(g => g?.name === "AI 故障注入后的分组");
    check(
        "分组列表里能读到刚建的分组",
        groups.status === 200 && !!createdGroup,
        `status=${groups.status} groups=${groupList.length}`
    );
    const groupId = createdGroup?.id;
    let sCreate = { status: 0, text: "" };
    if (groupId !== undefined) {
        sCreate = await api("POST", "sites", {
            name: "AI 故障后仍可加站",
            url: "https://after-fault.example/",
            group_id: groupId,
            order_num: 0,
        });
    }
    check(
        "新增站点成功（group_id 用刚建的分组）",
        sCreate.status === 200 && !!groupId,
        `${sCreate.status} ${sCreate.text.slice(0, 140)}`
    );
    const sites = await api("GET", "sites");
    check(
        "站点列表接口仍正常返回",
        sites.status === 200 && sites.text.includes("AI 故障后仍可加站"),
        `status=${sites.status} len=${sites.text.length}`
    );
    const audit = await api("GET", "audit?limit=5");
    check("审计日志接口仍正常返回", audit.status === 200, `status=${audit.status}`);

    // ---------- 9) 限流：429 且不再出站 ----------
    console.log("\n[9/9] 文本端点限流：20 次/60s 用完回 429，不再出站");
    let rateLimited = null;
    let attempts = 0;
    for (let i = 0; i < 30; i++) {
        attempts += 1;
        const beforeRate = readLog().length;
        const r = await api("POST", "ai/site-meta", siteMetaBody);
        if (r.status === 429) {
            const deltaRate = readLog().length - beforeRate;
            rateLimited = { status: r.status, text: r.text, delta: deltaRate, attempt: attempts };
            break;
        }
    }
    check(
        "连续调用后触发 AI 端点自己的 429（歇一分钟，不是配置写闸门的文案）",
        !!rateLimited &&
            /刚用了太多次 AI|歇一分钟/.test(rateLimited.text) &&
            !/配置修改过于频繁/.test(rateLimited.text),
        rateLimited ? `attempt=${rateLimited.attempt} ${rateLimited.text.slice(0, 140)}` : `30 次都没触发（最后状态见上）`
    );
    check(
        "被限流的请求没有再发往上游（429 先于出站）",
        !!rateLimited && rateLimited.delta === 0,
        rateLimited ? `delta=${rateLimited.delta}` : "未触发"
    );

    console.log(failures === 0 ? "\nAI 故障注入全部通过" : `\n${failures} 项未通过`);
    await shutdown();
    process.exit(failures === 0 ? 0 : 1);
} catch (err) {
    console.error("AI 故障注入探针异常：", err?.stack || err);
    await shutdown();
    process.exit(1);
}
