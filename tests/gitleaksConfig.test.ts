// tests/gitleaksConfig.test.ts
// 守卫 .gitleaks.toml 不再退回「整段 tests/ 放行 + 值里含 example 就放行」的宽白名单。
// 真正的扫描验证在 CI 的 gitleaks 步骤；这里钉住配置文件本身不会被顺手改宽。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readSrcFile, stripComments } from "./helpers/source";

const config = stripComments(readSrcFile(".gitleaks.toml")).replace(/\r\n/g, "\n");

function block(name: "paths" | "regexes"): string {
    // ⚠️ 不能匹配第一个 ]：哨兵正则里有 [a-z0-9_-]，会在字符类中间截断
    const m = config.match(new RegExp(`${name}\\s*=\\s*\\[([\\s\\S]*?)\\n\\]`));
    assert.ok(m, `.gitleaks.toml 应有 allowlist.${name}`);
    return m![1];
}

test("gitleaks 路径白名单只留机器产物，不整段放行 tests/mock/tmp", () => {
    const paths = block("paths");
    assert.match(paths, /package-lock\\\.json/, "lock 文件的 integrity 仍是必要例外");
    for (const broad of ["tests/", "src/API/mock", "tmp-tests"]) {
        assert.equal(paths.includes(broad), false, `不许再把 ${broad} 整段加进白名单`);
    }
    // d1Limits 那条已经改成「值白名单匹配 NAVIHIVE_ 环境变量名」，不该复活成路径豁免
    assert.equal(paths.includes("d1Limits"), false, "环境变量名用值白名单，不要按文件放行");
});

test("gitleaks 值白名单必须整串锚定，不能退回「包含即放行」", () => {
    const regexes = block("regexes");
    // 每条 TOML 数组项末尾有逗号，不能直接用 endsWith("'''")
    const lines = regexes
        .split("\n")
        .map(line => line.trim())
        .filter(line => /^'''.*''',$/.test(line));

    assert.ok(lines.length >= 2, "哨兵值与 NAVIHIVE_ 环境变量名两条都要在");
    for (const line of lines) {
        assert.ok(line.includes("^") && line.includes("$"), `值白名单必须 ^...$ 整串锚定：${line}`);
    }
    assert.match(
        regexes,
        /\(\?i\)\^\(dummy\|fake\|mock\|example\|sample\|placeholder\|redacted\|changeme\|fixture\)/,
        "哨兵前缀列表不能悄悄缩掉，否则假数据会被当成真密钥误报"
    );
    assert.match(regexes, /\^NAVIHIVE_\[A-Z0-9_\]\+\$/, "环境变量名白名单要在");
});
