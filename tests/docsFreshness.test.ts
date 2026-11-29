// tests/docsFreshness.test.ts
// 文档「写死数字 / 行号」守卫（C2，2026-11-29 审查）。
//
// 背景：v39 修了两处文档腐化 —— `docs/architecture.md` 写 `SCHEMA_VERSION = "28"`
// （实际已是 30）、`docs/state-map.md` 写「37 个 hook」（实际早已不是）。修法是把
// 数字换成「去代码里搜关键字」，但**修的是实例，没拦类别** —— 下一个人还会再写一次，
// 而且腐化发生时没有任何东西会红，只有照文档排障的人被误导。
//
// 这个仓库对这类「文档与代码必须一致」的约定一向是用静态守卫钉的
// （`docsIndex.test.ts` / `cssBaselineGuard` / `hardcodedColorGuard` …），
// 这一条只是补上缺的那块。
//
// 拦什么（四种**必然腐化**的形态）：
//   1. `SCHEMA_VERSION` 后跟字面量数字 —— 版本号随功能推进，抄进文档必过期；
//   2. `N 个 hook` / `N 个组件` —— 数量断言，加一个文件就错；
//   3. 源码文件名后紧跟「N 行」（`App.tsx（编排，2388 行）`）—— 行数每天都在变；
//   4. `xxx.ts:123` 这种逐字行号 —— 上下挪十行就指错地方。
//
// 不拦什么（为什么）：
//   · `docs/archive/**` 与带日期/审计/方案/复盘字样的文档是**历史快照**，
//     它们的价值恰恰是「当时是这样」，改它等于伪造历史；
//   · `docs/codes.md` 是一份**台账**（记 `eslint-disable` / 硬编码色的落点），
//     行号就是它的内容本身，不是描述性引用 —— 唯一的显式豁免，见 EXEMPT_FILES。
//
// 正确的写法：不写数值、写「去哪里搜什么」。例：
//   ❌ `SCHEMA_VERSION = "30"`   ✅ 版本号定义在 `migration.ts`（搜索 `SCHEMA_VERSION`）
//   ❌ `worker/index.ts:241`     ✅ `worker/index.ts`（搜 `x-request-id`）

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, relative } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

/** 单测会被复制到 script/tmp-tests/ 下再跑，逐级向上找真身 */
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

/**
 * 历史快照类文档：文件名里带这些词就跳过。
 *
 * 用规则而不是白名单，是因为白名单会腐化 —— 新加一份 `xxx-audit-2026-12-01.md`
 * 而没人记得加进去，它就悄悄不受保护。这里宁可放宽一点：
 * 只有「长期维护、会被当说明书读」的文档才需要被钉住。
 */
const SNAPSHOT_DOC_RE = /(^archive\/)|audit|analysis|plan|review|changelog|options-overview|design|dual-deploy|dependency-upgrade/;

/** 显式豁免：`codes.md` 是台账，行号本身就是内容 */
const EXEMPT_FILES = new Set(["codes.md"]);

interface Rule {
    name: string;
    re: RegExp;
    hint: string;
}

const RULES: Rule[] = [
    {
        name: "SCHEMA_VERSION 写死数值",
        re: /SCHEMA_VERSION\s*[=:]\s*["'`]?\d/,
        hint: "改成「定义在 migration.ts（搜索 SCHEMA_VERSION）」，不要写数字",
    },
    {
        name: "数量断言写死（N 个 hook / N 个组件）",
        re: /\d+\s*个\s*(?:hook|组件)/i,
        hint: "改成「数量不写在这里」并指向真正的清单（如 docs/state-map.md）",
    },
    {
        name: "源码文件行数写死",
        re: /\.(?:ts|tsx|mjs|js)\s*[（(][^）)]*?\d+\s*行/,
        hint: "去掉行数，只留文件名",
    },
    {
        name: "逐字行号引用",
        re: /[\w./-]+\.(?:ts|tsx|mjs|js):\d/,
        hint: "去掉 `:行号`，改成「搜 `关键字`」",
    },
];

/** 收集所有需要守护的文档（相对 docs/ 的路径） */
function livingDocs(): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
                continue;
            }
            if (!entry.name.endsWith(".md")) continue;
            const rel = relative(join(projectDir, "docs"), full).replace(/\\/g, "/");
            if (SNAPSHOT_DOC_RE.test(rel)) continue;
            if (EXEMPT_FILES.has(rel)) continue;
            out.push(rel);
        }
    };
    walk(join(projectDir, "docs"));
    return out.sort();
}

test("docsFreshness：长期文档里不写死版本号 / 数量 / 行号（腐化后 CI 直接红）", () => {
    const docs = livingDocs();
    // 这个断言本身是「守卫还在守东西」的证据：某次重构把 docs/ 挪走或改名，
    // 下面那个循环会一条都扫不到，测试仍然是绿的 —— 那是最坏的一种绿。
    assert.ok(docs.length >= 5, `待扫文档太少（${docs.length} 份），守卫可能已经失效`);

    const violations: string[] = [];
    for (const rel of docs) {
        const text = readFileSync(join(projectDir, "docs", rel), "utf8");
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
            for (const rule of RULES) {
                if (!rule.re.test(lines[i])) continue;
                violations.push(
                    `docs/${rel}:${i + 1}  [${rule.name}]  ${lines[i].trim().slice(0, 120)}\n` +
                        `      → ${rule.hint}`
                );
            }
        }
    }

    assert.deepEqual(
        violations,
        [],
        `文档里出现会腐化的写死内容（共 ${violations.length} 处）：\n${violations.join("\n")}`
    );
});

test("docsFreshness：豁免只给 codes.md（台账），历史快照不进守护范围", () => {
    // 防「豁免越加越多」：EXEMPT_FILES 一旦长出第二项，就有人开始用它当逃生门。
    assert.deepEqual([...EXEMPT_FILES], ["codes.md"]);
    // archive 里的历史 changelog 必须**不**被扫到，否则守卫生效那天要改几十份历史文档
    const docs = livingDocs();
    assert.ok(
        docs.every(d => !d.startsWith("archive/")),
        "docs/archive 不应进入守护范围"
    );
});
