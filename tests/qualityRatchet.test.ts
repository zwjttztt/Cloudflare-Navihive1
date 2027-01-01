// tests/qualityRatchet.test.ts
// 阶段 1 质量棘轮（2027-01-01）：防止「专项治理时降下来，下个版本又涨回去」。
//
// 四项都是只许降不许升的棘轮：
//   1. react-hooks/exhaustive-deps 显式豁免：18 → 10（改为 ref / 稳定依赖 / 模块级纯函数；
//      余下 10 处是首屏挂载型 effect、AI 内容指纹依赖、api 单例故意留依赖等有意取舍，
//      再往下压会顶破首屏 index 的 5% 余量线，见 v46.7.0 预算复测）；
//   2. 读源码/配置做**断言**的测试文件数：35（v46.7.0 审查修正：原先用 `readFileSync\(`
//      一刀切数到了 132，但其中 ~97 个只是 `projectDir()` helper 里的
//      `readFileSync(resolve(dir, "package.json"))`——那不是源码耦合，是定位仓库根。
//      精确口径只算真正读了 src/ worker/ server/ shared/ docs/ 等路径做断言的文件）；
//   3. >1000 行的 src 文件数：13（大文件拆分只许减不许增）；
//   4. 单文件行数上限：2500（App.tsx 当前 2485，给拆分留明确的硬天花板）。
// 降基线必须连同对应改动一起提交并写明理由，不能静默放宽。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

function walk(dir: string, accept: (name: string) => boolean): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...walk(full, accept));
        else if (accept(e.name)) out.push(full);
    }
    return out;
}

const srcFiles = walk(path.join(ROOT, "src"), n => n.endsWith(".ts") || n.endsWith(".tsx"));
const testFiles = walk(path.join(ROOT, "tests"), n => /\.test\.tsx?$/.test(n));

const BASE = {
    hookDisables: 10,
    sourceAssertionTests: 35,
    largeFiles: 13,
    maxFileLines: 2500,
};

test("react-hooks/exhaustive-deps 显式豁免只许降不许升（基线 10）", () => {
    const hits: string[] = [];
    for (const f of srcFiles) {
        const text = readFileSync(f, "utf8");
        const count = (text.match(/eslint-disable[^\n]*react-hooks\/exhaustive-deps/g) ?? []).length;
        for (let i = 0; i < count; i++) hits.push(path.relative(ROOT, f).split(path.sep).join("/"));
    }
    assert.ok(
        hits.length <= BASE.hookDisables,
        `hook 豁免 ${hits.length} > 基线 ${BASE.hookDisables}：${hits.join(", ")}`
    );
});

test("读源码/配置做断言的测试文件数只许降不许升（基线 35，精确口径）", () => {
    const hits: string[] = [];
    for (const f of testFiles) {
        if (path.basename(f) === "qualityRatchet.test.ts") continue;
        const text = readFileSync(f, "utf8");
        // 精确口径：排除 projectDir() 里的 `readFileSync(resolve(dir, "package.json"))`，
        // 只算真正读了 src/ worker/ server/ shared/ 等源码/配置路径做断言的调用。
        const reads = [
            ...text.matchAll(
                /(?:readSrcFile|readIndexCss|readFileSync)\s*\(\s*(?:path\.)?(?:join|resolve)\s*\([^)]*\)/g
            ),
        ].map(m => m[0]);
        const hasRealRead = reads.some(r =>
            /(src|worker|server|shared|docs|index\.css|CHANGELOG|README|Dockerfile|docker-compose|\.github|precache|public)/.test(r)
        );
        const onlyPkg = reads.length > 0 && reads.every(r => /package\.json/.test(r));
        if (hasRealRead && !onlyPkg) hits.push(path.basename(f));
    }
    assert.ok(
        hits.length <= BASE.sourceAssertionTests,
        `源码/配置断言测试 ${hits.length} > 基线 ${BASE.sourceAssertionTests}`
    );
});

test("大文件数量与单文件行数天花板不回退（>1000 行 ≤ 13，单文件 ≤ 2500 行）", () => {
    let large = 0;
    let maxLines = 0;
    let maxFile = "";
    for (const f of srcFiles) {
        const lines = readFileSync(f, "utf8").split("\n").length;
        if (lines > 1000) large += 1;
        if (lines > maxLines) {
            maxLines = lines;
            maxFile = path.relative(ROOT, f).split(path.sep).join("/");
        }
    }
    assert.ok(large <= BASE.largeFiles, `>1000 行文件 ${large} > 基线 ${BASE.largeFiles}`);
    assert.ok(
        maxLines <= BASE.maxFileLines,
        `最大文件 ${maxFile} ${maxLines} 行 > 天花板 ${BASE.maxFileLines} 行`
    );
});
