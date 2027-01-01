// tests/readmeVersion.test.ts
// 2027-01-01 阶段 0 审查发现：README 顶部写「当前版本 v45.2.0」而 package.json 已是
// 46.4.1，且「最近更新」停在同一天 —— 现有 readmeBadges 只校验徽章版本，不校验正文。
// 这里把三处口径钉死：README 当前版本 = package.json = CHANGELOG 顶部，且最近更新
// 第一条必须是最新版本；以后抄漏版本号会在这里直接红。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function projectDir(): string {
    let dir = HERE;
    for (let i = 0; i < 6; i++) {
        try {
            readFileSync(path.join(dir, "package.json"), "utf8");
            return dir;
        } catch {
            dir = path.dirname(dir);
        }
    }
    throw new Error("找不到项目根目录");
}

const ROOT = projectDir();
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    version: string;
};
const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
const changelog = readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");

test("README 当前版本与 package.json 一致", () => {
    assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
    const expected = `当前版本 **v${pkg.version}**`;
    assert.ok(readme.includes(expected), `README 必须写明「${expected}」，实际当前版本：${readme.match(/当前版本 \*\*v[^*]+\*\*/)?.[0] ?? "未找到"}`);
});

test("CHANGELOG 顶部条目与 package.json 版本一致", () => {
    const top = changelog.split(/\r?\n/).find(line => line.startsWith("## "));
    assert.ok(top, "CHANGELOG 缺少 ## 条目");
    assert.ok(
        top.includes(`· v${pkg.version}`),
        `CHANGELOG 顶部应为 v${pkg.version}，实际：${top}`
    );
});

test("README 最近更新第一条是最新版本，避免正文与标题各说各话", () => {
    const first = readme.match(/^- \*\*v(\d+\.\d+\.\d+)\*\*/m);
    assert.ok(first, "README「最近更新」缺少 - **vX.Y.Z** 条目");
    assert.equal(first[1], pkg.version, "README「最近更新」第一条必须是最新版本");
});
