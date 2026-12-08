// script/bundle-report.mjs
// 首屏体积报告：把 index.html 真正引用的 JS/CSS 逐文件列出来（raw + gzip），
// 给 PR review / 发版留一份可比对的快照。
//
// 与 tests/bundleBudget.test.ts 的分工：
//   - 那边是**硬门禁**（超预算直接红）；
//   - 这边是**归因报告**（这次改动到底哪个 chunk 涨了、涨了多少）。
//
// 用法：npm run build && npm run bundle:report
//      输出 artifacts/bundle-report.json，同时打印表格。

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist", "client");
const OUT_DIR = path.join(ROOT, "artifacts");
const INDEX_HTML = path.join(DIST, "index.html");

if (!fs.existsSync(INDEX_HTML)) {
    console.error(`找不到 ${INDEX_HTML}，先跑 npm run build`);
    process.exit(1);
}

const html = fs.readFileSync(INDEX_HTML, "utf8");
const refs = new Set();

// <script type="module" src="/assets/...">
for (const match of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
    if (match[1].startsWith("/assets/")) refs.add(match[1]);
}
// <link rel="modulepreload" href="/assets/..."> 与 <link rel="stylesheet" href="/assets/...">
for (const match of html.matchAll(/<link[^>]+(?:href)=["']([^"']+\.(?:js|css))["']/gi)) {
    if (match[1].startsWith("/assets/")) refs.add(match[1]);
}

const rows = [];
let rawTotal = 0;
let gzipTotal = 0;

for (const ref of [...refs].sort()) {
    const file = path.join(DIST, ref.replace(/^\//, ""));
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file);
    const gzip = zlib.gzipSync(raw, { level: 9 });
    const rawKb = raw.byteLength / 1024;
    const gzipKb = gzip.byteLength / 1024;
    rawTotal += rawKb;
    gzipTotal += gzipKb;
    rows.push({
        file: path.basename(file),
        rawKb: Number(rawKb.toFixed(2)),
        gzipKb: Number(gzipKb.toFixed(2)),
    });
}

// 与 tests/bundleBudget.test.ts 同一组预算（从测试源码解析，避免两处硬编码漂移）
const budgetSource = fs.readFileSync(path.join(ROOT, "tests", "bundleBudget.test.ts"), "utf8");
const numberAfter = (name, fallback) => {
    const match = budgetSource.match(new RegExp(`const\\s+${name}\\s*=\\s*(\\d+)`));
    return match ? Number(match[1]) : fallback;
};
const rawBudget = numberAfter("FIRST_SCREEN_BUDGET_RAW_KB", 928);
const gzipBudget = numberAfter("FIRST_SCREEN_BUDGET_GZIP_KB", 306);

const report = {
    generatedAt: new Date().toISOString(),
    files: rows,
    total: {
        rawKb: Number(rawTotal.toFixed(2)),
        gzipKb: Number(gzipTotal.toFixed(2)),
        rawBudgetKb: rawBudget,
        gzipBudgetKb: gzipBudget,
        rawHeadroomPct: Number((((rawBudget - rawTotal) / rawTotal) * 100).toFixed(1)),
        gzipHeadroomPct: Number((((gzipBudget - gzipTotal) / gzipTotal) * 100).toFixed(1)),
    },
};

fs.mkdirSync(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, "bundle-report.json");
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

console.log("首屏引用（index.html 的 script + modulepreload + stylesheet）：");
for (const row of rows) {
    console.log(
        `  ${String(row.rawKb).padStart(8)} KB  ${String(row.gzipKb).padStart(8)} KB gzip  ${row.file}`
    );
}
console.log(
    `  合计 ${report.total.rawKb} KB / ${report.total.gzipKb} KB gzip ` +
        `（预算 ${rawBudget} / ${gzipBudget}，余量 ${report.total.rawHeadroomPct}% / ${report.total.gzipHeadroomPct}%）`
);
console.log(`报告已写入 ${outFile}`);
