// P2-11：应用侧要从镜像里那份 upgrade-loop.sh 算出期望哈希，写进 spool 请求。
// 这里钉住「算出来的值与仓库脚本一致」这一条 —— 不一致的话宿主机脚本会把每次升级都拒掉。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expectedUpgraderScriptHash, hashUpgraderScript } from "../server/upgrade/spool";

const SCRIPT = join(process.cwd(), "deploy/upgrader/upgrade-loop.sh");

test("P2-11：应用侧期望哈希与仓库脚本逐字节一致", () => {
    const expected = expectedUpgraderScriptHash();
    assert.ok(expected, "应能从 deploy/upgrader/upgrade-loop.sh 算出哈希");
    assert.equal(expected, hashUpgraderScript(readFileSync(SCRIPT)));
    assert.match(expected, /^[0-9a-f]{64}$/);
});
