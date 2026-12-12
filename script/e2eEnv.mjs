import http from "node:http";
// script/e2eEnv.mjs
// 两个端到端脚本（api-e2e / webdav-e2e）共用的那部分：找产物配置、挑端口、起 wrangler。
//
// 抽出来的理由是**不能各写一份**：api-e2e.mjs 里曾经写死 dist/myhomepage，
// CI 干净检出时直接找不到文件、本地又因为旧目录侥幸能跑（跑的还是几天前的旧包）。
// 这种「定位逻辑」一旦有两份，修好一份另一份照样踩。

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..");
export const isWin = process.platform === "win32";

/**
 * 构建出来的 worker 产物配置在哪。
 *
 * 目录名**不能写死**：@cloudflare/vite-plugin 把 worker 产物放在 dist/<worker 名>/
 * 下，而 worker 名就是 wrangler.jsonc 里的 "name"。项目改名之后
 * （myhomepage → cloudflare-navihive1）目录名跟着变了，于是：
 *   - CI 上是干净检出，dist 里只有新目录 → 写死旧名字的那份直接找不到文件；
 *   - 本地反而「能跑」，因为旧目录还留着 —— 但它跑的是改名前的旧包，
 *     全绿其实什么都没验到。
 *
 * 所以在 dist 下找 wrangler.json，而不是猜目录名。找到多份说明历次构建的
 * 旧目录没被覆盖（目录名不同就不会被清理），取最新的那份并把忽略掉的列出来。
 */
