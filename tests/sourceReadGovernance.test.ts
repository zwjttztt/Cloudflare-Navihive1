/**
 * R-12 治理守卫：测试读源码必须走统一 helper。
 *
 * 背景：R-04 拆文件期间，noteSql / schemaMigration / copyBlockRemoved 连续三次
 * 因为各自写死 `readFileSync(join(findProjectDir(), "src", ...))` 而假红/假绿。
 * 根目录解析已收敛到 tests/helpers/source.ts；这里禁止新代码再开第二套。
 *
 * 允许的例外：读 `dist/` / `script/` 等非源码产物的 `existsSync` / `readFileSync`
 * 仍可通过 `findProjectDir()` 拼路径（构建产物不参与源码拆分）。
 * 禁止的是**读源码时又自己拼根目录**。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { projectDir, readSrcFile, stripComments } from "./helpers/source";

const TESTS_DIR = join(projectDir(), "tests");

test("测试不得再直接 readFileSync(join(findProjectDir(), ...)) 读源码", () => {
    const files = readdirSync(TESTS_DIR).filter(name => /\.tsx?$/.test(name));
    assert.ok(files.length > 50, `扫到的测试文件只有 ${files.length} 个，路径可能不对`);

    const hits: string[] = [];
    for (const name of files) {
        // 守卫自身的用例名里就写着被禁的写法，跳过自己
        if (name === "sourceReadGovernance.test.ts") continue;
        // 剥注释：本文档自己的说明里就写着被禁的那段写法
        const code = stripComments(readSrcFile(join("tests", name)));
        // 只认「读文件 + findProjectDir」这个组合；存在性检查（existsSync）不在此列。
        if (/readFileSync\(\s*(?:path\.)?join\(\s*findProjectDir\(\)/.test(code)) {
            hits.push(name);
        }
    }
    assert.deepEqual(
        hits,
        [],
        `这些测试还在自己拼根目录读源码，改用 readSrcFile / migrationSource：${hits.join(", ")}`
    );
});

test("统一 helper 本身可用", () => {
    assert.match(readSrcFile("src/API/methods/migration.ts"), /export const MIGRATION_STEPS/);
});
