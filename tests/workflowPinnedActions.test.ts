// tests/workflowPinnedActions.test.ts
// N2：所有第三方 action 必须 pin 到 40 位 commit SHA。
//
// ci.yml:45-48 自己写明了威胁模型——「某个第三方 action 被投毒时，它能拿着
// GITHUB_TOKEN 往 main 推提交」。权限最小化已经做了，但可变 tag（@v4）能被
// 重定向到恶意代码，在持有 CLOUDFLARE_API_TOKEN / packages:write 的 job 里执行。
// 这条守卫把「pin SHA」从一次性操作变成机械约束。

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function findProjectDir(): string {
    for (let dir = dirname(fileURLToPath(import.meta.url)), i = 0; i < 6; i++) {
        try {
            readFileSync(resolve(dir, "package.json"), "utf8");
            return dir;
        } catch {
            dir = dirname(dir);
        }
    }
    throw new Error("找不到项目根目录");
}

const root = findProjectDir();
const wfDir = join(root, ".github", "workflows");

test("全部 workflow 的第三方 action 都 pin 到 40 位 SHA", () => {
    const files = readdirSync(wfDir).filter(f => f.endsWith(".yml") || f.endsWith(".yaml"));
    assert.ok(files.length > 0, "没扫到任何 workflow，守卫口径坏了");

    const offenders: string[] = [];
    let pinned = 0;
    for (const file of files) {
        const lines = readFileSync(join(wfDir, file), "utf8").split("\n");
        lines.forEach((line, i) => {
            const m = line.match(/uses:\s*(\S+)/);
            if (!m) return;
            const ref = m[1];
            // 本地 action / docker:// 不适用
            if (ref.startsWith("./") || ref.startsWith("docker://")) return;
            const sha = ref?.split("@")[1] ?? "";
            if (/^[0-9a-f]{40}$/.test(sha)) {
                pinned++;
            } else {
                offenders.push(`${file}:${i + 1} -> ${ref}`);
            }
        });
    }
    assert.ok(pinned >= 20, `只扫到 ${pinned} 个已 pin 的 action，守卫或 workflow 结构变了`);
    assert.deepEqual(offenders, [], `这些 action 仍用可变 tag，可被上游重定向：\n  ${offenders.join("\n  ")}`);
});

test("ci.yml 的供应链威胁模型注释还在（别在重构时把背景删掉）", () => {
    const ci = readFileSync(join(wfDir, "ci.yml"), "utf8");
    assert.ok(ci.includes("GITHUB_TOKEN"), "威胁模型注释不该被删 —— 它解释为什么要 pin SHA");
});
