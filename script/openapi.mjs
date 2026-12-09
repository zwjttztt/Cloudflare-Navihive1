#!/usr/bin/env node
// 从路由源码生成 OpenAPI 契约（R-15）。
//
// 为什么不是「手写一份 openapi.json」：那只是把 docs/api.md 的手工快照换个格式，
// 一样会漂。这里的做法是**以真实路由为准**：
//   1. 从 worker/routes/*.ts 扫出路径字面量（path === "x" / path.startsWith("x/")）；
//   2. 拿真正的路由模块（worker/index.ts 的 PROTECTED_ROUTES + handlePublicRoutes）
//      逐个 (method, path) 探测，谁返回了 Response 就算谁认领 —— 假组合会被过滤掉；
//   3. 产出 docs/openapi.json（排序稳定，便于 CI diff）。
//
// 用法：
//   node script/openapi.mjs            # 生成 docs/openapi.json
//   node script/openapi.mjs --check    # 只校验仓库里的那份与源码一致（CI 用）
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROUTES_DIR = path.join(ROOT, "worker", "routes");
const OUT = path.join(ROOT, "docs", "openapi.json");
const CHECK = process.argv.includes("--check");

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** 公开路由模块：这些端点不需要登录 */
const PUBLIC_MODULES = new Set(["handlePublicRoutes"]);

/** 路由文件名 → 处理器函数名（分发表按函数名认领，映射不到的文件跳过） */
const MODULE_NAMES = {
    "public.ts": "handlePublicRoutes",
    "account.ts": "handleAccountRoutes",
    "ops.ts": "handleOpsRoutes",
    "data.ts": "handleDataRoutes",
    "vault.ts": "handleVaultRoutes",
    "config.ts": "handleConfigRoutes",
    "backup.ts": "handleBackupRoutes",
    "ai.ts": "handleAiRoutes",
};

/** 从源码文本里抠出路径字面量 */
function extractPaths(source) {
    const exact = new Set();
    const prefix = new Set();
    for (const m of source.matchAll(/path\s*===\s*"([^"]+)"/g)) exact.add(m[1]);
    for (const m of source.matchAll(/path\s*\.startsWith\("([^"]+)"\)/g)) {
        // "users/" 这种前缀族：模板写成 users/{id}，探测时用 users/1
        const raw = m[1].replace(/\/$/, "");
        if (raw) prefix.add(raw);
    }
    return { exact: [...exact], prefix: [...prefix] };
}

/** 候选 (探测路径, 模板路径) —— 前缀族只展开一层 id */
function candidates(exact, prefix) {
    const out = [];
    for (const p of exact) out.push({ probe: p, template: p });
    for (const p of prefix) out.push({ probe: `${p}/1`, template: `${p}/{id}` });
    return out;
}

/** 与 tests/routeCoverage.test.ts 同一套替身：分支只看 path/method，替身给不出数据时抛错也算认领 */
function fakeApi() {
    return new Proxy(
        {},
        {
            get(_t, prop) {
                if (prop === "isAuthEnabled") return () => false;
                return async () => undefined;
            },
        }
    );
}

async function tryHandle(fn, probePath, method, declared) {
    const request = new Request(`https://nav.example.com/api/${probePath}`, {
        method,
        headers: method === "GET" ? {} : { "Content-Type": "application/json" },
        body: method === "GET" ? undefined : "{}",
    });
    const ctx = {
        request,
        env: {},
        url: new URL(request.url),
        path: probePath,
        method,
        api: fakeApi(),
        ip: "203.0.113.1",
        trustXFF: false,
        trustXRealIp: false,
        secureCookie: true,
        currentJti: "",
        currentTokenExp: 0,
    };
    try {
        return (await fn(ctx)) !== null;
    } catch {
        // 替身 api 给不出后续要的数据时会抛错 —— 这通常说明分支已经进去了，
        // 但不能无条件算认领：fn 取成 undefined、或路径压根不归这个模块时也会抛。
        // 判据加上「该模块源码里确实声明了这条路径」，才不会把 data 的端点算到 public 头上。
        return declared(probePath);
    }
}

