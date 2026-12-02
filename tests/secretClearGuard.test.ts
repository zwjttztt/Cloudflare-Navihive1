// 审计 P2-5：解密失败不能变成「用户一保存就永久清掉原凭据」。
// 这里用最小 D1 替身钉住三条写路径：setConfig / setConfigs / deleteConfig ——
// 库里密文在当前密钥环解不开时，全部必须拒绝，且**不修改库里的原始密文**。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NavigationAPI } from "../src/API/navigationApi";
import { encryptSecret } from "../src/API/crypto";
import { WEBDAV_PASSWORD_KEY } from "../src/API/configKeys";

function makeDb(initial: Record<string, string> = {}) {
    const rows = new Map<string, string>(Object.entries(initial));
    const writes: string[] = [];
    const db = {
        rows,
        writes,
        prepare(sql: string) {
            let args: unknown[] = [];
            const stmt = {
                bind: (...values: unknown[]) => {
                    args = values;
                    return stmt;
                },
                first: async <T>() => {
                    const compact = sql.replace(/\s+/g, " ").trim();
                    if (compact.startsWith("SELECT value FROM configs")) {
                        const key = args[0] as string;
                        return rows.has(key) ? ({ value: rows.get(key) } as unknown as T) : (null as T);
                    }
                    throw new Error(`假 D1 不支持这条 SQL: ${compact.slice(0, 60)}`);
                },
                run: async () => {
                    const compact = sql.replace(/\s+/g, " ").trim();
                    if (compact.startsWith("INSERT INTO configs")) {
                        const [key, stored] = args as [string, string];
                        writes.push(key);
                        rows.set(key, stored);
                        return { success: true };
                    }
                    if (compact.startsWith("DELETE FROM configs")) {
                        const key = args[0] as string;
                        writes.push(key);
                        rows.delete(key);
                        return { success: true };
                    }
                    throw new Error(`假 D1 不支持这条 SQL: ${compact.slice(0, 60)}`);
                },
            };
            return stmt;
        },
    };
    return db;
}

/** 用「旧密钥」写一份密文到库里；再用「新密钥」的 API 去清空 —— 模拟换密钥后的场景 */
async function makeStaleDb(key: string): Promise<ReturnType<typeof makeDb>> {
    const db = makeDb();
    const api = new NavigationAPI({ DB: db, AUTH_SECRET: "old-secret-for-test-123456" } as never);
    db.rows.set(key, await encryptSecret("原密码", api.keyring));
    db.writes.length = 0;
    return db;
}

function makeApi(db: ReturnType<typeof makeDb>) {
    return new NavigationAPI({ DB: db, AUTH_SECRET: "new-secret-for-test-654321" } as never);
}

test("setConfig('')：库里密文解不开 → 拒绝覆盖，原密文一字不动", async () => {
    const db = await makeStaleDb(WEBDAV_PASSWORD_KEY);
    const before = db.rows.get(WEBDAV_PASSWORD_KEY);
    const api = makeApi(db);

    assert.equal(await api.setConfig(WEBDAV_PASSWORD_KEY, ""), false);
    assert.equal(db.rows.get(WEBDAV_PASSWORD_KEY), before, "旧密文不能被空串覆盖");
    assert.deepEqual(db.writes, [], "连 SQL 都不该发");
});

test("setConfigs({ key: '' })：批写也必须被同一道闸拦住", async () => {
    const db = await makeStaleDb(WEBDAV_PASSWORD_KEY);
    const before = db.rows.get(WEBDAV_PASSWORD_KEY);
    const api = makeApi(db);

    assert.equal(await api.setConfigs({ [WEBDAV_PASSWORD_KEY]: "" }), false);
    assert.equal(db.rows.get(WEBDAV_PASSWORD_KEY), before);
    assert.deepEqual(db.writes, []);
});

test("deleteConfig：解不开的旧密文不许被删（UI 清空口令会走 DELETE）", async () => {
    const db = await makeStaleDb(WEBDAV_PASSWORD_KEY);
    const before = db.rows.get(WEBDAV_PASSWORD_KEY);
    const api = makeApi(db);

    assert.equal(await api.deleteConfig(WEBDAV_PASSWORD_KEY), false);
    assert.equal(db.rows.get(WEBDAV_PASSWORD_KEY), before);
    assert.deepEqual(db.writes, []);
});

test("密钥没换时，显式清空照旧生效（不能把正常清空也堵死）", async () => {
    const db = makeDb();
    const api = new NavigationAPI({ DB: db, AUTH_SECRET: "same-secret-for-test-123" } as never);
    db.rows.set(WEBDAV_PASSWORD_KEY, await encryptSecret("原密码", api.keyring));
    db.writes.length = 0;

    assert.equal(await api.setConfig(WEBDAV_PASSWORD_KEY, ""), true);
    assert.deepEqual(db.writes, [WEBDAV_PASSWORD_KEY], "正常清空必须放行");
});

test("非敏感配置键不受影响（空串照常写入）", async () => {
    const db = makeDb();
    const api = makeApi(db);
    db.rows.set("site.title", "旧标题");

    assert.equal(await api.setConfig("site.title", ""), true);
    assert.equal(db.rows.get("site.title"), "");
});
