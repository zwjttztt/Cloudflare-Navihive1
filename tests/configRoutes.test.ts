// tests/configRoutes.test.ts
// 配置路由（worker/routes/config.ts，161 行）的行为用例。
//
// 这一组守的是三道门槛，写反了都不报错：
//   1. **全站外观只有站点所有者能改** —— 三个写分支（批量 / 单键 / 删除）各判一次，
//      漏一个就等于「普通账号能改站名和主题」。以前只靠前端把入口藏起来，服务端没管；
//   2. **管理员凭据不许从配置接口走** —— 读、写、删、批量都要挡，
//      否则「改配置」就成了绕过「校验当前密码」的改密后门；
//   3. **写配置有单独的限速闸门**，且读接口不能被它误伤（翻几页把人锁住就没法用了）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleConfigRoutes } from "../worker/routes/config";
import { errorResponse } from "../worker/lib/apiError";
import { endpointBucket } from "../worker/loginGuard";
import type { RouteCtx } from "../worker/routes/types";
import type { NavigationAPI } from "../src/API/navigationApi";
import { errorBody } from "./helpers/apiErrorBody";

const HOST = "https://nav.example.com";
const IP = "203.0.113.1";

interface Log {
    setConfigs: Array<Record<string, string>>;
    setConfig: Array<{ key: string; value: string }>;
    deleted: string[];
    guardChecks: number;
}

interface Options {
    /** 是否站点所有者（全站外观的写入权限） */
    owner?: boolean;
    /** 让写闸门直接判定为「已限住」（返回 429） */
    limitWrites?: boolean;
    /** setConfigs 的返回 */
    setConfigsOk?: boolean;
    /** getConfigs 返回的配置（默认只有站点标题） */
    configs?: Record<string, string>;
}

/** 闸门记录存在这个键下；闸门自己也会回写它，日志里要把它滤掉 */
const GUARD_KEY = "auth.configGuard";

function makeApi(log: Log, o: Options, bucket: string): NavigationAPI {
    return {
        getCurrentUserId: () => 1,
        canManageSharedConfigs: async () => o.owner ?? true,
        getConfigs: async () => o.configs ?? { "site.title": "导航站" },
        getConfig: async (key: string) => {
            // 写闸门读的就是这一个键：给一段「正在锁定期」的记录即视为被限住
            if (o.limitWrites && key === GUARD_KEY) {
                return JSON.stringify({
                    version: 2,
                    buckets: {
                        [bucket]: { count: 999, until: Date.now() + 60_000, seen: Date.now() },
                    },
                });
            }
            return null;
        },
        setConfigs: async (configs: Record<string, string>) => {
            log.setConfigs.push(configs);
            return o.setConfigsOk ?? true;
        },
        setConfig: async (key: string, value: string) => {
            // 闸门自己回写计数也走 setConfig，混进日志会让「一项都不该写」的断言失真
            if (key !== GUARD_KEY) log.setConfig.push({ key, value });
            return true;
        },
        deleteConfig: async (key: string) => {
            log.deleted.push(key);
            return true;
        },
    } as unknown as NavigationAPI;
}

