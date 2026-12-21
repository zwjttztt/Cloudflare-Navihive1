// tests/elkChunkGuard.test.ts
// 「图表大块不进沙箱首屏路径」的守卫（mermaid 13 口径，2026-12-21 重写）。
//
// 历史：mermaid 12.1.0 时代默认包带着 1.46 MB 的 elk 布局，靠 lazy loader 拆成
// assets/elk-*.js；当时本文件钉的是「elk 是独立块，且只被动态 import」。
//
// mermaid 13 把图表类型 / 主题 / 布局引擎全拆成独立包（@mermaid-js/diagram-*、
// layout-elk 变成可选插件，默认包里根本没有 elk），构建产物变成：
//   - 沙箱入口 mermaidSandbox-*.js 只静态依赖十来个 <10KB 的核心块（字体、几何、limits…）；
//   - 图表 / 主题 / 布局 / swimlane 等一律通过 __vite__mapDeps 动态表按需加载；
//   - 产物里不再有 elk-*.js。
//
// ⚠️ 仍然值得钉：只要有人把大块改成静态 import、或换回带 elk 的整合包
// （@mermaid-js/mermaid-max / @mermaid-js/layout-elk），1.46 MB 就会回到
// mermaid-sandbox.html 的首屏路径上，而体积预算**拦不住它**（沙箱不在首屏清单里）。
//
// ⚠️ 没构建过（dist 不存在）时跳过 —— 与 bundleBudget 同一口径，单测不该要求先 build。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

// ⚠️ 单测会被复制到 script/tmp-tests/ 下再跑，逐级向上找到带 package.json 的那一级才是真身。
const here = dirname(fileURLToPath(import.meta.url));
function projectDir(): string {
    for (let dir = here, i = 0; i < 6; i++) {
        try {
            readFileSync(resolve(dir, "package.json"), "utf8");
            return dir;
        } catch {
            dir = dirname(dir);
        }
    }
    throw new Error("找不到项目根目录");
}
const DIST = join(projectDir(), "dist", "client");
const ASSETS = join(DIST, "assets");

function distExists(): boolean {
    return existsSync(join(DIST, "index.html"));
}

function sandboxEntry(): string {
    const entry = readdirSync(ASSETS).find(f => /^mermaidSandbox-.*\.js$/.test(f));
    assert.ok(entry, "产物里应该有 mermaid 沙箱入口块（mermaidSandbox-*.js）");
    return entry!;
}

const kb = (file: string): number => statSync(join(ASSETS, file)).size / 1024;

/** 沙箱入口的静态 import/export 目标（Vite 产物形态：from"./xxx.js" / import"./xxx.js"） */
function staticImports(entry: string): string[] {
    const code = readFileSync(join(ASSETS, entry), "utf8");
    return [...new Set([...code.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)].map(m => m[1]))];
}

test("mermaid 13 默认包不再产出 elk 布局块（没有 elk-*.js，首屏与沙箱页也没引用）", t => {
    if (!distExists()) return t.skip("dist 不存在，跳过");
    const elk = readdirSync(ASSETS).filter(f => /^elk-.*\.js$/.test(f));
    assert.deepEqual(
        elk,
        [],
        `产物里出现了 elk 块 ${JSON.stringify(elk)} —— mermaid 13 默认包不带 elk（layout-elk 是可选项）；` +
            "换回 mermaid-max / layout-elk 时请先评估 1.4MB 是否会回到沙箱首页加载路径"
    );
    for (const page of ["index.html", "mermaid-sandbox.html"]) {
        const html = readFileSync(join(DIST, page), "utf8");
        assert.equal(/elk-[A-Za-z0-9_-]+\.js/.test(html), false, `${page} 不该出现 elk 块引用`);
    }
});

test("沙箱入口只静态依赖小核心块，图表/主题/布局块走动态表", t => {
    if (!distExists()) return t.skip("dist 不存在，跳过");
    const entry = sandboxEntry();
    const statics = staticImports(entry);
    assert.ok(statics.length >= 5, `沙箱入口的静态依赖只有 ${statics.length} 个，解析规则可能失效`);
    let total = 0;
    for (const dep of statics) {
        assert.ok(existsSync(join(ASSETS, dep)), `静态依赖 ${dep} 不存在于产物`);
        const size = kb(dep);
        total += size;
        assert.ok(size < 100, `沙箱入口静态依赖 ${dep} 有 ${size.toFixed(0)}KB —— 大块不该被静态引入`);
    }
    assert.ok(total < 120, `沙箱入口静态依赖合计 ${total.toFixed(1)}KB，超过 120KB —— 检查是否把图表/主题块拉成静态了`);

    // modulepreload 列出的就是首屏真要预下载的：只能是入口 + 这些小核心块
    const html = readFileSync(join(DIST, "mermaid-sandbox.html"), "utf8");
    const preloads = [...html.matchAll(/href="\/assets\/([^"]+\.js)"/g)].map(m => m[1]);
    assert.ok(preloads.length >= 1, "mermaid-sandbox.html 应该有 script/modulepreload 引用");
    for (const p of preloads) {
        if (p === entry) continue;
        assert.ok(statics.includes(p), `mermaid-sandbox.html 预加载了 ${p}，但它不在入口的静态依赖里`);
        assert.ok(kb(p) < 100, `mermaid-sandbox.html 预加载的 ${p} 有 ${kb(p).toFixed(0)}KB —— 首屏预加载了不该有的大块`);
    }

    // 动态表：入口里必须有 __vite__mapDeps，且至少一个动态依赖确实是大块，且没被静态引用
    const code = readFileSync(join(ASSETS, entry), "utf8");
    assert.match(code, /__vite__mapDeps/, "图表块应当走 Vite 的动态 import 依赖表");
    const lazy = [...code.matchAll(/"assets\/([A-Za-z0-9_.-]+\.js)"/g)].map(m => m[1]);
    const bigLazy = lazy.filter(f => existsSync(join(ASSETS, f)) && kb(f) > 100);
    assert.ok(
        bigLazy.length >= 1,
        "动态依赖表里应该有 >100KB 的图表/布局块（否则产物形态变了，这条守卫要重看）"
    );
    const idx = readFileSync(join(DIST, "index.html"), "utf8");
    for (const f of bigLazy) {
        assert.equal(statics.includes(f), false, `${f} 既是动态块又被静态 import 了`);
        assert.equal(idx.includes(f), false, `首屏 index.html 不该引用图表块 ${f}`);
    }
});