/** 把 TS 打包成临时 ESM 再 import（脚本本身跑在 node，不阉割类型） */
async function bundleImport(entry, external = []) {
    const tmp = path.join(os.tmpdir(), `navihive-openapi-${process.pid}-${path.basename(entry)}.mjs`);
    await build({
        entryPoints: [path.join(ROOT, entry)],
        bundle: true,
        format: "esm",
        platform: "node",
        target: "node22",
        outfile: tmp,
        logLevel: "error",
        external,
    });
    const mod = await import(pathToFileURL(tmp).href);
    fs.rmSync(tmp, { force: true });
    return mod;
}

async function loadModules() {
    // ⚠️ handlePublicRoutes 不在 worker/index.ts 的导出里（那里只导出 PROTECTED_ROUTES），
    // 单独从 routes/public.ts 取。曾经从 index 取到 undefined，tryHandle 抛
    // "fn is not a function" 被 catch 当作「认领」，结果 450 个端点全挂在 public 名下。
    const indexMod = await bundleImport("worker/index.ts", ["cloudflare:workers"]);
    const publicMod = await bundleImport("worker/routes/public.ts", ["cloudflare:workers"]);
    const handlePublicRoutes = publicMod.handlePublicRoutes ?? indexMod.handlePublicRoutes;
    if (typeof handlePublicRoutes !== "function") {
        throw new Error("取不到 handlePublicRoutes —— 路由模块的导出名变了？");
    }
    return {
        PROTECTED_ROUTES: indexMod.PROTECTED_ROUTES ?? [],
        handlePublicRoutes,
    };
}

