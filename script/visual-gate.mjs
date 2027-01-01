// script/visual-gate.mjs
// CI 里读最近一次视觉回归的 summary.json，按 script/visualGate.mjs 的口径放行/阻断。
//
// 用法：node script/visual-gate.mjs
// 读取 artifacts/visual-regression/<最新时间戳>/summary.json（视觉回归脚本每次运行落一份，
// 目录名按 ISO 时间戳生成，字典序最大即最新）。退出码 0 = 放行（一致，或仅几何差异观察），
// 1 = 阻断（脚本中断 / 页面报错 / 缺证据 / 缺基线 / 损坏 / 0 用例）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decideVisualGate } from "./visualGate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const ARTIFACT_ROOT = path.join(ROOT, "artifacts", "visual-regression");

function latestSummaryPath() {
    if (!fs.existsSync(ARTIFACT_ROOT)) return null;
    const dirs = fs
        .readdirSync(ARTIFACT_ROOT, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort()
        .reverse();
    for (const name of dirs) {
        const file = path.join(ARTIFACT_ROOT, name, "summary.json");
        if (fs.existsSync(file)) return file;
    }
    return null;
}

function main() {
    const file = latestSummaryPath();
    if (!file) {
        console.error(
            "[visual-gate] 阻断：找不到 artifacts/visual-regression/*/summary.json —— 视觉回归没跑或没落证据"
        );
        process.exit(1);
    }
    let summary;
    try {
        summary = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        console.error(`[visual-gate] 阻断：summary.json 解析失败（${file}）：${error?.message || error}`);
        process.exit(1);
    }
    const verdict = decideVisualGate(summary);
    const stamp = path.basename(path.dirname(file));
    if (verdict.ok) {
        console.log(`[visual-gate] 放行（${verdict.kind}，${stamp}）：${verdict.message}`);
        process.exit(0);
    }
    console.error(`[visual-gate] 阻断（${stamp}）：${verdict.message}`);
    const cases = Array.isArray(summary?.cases) ? summary.cases : [];
    for (const c of cases.filter(x => x && x.error).slice(0, 8)) {
        console.error(`  - ${c.case}：${c.error}`);
    }
    process.exit(1);
}

main();
