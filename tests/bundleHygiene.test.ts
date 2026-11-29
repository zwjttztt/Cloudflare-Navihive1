// tests/bundleHygiene.test.ts
// 「生产包里不该有的东西」守卫（C3，2026-11-29 审查）。
//
// 背景：`src/API/mock.ts` 有 1703 行（演示模式的整套内存实现），它**被
// `src/App.tsx` 静态 import**，靠的是这一行在编译期被折叠：
//
//   const api = isDevEnvironment && !useRealApi ? new MockNavigationClient() : new NavigationClient(…);
//
// 现在确实是摇掉了 —— 2026-11-29 实测 `dist/client/assets/*.js` 里搜不到
// `演示模式不发 HTTP 请求`。但这个结论**没有任何东西在守**，而它很脆：
// 只要有谁把 `MockNavigationClient` 用在 `instanceof`、放进非 DEV 分支、
// 或者给它加一句静态初始化副作用，整个 1703 行就会进首屏 —— 表现只是
// 「`bundleBudget` 红了一条、数字不好看」，没人知道是 mock 进来了。
//
// 这和 v39 踩过的坑**完全同型**：`noteWikiLink.ts` 是 barrel，把 `markdown-it`
// （+106 KB）拖进了首屏，也是靠人去看产物才发现的。那次之后我们记住了
// 「首屏模块不要碰 barrel」，这次把「首屏不要碰 mock」也钉住。
//
// 两道闸：
//   A. 源码级：只有 `src/App.tsx` 允许**值**导入 `API/mock`（其余一律 `import type`）——
//      这一道在所有环境下都会跑，包括 CI 里 `npm test` 早于 `npm run build` 的时候；
//   B. 产物级：dist 存在时，断言 js 里不含 mock 的独有字符串 —— 这一道能抓出
//      「源码看着没问题、打包器还是把它拉进来了」的情况（比如 barrel 或副作用）。
//      dist 不存在时**打印原因**再跳过，不静默。

import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, relative } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

function findProjectDir(): string {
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

const projectDir = findProjectDir();

/** 允许**值**导入 mock 的唯一个文件：它是「DEV 才用 mock」这条分支的所在地 */
const VALUE_IMPORT_ALLOWED = new Set(["src/App.tsx"]);

/** mock 独有的字符串：用来判断产物里到底有没有它（挑的是会原样进包的错误文案） */
const MOCK_MARKER = "演示模式不发 HTTP 请求";

function walkSource(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            walkSource(full, out);
            continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        out.push(full);
    }
    return out;
}

test("bundleHygiene：只有 App.tsx 允许值导入 API/mock，其余必须是 import type", () => {
    const files = walkSource(join(projectDir, "src"));
    assert.ok(files.length > 100, `扫描到的源文件太少（${files.length}），守卫可能已经失效`);

    const violations: string[] = [];
    for (const full of files) {
        const rel = relative(projectDir, full).replace(/\\/g, "/");
        if (VALUE_IMPORT_ALLOWED.has(rel)) continue;
        const text = readFileSync(full, "utf8");
        // 只看「从 mock 模块导入」且**没写 type 关键字**的那一行。
        // `import type { … }` 与行内 `import { type … }` 都算类型导入，放行。
        const re = /^\s*import\s+(?!type\b)\{([^}]*)\}\s*from\s*["'][^"']*\/mock["'];?/gm;
        for (const match of text.matchAll(re)) {
            const names = match[1] ?? "";
            // 行内 `{ type Foo }` 整体都是类型 → 不算值导入
            const valueNames = names
                .split(",")
                .map(n => n.trim())
                .filter(n => n.length > 0 && !n.startsWith("type "));
            if (valueNames.length === 0) continue;
            violations.push(`${rel}：${match[0].trim()}`);
        }
    }

    assert.deepEqual(
        violations,
        [],
        "以下文件以「值导入」引入了 1703 行的 src/API/mock.ts。\n" +
            "只要它们在首屏图里，整份 mock 就会进生产包（tree-shaking 不再兜得住）。\n" +
            "只用在类型位置的话请改成 `import type { … }`：\n" +
            violations.join("\n")
    );
});

test("bundleHygiene：构建产物里不含 mock 的实现（dist 存在时才校验）", (t: TestContext) => {
    const assetsDir = join(projectDir, "dist", "client", "assets");
    if (!existsSync(assetsDir)) {
        // 不静默跳过：CI 里 `npm test` 跑在 `npm run build` 之前，这条会跳过；
        // 本地全门禁（先 build 再 test）会真正执行它。跳过时把原因打出来。
        console.log(`  ⏭  跳过：${assetsDir} 不存在（先 npm run build 才会校验产物）`);
        t.skip("dist 未构建");
        return;
    }

    const hits: string[] = [];
    for (const entry of readdirSync(assetsDir)) {
        if (!entry.endsWith(".js")) continue;
        const full = join(assetsDir, entry);
        if (statSync(full).size === 0) continue;
        if (readFileSync(full, "utf8").includes(MOCK_MARKER)) hits.push(entry);
    }

    assert.deepEqual(
        hits,
        [],
        `生产产物里出现了 mock 的独有字符串「${MOCK_MARKER}」，说明 src/API/mock.ts 被整份打进了包：\n` +
            hits.map(h => `  · ${h}`).join("\n") +
            "\n检查 src/App.tsx 里那个 `isDevEnvironment && !useRealApi` 三元是否被改成了运行期判断，\n" +
            "或有别的模块以值的形式依赖了 MockNavigationClient。"
    );
});