async function call(
    path: string,
    method: string,
    o: Options = {},
    body?: unknown
): Promise<{ res: Response | null; log: Log }> {
    const log: Log = { setConfigs: [], setConfig: [], deleted: [], guardChecks: 0 };
    const request = new Request(`${HOST}/api/${path}`, {
        method,
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": IP },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const ctx = {
        request,
        env: {},
        url: new URL(request.url),
        path,
        method,
        api: makeApi(log, o, endpointBucket(request, 1, false)),
        ip: IP,
        trustXFF: false,
        trustXRealIp: false,
        secureCookie: true,
        currentJti: "jti-1",
        currentTokenExp: 0,
    } as unknown as RouteCtx;
    // ⚠️ 与 worker/index.ts 的外层兜底一致：路由里抛的 ApiError 在真实运行时由
    // index.ts 的 catch 接 errorResponse 翻译成结构化 JSON（见 dataRoutes.test.ts
    // 同一处的说明）。测试的 dispatch 不套这一层的话，「管理员凭据不可读取」这条
    // 403 在测试里会变成抛异常而不是响应。
    const res = await (async () => {
        try {
            return await handleConfigRoutes(ctx);
        } catch (error) {
            return errorResponse(error);
        }
    })();
    return { res, log };
}

const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

// ---------------- 读 ----------------

test("GET configs：原样返回，不经过写闸门", async () => {
    const { res } = await call("configs", "GET");
    assert.equal(res?.status, 200);
    assert.deepEqual(await json(res!), { "site.title": "导航站" });
});

test("GET configs：加密键（WebDAV / AI / 备份口令）只回空串占位", async () => {
    // R-09（2026-12-09）：浏览器出口把加密键抹成空串，真值只走单条读取。
    // 注意服务端内部的 api.getConfigs() 仍返回明文（自动备份要用），脱敏只在这一层。
    const { res } = await call("configs", "GET", {
        configs: {
            "site.title": "导航站",
            "webdav.password": "dav-secret",
            "webdav.backupPassword": "backup-secret",
            "ai.apiKey": "sk-secret",
            "webdav.url": "https://dav.example.com",
        },
    });
    const body = await json(res!);
    assert.equal(body["webdav.password"], "", "WebDAV 口令不能下发明文");
    assert.equal(body["webdav.backupPassword"], "", "备份口令不能下发明文");
    assert.equal(body["ai.apiKey"], "", "AI 密钥不能下发明文");
    assert.equal(body["webdav.url"], "https://dav.example.com", "非密钥配置照常返回");
});

test("GET configs/auth.xxx：管理员凭据不可读取（拿到配置不等于拿到密码）", async () => {
    const { res } = await call("configs/auth.passwordHash", "GET");
    assert.equal(res?.status, 403);
});

test("GET configs/xxx：回键与值", async () => {
    const { res } = await call("configs/site.title", "GET");
    const body = await json(res!);
    assert.equal(body.key, "site.title");
});

// ---------------- 批量写 ----------------

test("configs/batch：整批一次写完，并回报条数", async () => {
    const { res, log } = await call("configs/batch", "POST", {}, { configs: { a: "1", b: "2" } });
    assert.equal(res?.status, 200);
    assert.deepEqual(log.setConfigs, [{ a: "1", b: "2" }]);
    assert.equal((await json(res!)).saved, 2);
});

test("configs/batch：空批次直接成功，不去空转一次写库", async () => {
    const { res, log } = await call("configs/batch", "POST", {}, { configs: {} });
    assert.equal(res?.status, 200);
    assert.equal(log.setConfigs.length, 0);
    assert.equal((await json(res!)).saved, 0);
});

test("configs/batch：含全站共享键且不是所有者 → 403，且一项都不写", async () => {
    // 注意键的归属：site.* 是「每人一份的外观」、webdav.* / ai.* 是账号私有，
    // 这两类普通账号本来就能改；真正的全站共享键是除此之外那些（如巡检开关）。
    const { res, log } = await call(
        "configs/batch",
        "POST",
        { owner: false },
        { configs: { "link.healthSync": "1", "webdav.url": "https://dav.example" } }
    );
    assert.equal(res?.status, 403);
    assert.equal(log.setConfigs.length, 0, "被拒了就不能只写「不受限的那部分」—— 半套写入更难收拾");
});

test("configs/batch：全是账号自己的键（site.* / webdav.*）时普通账号也能写", async () => {
    const { res, log } = await call(
        "configs/batch",
        "POST",
        { owner: false },
        { configs: { "site.title": "我自己的站名", "webdav.url": "https://dav.example" } }
    );
    assert.equal(res?.status, 200, "改自己的外观不该被拦");
    assert.equal(log.setConfigs.length, 1);
});

test("configs/batch：管理员凭据不许从这里改（否则绕过「校验当前密码」）", async () => {
    const { res, log } = await call("configs/batch", "POST", {}, { configs: { "auth.username": "x" } });
    assert.equal(res?.status, 403);
    assert.equal(log.setConfigs.length, 0);
});

test("configs/batch：值不是字符串 → 400，并指名是哪个键", async () => {
    const { res, log } = await call("configs/batch", "POST", {}, { configs: { ok: "1", bad: 42 } });
    assert.equal(res?.status, 400);
    const batch = await errorBody(res!);
    assert.equal(batch.code, "bad_request");
    assert.ok(batch.message.includes("bad"), "要说清是哪个键不合法");
    assert.equal(log.setConfigs.length, 0);
});

test("configs/batch：写闸门拦住时返回 429，且不写库", async () => {
    const { res, log } = await call(
        "configs/batch",
        "POST",
        { limitWrites: true },
        { configs: { a: "1" } }
    );
    assert.equal(res?.status, 429);
    assert.equal(log.setConfigs.length, 0);
});

// ---------------- 单键写 ----------------

test("PUT 全站共享键：非所有者 → 403（以前只靠前端藏入口，服务端没管）", async () => {
    const { res, log } = await call(
        "configs/link.healthSync",
        "PUT",
        { owner: false },
        { value: "1" }
    );
    assert.equal(res?.status, 403);
    assert.equal(log.setConfig.length, 0);
});

test("PUT 全站共享键：所有者可写", async () => {
    const { res, log } = await call("configs/link.healthSync", "PUT", { owner: true }, { value: "1" });
    assert.equal(res?.status, 200);
    assert.deepEqual(log.setConfig, [{ key: "link.healthSync", value: "1" }]);
});

test("PUT configs/auth.xxx：一律 403（要改密请走校验当前密码的接口）", async () => {
    const { res, log } = await call("configs/auth.username", "PUT", { owner: true }, { value: "x" });
    assert.equal(res?.status, 403);
    assert.equal(log.setConfig.length, 0);
});

test("PUT configs/webdav.xxx：账号私有配置，普通账号也能改", async () => {
    const { res, log } = await call(
        "configs/webdav.url",
        "PUT",
        { owner: false },
        { value: "https://dav.example" }
    );
    assert.equal(res?.status, 200);
    assert.deepEqual(log.setConfig, [{ key: "webdav.url", value: "https://dav.example" }]);
});

test("PUT configs/xxx：值不是非空字符串 → 400（验证发生在写库之前）", async () => {
    const { res, log } = await call("configs/site.title", "PUT", {}, { value: 123 });
    assert.equal(res?.status, 400);
    assert.equal(log.setConfig.length, 0, "先写库再说「不合法」就晚了");
});

// ---------------- 删 ----------------

test("DELETE configs/auth.xxx：不许删（避免悄悄退化回默认密码）", async () => {
    const { res, log } = await call("configs/auth.username", "DELETE");
    assert.equal(res?.status, 403);
    assert.equal(log.deleted.length, 0);
});

test("DELETE 全站共享键：非所有者 → 403（删除也是写，同样要过这道门槛）", async () => {
    const { res, log } = await call("configs/link.healthSync", "DELETE", { owner: false });
    assert.equal(res?.status, 403);
    assert.equal(log.deleted.length, 0);
});

test("DELETE configs/xxx：所有者可删", async () => {
    const { res, log } = await call("configs/link.healthSync", "DELETE", { owner: true });
    assert.equal(res?.status, 200);
    assert.deepEqual(log.deleted, ["link.healthSync"]);
});

// ---------------- 空值契约：batch 收空串、单键拒空串 ----------------
// 备份里「未设置」的配置就是空字符串（如 site.iconApi: ""）。覆盖恢复走服务端
// 批量写入（收空串）；合并导入曾经逐键 setConfig，撞上第一个空配置就 400
// 「配置值不能为空且必须是字符串」，整个合并恢复报废（2026-10-15 用户实测）。
// 修复 = 合并导入改走 batch。这组用例钉住两条路由的契约差，防有人「统一」掉。

test("batch 允许空字符串值（「未设置」的配置恢复成空是合法语义）", async () => {
    const { res, log } = await call("configs/batch", "POST", { owner: true }, {
        configs: { "site.iconApi": "", "site.customCss": "" },
    });
    assert.equal(res?.status, 200);
    assert.deepEqual(log.setConfigs, [{ "site.iconApi": "", "site.customCss": "" }]);
    assert.equal(log.setConfig.length, 0, "batch 不得退化成逐键写");
});

test("单键 PUT 空值被拒（400）——合并导入因此必须走 batch", async () => {
    const { res, log } = await call("configs/site.iconApi", "PUT", { owner: true }, { value: "" });
    assert.equal(res?.status, 400);
    assert.match(await res!.text(), /配置值不能为空/);
    assert.equal(log.setConfig.length, 0);
});

// ---------------- 不认领 ----------------

test("不归本模块的 path 返回 null", async () => {
    const { res } = await call("bootstrap", "GET");
    assert.equal(res, null);
});

test("非 configs 路径的写请求不被配置写闸门误伤（否则 AI 等后置写端点会撞上配置锁）", async () => {
    // 故障注入矩阵实测（2026-12-21）：写闸门原先排在「认不认这个 path」之前，
    // POST /api/ai/site-meta 也会被记进配置写配额，30 次后先收到「配置修改过于频繁」，
    // 而不是 AI 端点自己的限流文案。配置路由不认的路径必须在进闸门前就退出。
    const { res, log } = await call("ai/site-meta", "POST", { limitWrites: true }, { url: "https://example.com" });
    assert.equal(res, null);
    assert.deepEqual(log.setConfig, [], "不该回写配置闸门的计数");
});
