// tests/upstreamVersion.test.ts
// 「检查更新」的同源代理（worker/upstreamVersion.ts）。
//
// 起因：2026-12-08 CSP connect-src 收紧为 'self' 后，浏览器直连
// raw.githubusercontent.com 被拦，用户只看到「Failed to fetch」（2026-12-13 截图）。
// 这些用例钉的是修复后的契约：URL 是常量（无用户入参 / 无开放代理）、
// 缓存命中不再打上游、错误如实回传、按 IP 限流生效。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setFetchImpl } from "../worker/safeFetch";
import {
    allowVersionCheck,
    fetchUpstreamVersion,
    resetUpstreamVersionState,
} from "../worker/upstreamVersion";

const realFetchImpl = (globalThis as { fetch?: typeof fetch }).fetch;

function projectRoot(): string {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 6; i++) {
        try {
            readFileSync(resolve(dir, "package.json"));
            return dir;
        } catch {
            dir = dirname(dir);
        }
    }
    throw new Error("找不到项目根目录");
}

afterEach(() => {
    setFetchImpl(null);
    resetUpstreamVersionState();
    if (realFetchImpl) (globalThis as { fetch?: typeof fetch }).fetch = realFetchImpl;
});

test("fetchUpstreamVersion：请求固定 raw 常量，返回上游 version", async () => {
    const calls: string[] = [];
    setFetchImpl(async input => {
        calls.push(String(input));
        return new Response(JSON.stringify({ name: "navihive", version: "v45.2.1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    });
    const result = await fetchUpstreamVersion();
    assert.deepEqual(result, { ok: true, version: "v45.2.1", cached: false });
    assert.equal(calls.length, 1);
    assert.equal(
        calls[0],
        "https://raw.githubusercontent.com/zwjttztt/Cloudflare-Navihive1/main/package.json",
        "目标必须是编译期常量；不接受用户传入 URL，杜绝开放代理 / SSRF"
    );
});

test("fetchUpstreamVersion：5 分钟内缓存命中，不再重复打上游", async () => {
    let calls = 0;
    setFetchImpl(async () => {
        calls += 1;
        return new Response(JSON.stringify({ version: "44.0.0" }), { status: 200 });
    });
    assert.equal((await fetchUpstreamVersion(1000)).ok, true);
    assert.equal((await fetchUpstreamVersion(2000)).ok, true);
    assert.equal(calls, 1, "5 分钟内的第二次必须走缓存");
    const hit = await fetchUpstreamVersion(2000);
    assert.equal(hit.ok && hit.cached, true, "缓存命中要标注 cached");
    // 超过 TTL 才重新取
    await fetchUpstreamVersion(1000 + 5 * 60 * 1000 + 1);
    assert.equal(calls, 2, "TTL 过后重新取一次");
});

test("fetchUpstreamVersion：上游非 2xx / 缺版本号 / 坏 JSON 都如实报错", async () => {
    setFetchImpl(async () => new Response("nope", { status: 503 }));
    let result = await fetchUpstreamVersion();
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.status, 502);

    setFetchImpl(async () => new Response(JSON.stringify({ version: "build-999" }), { status: 200 }));
    result = await fetchUpstreamVersion();
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /版本号/);

    setFetchImpl(async () => new Response("{bad json", { status: 200 }));
    result = await fetchUpstreamVersion();
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /解析/);
});

test("allowVersionCheck：按 key 限流，60 秒窗口内第 9 次被挡", () => {
    const key = "version:1.2.3.4";
    for (let i = 0; i < 8; i++) {
        assert.equal(allowVersionCheck(key, 1000), true, `第 ${i + 1} 次应放行`);
    }
    assert.equal(allowVersionCheck(key, 2000), false, "第 9 次应被限流");
    assert.equal(allowVersionCheck(key, 1000 + 60_000 + 1), true, "窗口过后重新计数");
});

test("守卫：前端版本检查不得再直连外域（CSP connect-src 只放行 self）", () => {
    const root = projectRoot();
    const src = readFileSync(resolve(root, "src/components/VersionUpgradeSection.tsx"), "utf8");
    const code = src
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .split("\n")
        .map(line => {
            const i = line.indexOf("//");
            return i < 0 || line.slice(0, i).includes("://") ? line : line.slice(0, i);
        })
        .join("\n");
    assert.equal(
        /fetch\(\s*["'`]https?:/.test(code),
        false,
        "版本检查必须由同源代理出网；浏览器直连外域会被 CSP 静默拦成 Failed to fetch"
    );
    assert.ok(
        code.includes("/api/system/latest-version"),
        "必须调用同源代理路由"
    );
});
