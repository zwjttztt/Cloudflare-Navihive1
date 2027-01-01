// script/coverageByFile.mjs
// 按文件打印覆盖率短板（阶段 1 可观测性补充）。
//
// 为什么需要它：全局地板（行 85 / 分支 85 / 函数 70）很容易被大量纯函数模块抬绿，
// 而 App.tsx 函数覆盖 12.9%、SiteSettingsModal 52.9% 这类大组件短板会被平均掉。
// 这里不卡门（避免大文件改动动不动假红），只把「按文件函数/分支最低」和
// 「>1000 行大文件的覆盖率」原样打印到 CI 日志，让拆分优先级有据可查。
//
// 用法：npm run coverage:by-file（需先跑过 check:coverage 或 coverage 生成 summary）

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SUMMARY = path.join(ROOT, "coverage", "coverage-summary.json");

if (!fs.existsSync(SUMMARY)) {
    console.error("没有 coverage/coverage-summary.json —— 先跑 npm run check:coverage");
    process.exit(1);
}
// 与 script/coverage.mjs 的 EXCLUDE 对齐：被门禁排除的入口/纯类型文件不进短板榜，
// 否则 server/entry.ts(0%)、src/main.tsx(0%) 会永远霸榜，掩盖真正该拆的组件。
const EXCLUDE = new Set([
    "server/entry.ts",
    "src/main.tsx",
    "src/mermaidSandbox.ts",
    "src/API/responses.ts",
    "src/API/schema.ts",
    "src/types.ts",
    "worker/types.ts",
    "worker/routes/types.ts",
    "src/components/notes/notesPageCtx.ts",
]);

const summary = JSON.parse(fs.readFileSync(SUMMARY, "utf8"));
const rows = Object.entries(summary)
    .filter(([file]) => file !== "total")
    .map(([file, v]) => {
        const rel = path.relative(ROOT, file).split(path.sep).join("/");
        return { rel, v };
    })
    .filter(({ rel }) => !EXCLUDE.has(rel))
    .map(({ rel, v }) => {
        const lines = v?.lines ?? { total: 0, pct: 0 };
        const branches = v?.branches ?? { total: 0, pct: 0 };
        const functions = v?.functions ?? { total: 0, pct: 0 };
        return {
            file: rel,
            linesTotal: lines.total ?? 0,
            linesPct: lines.pct ?? 0,
            branchesPct: branches.pct ?? 0,
            functionsPct: functions.pct ?? 0,
        };
    })
    .filter(r => r.linesTotal >= 200);

if (rows.length === 0) {
    console.error("summary 里没有 ≥200 行的文件，覆盖率数据可能没重映射（别拿 bundle 当结论）");
    process.exit(1);
}

const fmt = n => `${n.toFixed(1)}%`.padStart(6);
console.log(`按文件覆盖率短板（统计 ${rows.length} 个 ≥200 行文件；仅报告，不阻断）`);
console.log("-".repeat(96));
console.log("函数覆盖最低 15 个：");
for (const r of rows.slice().sort((a, b) => a.functionsPct - b.functionsPct).slice(0, 15)) {
    console.log(`${fmt(r.functionsPct)} funcs  ${fmt(r.branchesPct)} branch  ${fmt(r.linesPct)} lines  ${String(r.linesTotal).padStart(5)} 行  ${r.file}`);
}
console.log("-".repeat(96));
console.log("≥1000 行大文件的覆盖率（拆分优先级参考）：");
for (const r of rows.filter(x => x.linesTotal >= 1000).sort((a, b) => b.linesTotal - a.linesTotal)) {
    console.log(`${fmt(r.functionsPct)} funcs  ${fmt(r.branchesPct)} branch  ${fmt(r.linesPct)} lines  ${String(r.linesTotal).padStart(5)} 行  ${r.file}`);
}