function slug(text) {
    return text
        .replace(/[^a-zA-Z0-9/]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .toLowerCase();
}

/** 让生成物稳定：path 字典序、方法固定顺序 */
function sortPaths(paths) {
    const sorted = {};
    for (const key of Object.keys(paths).sort()) {
        const ops = paths[key];
        const ordered = {};
        for (const method of ["get", "post", "put", "patch", "delete"]) {
            if (ops[method]) ordered[method] = ops[method];
        }
        sorted[key] = ordered;
    }
    return sorted;
}

async function main() {
    const files = fs
        .readdirSync(ROUTES_DIR)
        .filter(name => name.endsWith(".ts") && !["types.ts", "jsonBody.ts"].includes(name));

    const candidatesByModule = new Map();
    const allCandidates = [];
    for (const file of files) {
        const source = fs.readFileSync(path.join(ROUTES_DIR, file), "utf8");
        const { exact, prefix } = extractPaths(source);
        const list = candidates(exact, prefix);
        candidatesByModule.set(file, list);
        for (const item of list) {
            if (!allCandidates.some(c => c.probe === item.probe)) allCandidates.push(item);
        }
    }

    // 探测期路由会打审计/错误日志（替身 api 给不出数据），生成时静音，别刷屏
    const realError = console.error;
    const realWarn = console.warn;
    console.error = () => {};
    console.warn = () => {};
    const { PROTECTED_ROUTES, handlePublicRoutes } = await loadModules();

    // 模块名 → 该模块源码里声明的路径（exact / prefix 两类都算）
    const declaredByModule = new Map();
    for (const [file, list] of candidatesByModule) {
        const handlerName = MODULE_NAMES[file];
        if (!handlerName) continue;
        const exactSet = new Set(list.filter(c => c.probe === c.template).map(c => c.probe));
        const prefixSet = list.filter(c => c.probe !== c.template).map(c => `${c.probe.replace(/\/1$/, "")}/`);
        declaredByModule.set(handlerName, probe =>
            exactSet.has(probe) || prefixSet.some(pre => probe.startsWith(pre))
        );
    }
    const neverDeclared = () => false;
    const table = [
        ["handlePublicRoutes", handlePublicRoutes, declaredByModule.get("handlePublicRoutes") ?? neverDeclared],
        ...PROTECTED_ROUTES.map(fn => [
            fn.name,
            fn,
            declaredByModule.get(fn.name) ?? neverDeclared,
        ]),
    ];

    const paths = {};
    const stats = { endpoints: 0, modules: {} };
    for (const { probe, template } of allCandidates) {
        for (const method of METHODS) {
            let owner = null;
            for (const [name, fn, declared] of table) {
                if (await tryHandle(fn, probe, method, declared)) {
                    owner = name;
                    break;
                }
            }
            if (!owner) continue;
            const key = `/${template}`;
            paths[key] ??= {};
            paths[key][method.toLowerCase()] = {
                tags: [owner],
                summary: `${method} ${key}`,
                operationId: slug(`${owner}-${method}-${template}`),
                security: PUBLIC_MODULES.has(owner) ? [] : [{ cookieAuth: [] }],
                responses: {
                    "200": { description: "成功" },
                    "400": { $ref: "#/components/responses/BadRequest" },
                    "401": { $ref: "#/components/responses/Unauthorized" },
                    "403": { $ref: "#/components/responses/Forbidden" },
                    "429": { $ref: "#/components/responses/TooManyRequests" },
                },
            };
            stats.endpoints += 1;
            stats.modules[owner] = (stats.modules[owner] ?? 0) + 1;
        }
    }

    console.error = realError;
    console.warn = realWarn;

    const doc = {
        openapi: "3.1.0",
        info: {
            title: "NaviHive API",
            version: JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version,
            description:
                "由 script/openapi.mjs 从路由源码生成（谁认领谁的探测结果），请勿手改。\n" +
                "人工阅读版说明（鉴权、错误形状、限速）见 docs/api.md。",
        },
        servers: [{ url: "https://home.zwjttzt.com", description: "自托管实例" }],
        tags: [...new Set(table.map(([name]) => name))].sort().map(name => ({ name })),
        paths: sortPaths(paths),
        components: {
            securitySchemes: {
                cookieAuth: {
                    type: "apiKey",
                    in: "cookie",
                    name: "navihive_session",
                    description:
                        "会话令牌走 httpOnly cookie；也兼容 Authorization: Bearer <token>。非 GET/HEAD 必须同源（CSRF）。",
                },
            },
            responses: {
                BadRequest: { description: "请求不合法（{ error: { code, message } }）" },
                Unauthorized: { description: "未登录或会话失效" },
                Forbidden: { description: "权限不足 / CSRF 拦截" },
                TooManyRequests: { description: "写限速，带 Retry-After" },
            },
        },
    };

    const text = `${JSON.stringify(doc, null, 2)}\n`;
    if (CHECK) {
        const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8") : "";
        if (current !== text) {
            // 只报「不一致」没法排查（CI 与本机 Node 版本不同都可能），把第一处差异打出来
            const a = current.split("\n");
            const b = text.split("\n");
            let i = 0;
            while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
            console.error("❌ docs/openapi.json 与路由源码不一致 —— 改了路由就重跑 `npm run api:openapi` 并一起提交。");
            console.error(`   第一处差异在第 ${i + 1} 行（仓库 ${a.length} 行 / 生成 ${b.length} 行）：`);
            console.error(`   仓库: ${JSON.stringify((a[i] ?? "<空>").slice(0, 160))}`);
            console.error(`   生成: ${JSON.stringify((b[i] ?? "<空>").slice(0, 160))}`);
            process.exit(1);
        }
        console.log(`✅ OpenAPI 与源码一致：${stats.endpoints} 个端点`);
        return;
    }

    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, text);
    const byModule = Object.entries(stats.modules)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, count]) => `${name}=${count}`)
        .join(" ");
    console.log(`已生成 docs/openapi.json：${stats.endpoints} 个端点（${byModule}）`);
}

await main();