export function resolveWorkerConfig() {
    const dist = path.join(ROOT, "dist");
    if (!fs.existsSync(dist)) {
        return { error: `找不到 ${dist}，先跑 npm run build` };
    }
    const candidates = fs
        .readdirSync(dist, { withFileTypes: true })
        .filter(d => d.isDirectory() && d.name !== "client")
        .map(d => path.join(dist, d.name, "wrangler.json"))
        .filter(p => fs.existsSync(p))
        .map(p => ({ path: p, mtime: fs.statSync(p).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);

    if (!candidates.length) {
        // 插件 2.x 不再往 dist 写 wrangler.json（产物在 .cloudflare/output）。
        // e2e 退回仓库根的 wrangler.jsonc：wrangler dev 会自己 bundle worker 源码，
        // 验的是「当前源码 + 真实 D1」，不再验 dist 里的构建包。
        const rootConfig = path.join(ROOT, "wrangler.jsonc");
        if (fs.existsSync(rootConfig)) {
            // 根配置的 assets 段没有 directory（构建期由插件补）。wrangler dev 直接读会报
            // "assets property is missing directory"，所以生成一份临时配置补上 synced 产物目录。
            // 必须放在项目根：配置里的 main / assets.directory 都相对配置文件解析。
            const temp = path.join(ROOT, ".wrangler-e2e.jsonc");
            // cron-e2e 会对这份文件做 JSON.parse，所以必须去掉 JSONC 注释。
            const text = fs
                .readFileSync(rootConfig, "utf8")
                .replace(/\/\*[\s\S]*?\*\//g, "")
                .split("\n")
                .filter(line => !line.trim().startsWith("//"))
                .join("\n")
                .replace(/"assets"\s*:\s*\{/, '"assets": {\n        "directory": "dist/client",');
            fs.writeFileSync(temp, text);
            console.warn("dist 下没有构建产物配置（插件 2.x），e2e 用临时配置跑 worker 源码 + dist/client");
            return { config: temp, stale: [] };
        }
        return { error: `${dist} 下没有找到任何 <目录>/wrangler.json，先跑 npm run build` };
    }
    return { config: candidates[0].path, stale: candidates.slice(1) };
}

/** 产物是不是比源码还旧（本地改完忘 build 时会全绿地跑上一版代码） */
export function warnIfStale(config) {
    const newestUnder = dir => {
        let newest = 0;
        const walk = d => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                const p = path.join(d, e.name);
                if (e.isDirectory()) walk(p);
                else newest = Math.max(newest, fs.statSync(p).mtimeMs);
            }
        };
        walk(dir);
        return newest;
    };
    const srcNewest = newestUnder(path.join(ROOT, "worker"));
    return srcNewest > fs.statSync(config).mtimeMs;
}

/** 挑一个空闲端口：上一次没退干净的 wrangler 会让「登录失败」变成误报 */
export async function pickPort(envName = "E2E_PORT") {
    const fixed = process.env[envName] ? Number(process.env[envName]) : 0;
    const busy = async port => {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/init`);
            return res.ok || res.status === 404;
        } catch {
            return false;
        }
    };
    for (let i = 0; i < 10; i++) {
        const candidate = fixed || 8800 + Math.floor(Math.random() * 400);
        if (!(await busy(candidate))) return candidate;
        if (fixed) {
            console.error(
                `端口 ${fixed} 上已经有服务在跑了（多半是上一次没退干净的 wrangler）。\n` +
                    `先结束它，或者不设 ${envName} 让脚本自己挑一个空闲端口。`
            );
            process.exit(1);
        }
    }
    console.error("试了 10 次都没找到空闲端口");
    process.exit(1);
}

/**
 * 起一个 wrangler dev（本地 D1）。
 *
 * 返回 { stop, logFile, ready }：调用方自己决定怎么等就绪、怎么打断言。
 * 杀进程必须杀**整棵进程树**：shell 模式下 kill 掉的是 cmd.exe，真正的 wrangler
 * 会留下来占着端口、锁着 sqlite，下一次跑就表现为「登录失败 + 数据跨次累积」。
 */
export function startWrangler({ config, port, persistDir, vars, logName, extraArgs = [] }) {
    const args = ["wrangler", "dev", "-c", config, "--local", "--port", String(port), "--persist-to", persistDir, ...extraArgs];
    for (const [key, value] of Object.entries(vars)) args.push("--var", `${key}:${value}`);

    const child = spawn("npx", args, {
        cwd: ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        shell: isWin,
    });

    const logFile = path.join(os.tmpdir(), logName);
    fs.writeFileSync(logFile, "");
    let log = "";
    const append = text => {
        log += text;
        try {
            fs.appendFileSync(logFile, text);
        } catch {
            // 落盘失败不影响跑
        }
    };
    child.stdout?.on("data", d => append(d.toString()));
    child.stderr?.on("data", d => append(d.toString()));

    const stop = () => {
        try {
            if (isWin) {
                spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
            } else {
                child.kill("SIGTERM");
            }
        } catch {
            // 已经退了
        }
    };
    const stopAndWait = async () => {
        stop();
        await Promise.race([new Promise(resolve => child.once("exit", resolve)), sleep(3000)]);
    };

    return { child, stop, stopAndWait, logFile, getLog: () => log };
}

/**
 * 等 /api/init 有响应（worker 起来 + D1 迁移跑完）。
 *
 * 传 proc 是为了**别白等**：workerd 起不来时（Windows 上典型是 0xc0000005
 * access violation，二进制当场崩）它不会占着端口重试，而是直接退出。
 * 不看进程状态就得干等满 timeout（默认 120s）才报错，翻日志才发现早崩了。
 */
export async function waitReady(base, timeoutMs = 120_000, proc = null) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (proc && proc.exitCode !== null) return false;
        try {
            const res = await fetch(`${base}/init`);
            if (res.ok) return true;
        } catch {
            // 还没起来
        }
        await sleep(500);
    }
    return false;
}

/** 极简断言计数器：两个脚本用的输出格式一致，CI 日志才好看 */
export function createChecker() {
    const state = { checks: 0, failures: 0 };
    const check = (label, ok, detail = "") => {
        state.checks += 1;
        if (ok) {
            console.log(`  PASS ${label}${detail ? `  ${detail}` : ""}`);
        } else {
            state.failures += 1;
            console.log(`  FAIL ${label}${detail ? `  ${detail}` : ""}`);
        }
        return ok;
    };
    return { state, check };
}

/**
 * 最小实现：MKCOL / PUT / GET / DELETE / PROPFIND，带 Basic 校验。
 * 全程记下收到的 Authorization 与请求，供后面断言「凭据确实送到了」。
 */
export async function startMockWebDav({ username, password }) {
    const files = new Map();
    const requests = [];
    const authorizations = [];
    const rejected = new Set();
    const state = { rejectFirstPut: false };
    const expected = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;

    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", c => chunks.push(c));
        req.on("end", () => {
                const auth = req.headers.authorization ?? "";
                authorizations.push(auth);
                requests.push(`${req.method} ${req.url}`);
                const rejectFirstPut = state.rejectFirstPut;

            if (username && auth !== expected) {
                res.writeHead(401, { "WWW-Authenticate": 'Basic realm="dav"' });
                res.end();
                return;
            }

            const pathname = decodeURIComponent(new URL(req.url, "http://mock").pathname);
            const name = pathname.split("/").filter(Boolean).pop() ?? "";

            if (req.method === "MKCOL") {
                res.writeHead(201);
                res.end();
                return;
            }
            if (req.method === "PUT") {
                // 模拟「备份目录还不存在」的网盘：第一次 PUT 回 409，
                // 用来验 worker 会不会补建目录再重试（那条分支平时走不到）
                if (rejectFirstPut && !rejected.has(name)) {
                    rejected.add(name);
                    res.writeHead(409);
                    res.end();
                    return;
                }
                files.set(name, {
                    bytes: Buffer.concat(chunks),
                    modified: new Date().toUTCString(),
                });
                res.writeHead(201);
                res.end();
                return;
            }
            if (req.method === "GET") {
                const hit = files.get(name);
                if (!hit) {
                    res.writeHead(404);
                    res.end();
                    return;
                }
                res.writeHead(200, { "Content-Type": "application/gzip" });
                res.end(hit.bytes);
                return;
            }
            if (req.method === "DELETE") {
                files.delete(name);
                res.writeHead(204);
                res.end();
                return;
            }
            if (req.method === "PROPFIND") {
                const body =
                    `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">` +
                    `<d:response><d:href>/navihive-backup/</d:href><d:propstat><d:prop>` +
                    `<d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>` +
                    [...files.entries()]
                        .map(
                            ([file, meta]) =>
                                `<d:response><d:href>/navihive-backup/${encodeURIComponent(file)}</d:href>` +
                                `<d:propstat><d:prop><d:getcontentlength>${meta.bytes.length}</d:getcontentlength>` +
                                `<d:getlastmodified>${meta.modified}</d:getlastmodified></d:prop></d:propstat></d:response>`
                        )
                        .join("") +
                    `</d:multistatus>`;
                res.writeHead(207, { "Content-Type": "application/xml; charset=utf-8" });
                res.end(body);
                return;
            }
            res.writeHead(405);
            res.end();
        });
    });

    // 端口交给系统分配：写死会跟别的服务撞，撞了的表现是「连不上」而不是端口占用
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    return {
        port,
        url: `http://127.0.0.1:${port}`,
        files,
        requests,
        authorizations,
        state,
        expected,
        // worker 侧是 keep-alive：不先掐掉连接，server.close() 会一直等到超时
        close: () =>
            new Promise(resolve => {
                server.closeAllConnections?.();
                server.close(resolve);
            }),
    };
}
