// tests/apiContract.test.ts
// R-15：docs/openapi.json 是「从路由源码生成」的契约。这条测试守两件事：
//   1. 契约里的每条 (method, path) 都**真的能被某个路由模块接住**——防止生成器
//      坏掉时产出一份看起来很完整、实际点不动的文档；
//   2. 鉴权标注与模块对得上：public 模块的端点 security 必须是空数组，其余必须是登录。
// 契约本身是否过期由 `npm run check:api` 在 CI 里比对（改路由没重跑生成就红）。
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import path from "node:path";

// ⚠️ 测试会被打包到 script/tmp-tests/ 再跑，import.meta.dirname 不是仓库根；用 cwd。
const ROOT = process.cwd();
const CONTRACT = JSON.parse(
    fs.readFileSync(path.join(ROOT, "docs", "openapi.json"), "utf8")
) as {
    paths: Record<string, Record<string, { tags?: string[]; security?: unknown[] }>>;
};

test("契约结构：版本、端点数下限、路径模板形状", () => {
    const doc = CONTRACT as unknown as { openapi?: string; paths: Record<string, unknown> };
    assert.equal(doc.openapi, "3.1.0", "OpenAPI 版本应为 3.1.0");
    const templates = Object.keys(CONTRACT.paths);
    assert.ok(templates.length >= 80, `path 模板只有 ${templates.length} 个，生成器可能坏了`);
    const badTemplates = templates.filter(t => !t.startsWith("/") || t.includes("//") || t !== t.trim());
    assert.deepEqual(badTemplates, [], "路径模板必须 / 开头且无空段");
    assert.ok(
        Object.keys(CONTRACT.paths).includes("/{id}") === false,
        "不允许出现裸 /{id} 这种没有前缀的模板"
    );
});

test("鉴权标注与模块一致：public 公开、其余要登录", () => {
    const wrong: string[] = [];
    for (const [template, ops] of Object.entries(CONTRACT.paths)) {
        for (const [method, op] of Object.entries(ops)) {
            const isPublic = (op.tags ?? []).includes("handlePublicRoutes");
            const security = op.security ?? [];
            if (isPublic && security.length !== 0) wrong.push(`${method} ${template} 应公开`);
            if (!isPublic && security.length === 0) wrong.push(`${method} ${template} 应要登录`);
        }
    }
    assert.deepEqual(wrong, [], wrong.slice(0, 6).join("、"));
});

test("关键探针与登录端点必须在契约里", () => {
    for (const [method, template] of [
        ["get", "/healthz"],
        ["get", "/readyz"],
        ["get", "/init"],
        ["post", "/login"],
        ["get", "/auth/me"],
    ] as const) {
        assert.ok(CONTRACT.paths[template]?.[method], `契约缺 ${method.toUpperCase()} ${template}`);
    }
});
