// tests/dataRoutes.test.ts
// 数据主干路由（worker/routes/data.ts，375 行）的行为用例。
//
// routeCoverage 只证明「这些 path/method 有模块认领」，认领之后做的事全靠这里：
//
// 1. bootstrap 的 ETag —— 站点多的时候这一份 JSON 能到几百 KB，
//    If-None-Match 命中就只回 304，省掉整份下载与解析；
// 2. 写限速只挂在写方法上 —— 读接口不该因为「翻了几页」就把人锁住；
// 3. 参数校验发生在**写库之前**（不然就是先删了再说「id 不对」）；
// 4. 删除站点要留审计。

import { test } from "node:test";
import assert from "node:assert/strict";
import { handleDataRoutes } from "../worker/routes/data";
import { errorResponse } from "../worker/lib/apiError";
import { WRITE_GUARD_KEY, writeBucket } from "../worker/loginGuard";
import type { RouteCtx } from "../worker/routes/types";
import type { NavigationAPI } from "../src/API/navigationApi";
import { EXPORT_VERSION, resetMigrationCacheForTests, type ExportData } from "../src/API/http";
import { makeRealApi, makeRealD1 } from "./helpers/realSqliteD1";

const HOST = "https://nav.example.com";
const IP = "203.0.113.1";

interface Log {
    created: unknown[];
    updated: Array<{ id: number; data: unknown }>;
    deleted: number[];
    batchDeleted: number[][];
    audits: Array<{ action: string; detail: string }>;
    orders: unknown[];
    /** sites/changes 轮询收到的 since 游标 */
    changes: (string | null)[];
    /** 拒绝的越权 group_id（filterOwnedGroupIds 返回空集时用） */
    ownedGroupIds: Set<number>;
    /** 分组分享（groups/{id}/share）落到 api 的调用 */
    shares: Array<{ op: "get" | "create" | "update" | "revoke"; id: number; args?: unknown }>;
    /** 记事本导入收到的条数（notes/import 落到 api 的调用） */
    imported: number[];
}

function emptyLog(): Log {
    return {
        created: [],
        updated: [],
        deleted: [],
        batchDeleted: [],
        audits: [],
        orders: [],
        changes: [],
        ownedGroupIds: new Set([1, 2]),
        shares: [],
        imported: [],
    };
}

/** 分组分享的假配置；token 字段是前端判断「已经分享过」的唯一依据 */
const SHARE_CONFIG = { token: "t".repeat(64), expires_at: null, views: 3, hasPassword: 0 };

interface Options {
    /** 返回一段「正在锁定期」的限速记录，用来验证写请求被挡、读请求不受影响 */
    lockWrites?: boolean;
    bootstrap?: unknown;
    /** 让 validateGroup / validateSite 不通过 */
    invalid?: boolean;
    /** 让单查 getSite / getGroup 返回 null（验证 404） */
    siteNull?: boolean;
    groupNull?: boolean;
    /** 单查 getSite 返回的密码（按需取密端点用） */
    siteSecret?: string;
}

function makeApi(log: Log, o: Options, bucket: string): NavigationAPI {
    const guardStore = JSON.stringify({
        buckets: {
            [bucket]: { count: 999, until: Date.now() + 60_000, seen: Date.now() },
        },
    });
    return {
        getCurrentUserId: () => 1,
        getConfig: async (key: string) => (o.lockWrites && key === WRITE_GUARD_KEY ? guardStore : null),
        getBootstrap: async () => o.bootstrap ?? { groups: [], sites: [], configs: {} },
        getGroups: async () => [{ id: 1, name: "g" }],
        getGroup: async (id: number) => (o.groupNull ? null : { id, name: "g" }),
        createGroup: async (g: unknown) => {
            log.created.push(g);
            return { success: true };
        },
        updateGroup: async (id: number, data: unknown) => {
            log.updated.push({ id, data });
            return { success: true };
        },
        deleteGroup: async (id: number, audit?: { action: string; detail?: string }) => {
            log.deleted.push(id);
            if (audit) log.audits.push({ action: audit.action, detail: audit.detail ?? "" });
            return { success: true, recycleId: 5 };
        },
        getSites: async (groupId?: number) => [{ id: 1, group_id: groupId ?? 1 }],
        getSite: async (id: number) =>
            o.siteNull ? null : { id, password: o.siteSecret ?? "" },
        // 越权校验用：默认 1/2 是自己的，其它 id 不认
        filterOwnedGroupIds: async (ids: readonly number[]) =>
            new Set(ids.filter(id => log.ownedGroupIds.has(id))),
        createSite: async (s: unknown) => {
            log.created.push(s);
            return { success: true };
        },
        updateSite: async (id: number, data: unknown) => {
            log.updated.push({ id, data });
            return o.siteNull ? null : { success: true };
        },
        deleteSite: async (id: number, audit?: { action: string; detail?: string }) => {
            log.deleted.push(id);
            if (audit) log.audits.push({ action: audit.action, detail: audit.detail ?? "" });
            return { success: true, recycleId: 9 };
        },
        deleteSites: async (
            ids: number[],
            audit?: { action: string; detail?: string }
        ) => {
            log.batchDeleted.push(ids);
            if (audit) log.audits.push({ action: audit.action, detail: audit.detail ?? "" });
            return { success: true };
        },
        updateGroupOrder: async (data: unknown) => {
            log.orders.push(data);
            return true;
        },
        updateNoteOrder: async (data: unknown) => {
            log.orders.push(data);
            return true;
        },
        updateSiteOrder: async (data: unknown) => {
            log.orders.push(data);
            return { success: true };
        },
        siteChanges: async (since?: string) => {
            log.changes.push(since ?? null);
            return { deleted: [], since: "cursor-1" };
        },
        writeAudit: async (action: string, _target: string, _ip: string, detail: string) => {
            log.audits.push({ action, detail });
        },
        // notes/import 的审计要把 actor 从「当前账号」解析出来（见 currentUserIdentity）
        getUserById: async (id: number) => ({ id, username: "alice", role: "owner" }),
        deleteNote: async (id: number, audit?: { action: string; detail?: string }) => {
            log.deleted.push(id);
            if (audit) log.audits.push({ action: audit.action, detail: audit.detail ?? "" });
            return { success: true, recycleId: 11 };
        },
        importNotesData: async (body: { notes?: unknown[] }) => {
            log.imported.push(Array.isArray(body?.notes) ? body.notes.length : 0);
            return { created: 1, updated: 0, skipped: 0 };
        },
        // 版本历史路由用例：只验「路由认领 + 路径解析」，正文由方法返回值决定。
        listNoteRevisions: async (noteId: number) => [
            { id: 12, note_id: noteId, title: "标题", size: 4, created_at: "2026-12-06T00:00:00Z" },
        ],
        getNoteRevision: async (noteId: number, revisionId: number) =>
            revisionId === 12
                ? { id: revisionId, note_id: noteId, title: "标题", content: "旧版正文", created_at: "2026-12-06T00:00:00Z" }
                : null,
        restoreNoteRevision: async (noteId: number, revisionId: number) =>
            revisionId === 12 ? { id: noteId, title: "标题", content: "旧版正文" } : null,
        getGroupShareConfig: async (id: number) => {
            log.shares.push({ op: "get", id });
            return SHARE_CONFIG;
        },
        createGroupShare: async (id: number, days: unknown, pw: unknown) => {
            log.shares.push({ op: "create", id, args: { days, pw } });
            return SHARE_CONFIG;
        },
        updateGroupShare: async (id: number, days: unknown, pw: unknown) => {
            log.shares.push({ op: "update", id, args: { days, pw } });
            return SHARE_CONFIG;
        },
        revokeGroupShare: async (id: number) => {
            log.shares.push({ op: "revoke", id });
            return { success: true };
        },
    } as unknown as NavigationAPI;
}

async function call(
    path: string,
    method: string,
    o: Options = {},
    body?: unknown,
    headers: Record<string, string> = {}
): Promise<{ res: Response | null; log: Log }> {
    const log = emptyLog();
    const request = new Request(`${HOST}/api/${path}`, {
        method,
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": IP, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    // 限速桶的名字要按同一个 request 算出来，假 api 才能把锁放在正确的桶上
    const bucket = writeBucket(request, 1, false);
    const ctx = {
        request,
        env: {},
        url: new URL(request.url),
        path: path.split("?")[0],
        method,
        api: makeApi(log, o, bucket),
        ip: IP,
        trustXFF: false,
        trustXRealIp: false,
        secureCookie: true,
        currentJti: "",
        currentTokenExp: 0,
    } as unknown as RouteCtx;
    // ⚠️ 与 worker/index.ts 的外层兜底一致：路由里抛的 ApiError 在真实运行时
    // 由 index.ts 的 catch 接 errorResponse 翻译成结构化 JSON ——
    // 测试的 dispatch 也要走同一层，否则「抛错变 500」在测试里永远暴露不出来。
    const res = await (async () => {
        try {
            return await handleDataRoutes(ctx);
        } catch (error) {
            return errorResponse(error);
        }
    })();
    return { res, log };
}

// ---- bootstrap 的 ETag ----

test("bootstrap: 首次返回数据并带上 ETag", async () => {
    const { res } = await call("bootstrap", "GET", { bootstrap: { groups: [1] } });
    assert.equal(res?.status, 200);
    assert.ok(res?.headers.get("ETag"));
    assert.equal(res?.headers.get("Cache-Control"), "no-cache");
    assert.deepEqual((await res!.json()) as unknown, { groups: [1] });
});

test("bootstrap: If-None-Match 命中就回 304，不带 body", async () => {
    const first = await call("bootstrap", "GET", { bootstrap: { groups: [1] } });
    const etag = first.res!.headers.get("ETag")!;

    const second = await call("bootstrap", "GET", { bootstrap: { groups: [1] } }, undefined, {
        "If-None-Match": etag,
    });
    assert.equal(second.res?.status, 304);
    assert.equal(await second.res!.text(), "", "304 不该带 body，否则省不掉那几百 KB");
});

test("bootstrap: 内容变了 ETag 就变，不会让浏览器一直拿旧副本", async () => {
    const a = await call("bootstrap", "GET", { bootstrap: { groups: [1] } });
    const b = await call("bootstrap", "GET", { bootstrap: { groups: [1, 2] } });
    assert.notEqual(a.res!.headers.get("ETag"), b.res!.headers.get("ETag"));
});

// ---- 写限速只挂在写方法上 ----

test("读接口不受写限速影响（翻几页不该把人锁住）", async () => {
    const { res } = await call("groups", "GET", { lockWrites: true });
    assert.equal(res?.status, 200, "GET 一律不过闸");
});

test("写接口没撞限速：正常写库（与上一条做对照，免得 429 其实是别的原因）", async () => {
    const { res, log } = await call("groups", "POST", {}, { name: "g", order_num: 0 });
    assert.equal(res?.status, 200);
    assert.equal(log.created.length, 1);
});

test("写接口撞上限速：429 带 Retry-After，且不落到写库", async () => {
    const { res, log } = await call(
        "groups",
        "POST",
        { lockWrites: true },
        { name: "g", order_num: 0 }
    );
    assert.equal(res?.status, 429);
    assert.ok(res?.headers.get("Retry-After"));
    assert.deepEqual(log.created, [], "被限速挡住时不该写库");
});

// ---- 参数校验发生在写库之前 ----

test("分组 id 不是数字：400 且不写库", async () => {
    for (const path of ["groups/abc", "sites/abc"]) {
        const { res, log } = await call(path, "PUT", {}, { name: "x" });
        assert.equal(res?.status, 400, `${path} 应拒绝`);
        assert.deepEqual(log.updated, []);
    }
});

test("改分组：空名 / 排序号不是数字都拦在写库之前", async () => {
    const emptyName = await call("groups/1", "PUT", {}, { name: "   " });
    assert.equal(emptyName.res?.status, 400);
    assert.deepEqual(emptyName.log.updated, []);

    const badOrder = await call("groups/1", "PUT", {}, { order_num: "first" });
    assert.equal(badOrder.res?.status, 400);
    assert.deepEqual(badOrder.log.updated, []);
});

test("改站点：不存在/无权限返回 404，不伪装成 200 + null", async () => {
    const { res, log } = await call("sites/99", "PUT", { siteNull: true }, { name: "x" });
    assert.equal(res?.status, 404, "站点不存在时必须 404");
    // updateSite 本身会被尝试一次（返回 null 才知道要区分），但响应必须是 404 而不是 200+null
    assert.equal(log.updated.length, 1);
});

test("改站点：url / 图标 url 不合法要拦下", async () => {
    const badUrl = await call("sites/1", "PUT", {}, { url: "not-a-url" });
    assert.equal(badUrl.res?.status, 400);
    assert.deepEqual(badUrl.log.updated, []);

    const badIcon = await call("sites/1", "PUT", {}, { icon: "not-a-url" });
    assert.equal(badIcon.res?.status, 400);
    assert.deepEqual(badIcon.log.updated, []);
});

test("改站点：空图标字符串是允许的（表示清掉图标）", async () => {
    const { res, log } = await call("sites/1", "PUT", {}, { icon: "" });
    assert.equal(res?.status, 200);
    assert.equal(log.updated.length, 1);
});

test("改站点：凭据字段不是字符串要拦下", async () => {
    const badName = await call("sites/1", "PUT", {}, { username: 123 });
    assert.equal(badName.res?.status, 400);
    const badPwd = await call("sites/1", "PUT", {}, { password: { a: 1 } });
    assert.equal(badPwd.res?.status, 400);
});

// ---- 删除与审计 ----

test("删站点：写审计日志，并把 recycleId 带回给前端撤销用", async () => {
    const { res, log } = await call("sites/7", "DELETE");
    assert.equal(res?.status, 200);
    assert.deepEqual(log.audits, [{ action: "site.delete", detail: "站点 7" }]);
    assert.deepEqual((await res!.json()) as { recycleId: number }, { success: true, recycleId: 9 });
});

test("批量删除：空 id 列表 / 超过 500 个都直接拒绝", async () => {
    const empty = await call("sites/batch-delete", "POST", {}, { ids: [] });
    assert.equal(empty.res?.status, 400);
    assert.deepEqual(empty.log.batchDeleted, []);

    const tooMany = await call(
        "sites/batch-delete",
        "POST",
        {},
        { ids: Array.from({ length: 501 }, (_, i) => i) }
    );
    assert.equal(tooMany.res?.status, 400);
    assert.deepEqual(tooMany.log.batchDeleted, []);
});

test("批量删除：非整数的 id 会被过滤掉，剩下的照删并记审计", async () => {
    const { res, log } = await call("sites/batch-delete", "POST", {}, {
        ids: [1, "x", 2.5, 2, null],
    });
    assert.equal(res?.status, 200);
    assert.deepEqual(log.batchDeleted, [[1, 2]]);
    assert.deepEqual(log.audits, [{ action: "site.batchDelete", detail: "站点 2 个" }]);
});

test("批量删除：整个 body 都不是数组时不会崩", async () => {
    const { res, log } = await call("sites/batch-delete", "POST", {}, { ids: "1,2,3" });
    assert.equal(res?.status, 400);
    assert.deepEqual(log.batchDeleted, []);
});

// ---- 排序 ----

test("分组排序：不是数组 / 缺 order_num 都拒绝", async () => {
    const notArray = await call("group-orders", "PUT", {}, { id: 1 });
    assert.equal(notArray.res?.status, 400);

    const missing = await call("group-orders", "PUT", {}, [{ id: 1 }]);
    assert.equal(missing.res?.status, 400);
    assert.deepEqual(missing.log.orders, []);
});

test("站点排序：group_id 不是数字要拒绝（拖拽跨组会带上它）", async () => {
    const { res, log } = await call("site-orders", "PUT", {}, [
        { id: 1, order_num: 0, group_id: "2" },
    ]);
    assert.equal(res?.status, 400);
    assert.deepEqual(log.orders, []);
});

test("站点排序：合法数据落到 api，且结果原样返回（含「哪几个没成」）", async () => {
    const { res, log } = await call("site-orders", "PUT", {}, [
        { id: 1, order_num: 0, group_id: 2 },
    ]);
    assert.equal(res?.status, 200);
    assert.equal(log.orders.length, 1);
});

// ---- CRUD 审查修复（2026-10-13，见 docs/archive/crud-audit-2026-10-13.md） ----

test("编辑站点：group_id 指向别人的分组要拒绝（单条路径的越权洞）", async () => {
    const { res, log } = await call("sites/1", "PUT", {}, { group_id: 999 });
    assert.equal(res?.status, 400);
    assert.deepEqual(log.updated, [], "不属主的分组不能写库");
});

test("新增站点：group_id 指向别人的分组同样拒绝", async () => {
    const { res, log } = await call("sites", "POST", {}, {
        group_id: 999,
        name: "x",
        url: "https://a.example/",
        order_num: 0,
    });
    assert.equal(res?.status, 400);
    assert.deepEqual(log.created, [], "不属主的分组不能建卡");
});

test("新增/编辑站点：group_id 是自己的分组照常放行", async () => {
    const put = await call("sites/1", "PUT", {}, { group_id: 2, name: "挪个位置" });
    assert.equal(put.res?.status, 200);
    assert.equal(put.log.updated.length, 1);

    const post = await call("sites", "POST", {}, {
        group_id: 1,
        name: "新卡",
        url: "https://a.example/",
        order_num: 0,
    });
    assert.equal(post.res?.status, 200);
    assert.equal(post.log.created.length, 1);
});

test("编辑站点：与 POST 同一套清洗 —— 空名拒绝、超长截断、危险图标清空", async () => {
    const empty = await call("sites/1", "PUT", {}, { name: "   " });
    assert.equal(empty.res?.status, 400);
    assert.deepEqual(empty.log.updated, []);

    const long = await call("sites/1", "PUT", {}, { name: "长".repeat(120) });
    assert.equal(long.res?.status, 200);
    const saved = long.log.updated[0]!.data as { name: string };
    assert.equal(saved.name.length, 100, "超长名称截到 100（PUT 以前没有任何截断）");

    const evilIcon = await call("sites/1", "PUT", {}, { icon: "javascript:alert(1)" });
    assert.equal(evilIcon.res?.status, 200);
    const iconSaved = evilIcon.log.updated[0]!.data as { icon: string };
    assert.equal(iconSaved.icon, "", "javascript: 图标要被清洗掉（与 POST/导入同规则）");
});

test("编辑分组：name 超 100 截断", async () => {
    const { res, log } = await call("groups/1", "PUT", {}, { name: "长".repeat(120) });
    assert.equal(res?.status, 200);
    const saved = log.updated[0]!.data as { name: string };
    assert.equal(saved.name.length, 100);
});

test("笔记排序：元素缺 order_num 拒 400（undefined 进 bind 会变 500）", async () => {
    const { res, log } = await call("note-orders", "PUT", {}, [{ id: 1 }]);
    assert.equal(res?.status, 400);
    assert.deepEqual(log.orders, [], "没过校验不能落到 api");
});

test("单查不存在的站点/分组回 404（以前是 200 + null，与笔记不一致）", async () => {
    const site = await call("sites/999", "GET", { siteNull: true });
    assert.equal(site.res?.status, 404);
    const group = await call("groups/999", "GET", { groupNull: true });
    assert.equal(group.res?.status, 404);
});

test("GET sites/secret/{id}：只回密码字段，且必须排在 sites/{id} 之前", async () => {
    const { res } = await call("sites/secret/7", "GET", { siteSecret: "hunter2" });
    assert.equal(res?.status, 200);
    assert.deepEqual(await res!.json(), { password: "hunter2" });

    const missing = await call("sites/secret/999", "GET", { siteNull: true });
    assert.equal(missing.res?.status, 404);
});

test("sites?groupId 不是数字回 400（NaN 进 bind 的行为未定义）", async () => {
    const { res } = await call("sites?groupId=abc", "GET", {});
    assert.equal(res?.status, 400);
});

test("sites/changes 把 since 游标透给 api（卡片侧增量同步）", async () => {
    const { res, log } = await call("sites/changes?since=2026-10-13T00:00:00.000Z", "GET");
    assert.equal(res?.status, 200);
    assert.equal(log.changes.length, 1);
    assert.equal(log.changes[0], "2026-10-13T00:00:00.000Z");
    // 不带 since 也是合法的首次同步
    const first = await call("sites/changes", "GET");
    assert.equal(first.res?.status, 200);
    assert.equal(first.log.changes[0], null);
});

// ---- 分组分享：路由顺序 ----
//
// 2026-10-15 事故：`groups/{id}/share` 原先排在 `path.startsWith("groups/")` 那三条
// （GET / PUT / DELETE）**之后**，被前缀分支整条吞掉。id 取 `parseInt("7/share")`
// 得 7、不报 NaN，所以冲突一声不响：
//   DELETE → 落到「删分组」，用户点「撤销分享」把整个分组连卡片删进回收站；
//   GET    → 落到「查分组」，返回的是分组对象，前端看不到 token 就以为没分享过；
//   PUT    → 落到「改分组」，有效期/口令根本没传下去。
// 下面四条逐个钉住「走的是分享分支、且没碰到分组的 CRUD」。

test("撤销分组分享走分享分支，绝不落到「删分组」（2026-10-15 P0）", async () => {
    const { res, log } = await call("groups/7/share", "DELETE");
    assert.equal(res?.status, 200);
    // 走的是 revokeGroupShare
    assert.deepEqual(log.shares, [{ op: "revoke", id: 7 }]);
    // 分组一条都没被删 —— 事故现场就是这里多了个 7
    assert.deepEqual(log.deleted, []);
    // 也没被当成改分组
    assert.deepEqual(log.updated, []);
    assert.deepEqual(log.audits, []);
});

test("查分组分享配置返回分享对象（含 token），不是分组对象", async () => {
    const { res, log } = await call("groups/7/share", "GET");
    assert.equal(res?.status, 200);
    assert.deepEqual(log.shares, [{ op: "get", id: 7 }]);
    const body = (await res.json()) as Record<string, unknown>;
    // 前端靠 token 判断「已经分享过」；拿到分组对象时会是 undefined
    assert.equal(body.token, SHARE_CONFIG.token);
    assert.equal(body.id, undefined);
});

test("更新分组分享（有效期/口令）走分享分支，不是改分组", async () => {
    const { res, log } = await call("groups/7/share", "PUT", {}, { days: 30, password: "pw" });
    assert.equal(res?.status, 200);
    assert.deepEqual(log.shares, [{ op: "update", id: 7, args: { days: 30, pw: "pw" } }]);
    // 没被 validateGroupPatch / updateGroup 接走
    assert.deepEqual(log.updated, []);
});

test("创建分组分享走分享分支（轮换令牌）", async () => {
    const { res, log } = await call("groups/7/share", "POST", {}, { days: 7 });
    assert.equal(res?.status, 200);
    assert.deepEqual(log.shares, [{ op: "create", id: 7, args: { days: 7, pw: null } }]);
});

test("分组分享的有效期只认 1/7/30/永久", async () => {
    const { res } = await call("groups/7/share", "POST", {}, { days: 3 });
    assert.equal(res?.status, 400);
});

test("删分组本身照旧（不能被分享分支抢走）", async () => {
    const { res, log } = await call("groups/7", "DELETE");
    assert.equal(res?.status, 200);
    assert.deepEqual(log.deleted, [7]);
    assert.deepEqual(log.shares, []);
});

// ---- 不认领的路径 ----

test("不归本模块的路径返回 null（交给下一个模块）", async () => {
    const { res } = await call("unknown-thing", "GET");
    assert.equal(res, null);
});

// ---- 数据面审计：6 个「一个请求就能大面积改数据」的动作各留一行 ----
//
// 判据只有两条，都来自审计表本身的约束：
//   1. **一行**：这些动作频率低（人点的），但绝不能顺手给每个请求都记一笔 ——
//      审计表被自己写放大刷爆是真实风险（server-error 那条按端点节流同理）。
//   2. **detail 里只有 id / 数量**：审计表按保留期长期留存，它不是第二份数据副本，
//      站点 URL、卡片标题、笔记正文一个字都不许进来。
//
// 前 4 条（site.delete / site.batchDelete / group.delete / note.delete）的审计是在
// api 层与删除语句塞进**同一个 batch** 的（见 src/API/methods/data.ts 的 auditStatement）：
// 少一次串行往返，且「删了」与「记了」同生同死。这里的假 api 把那份 audit 参数原样
// 记下来，所以断言的是「路由确实把审计传下去了」。

/** 测试数据里的「敏感内容」：detail 里绝不许出现的那几个串 */
const LEAK_URL = "https://secret-site.example/";
const LEAK_TITLE = "私密标题";

function assertNoLeak(detail: string, where: string): void {
    assert.ok(!detail.includes(LEAK_URL), `${where} 的 detail 里出现了站点 URL：${detail}`);
    assert.ok(!detail.includes(LEAK_TITLE), `${where} 的 detail 里出现了卡片标题：${detail}`);
}

test("审计① site.delete：删一张卡只记一行，detail 只有站点 id", async () => {
    const { res, log } = await call("sites/7", "DELETE");
    assert.equal(res?.status, 200);
    assert.equal(log.audits.length, 1, "一次删除只该有一行审计");
    assert.equal(log.audits[0]!.action, "site.delete");
    assert.ok(log.audits[0]!.detail.includes("7"), `detail 要能定位到是哪张卡：${log.audits[0]!.detail}`);
    assertNoLeak(log.audits[0]!.detail, "site.delete");
});

test("审计② site.batchDelete：批量删除记一行，detail 只有条数", async () => {
    const { res, log } = await call("sites/batch-delete", "POST", {}, { ids: [7, 8] });
    assert.equal(res?.status, 200);
    assert.equal(log.audits.length, 1, "批量删 500 张卡也只该有一行，不是 500 行");
    assert.equal(log.audits[0]!.action, "site.batchDelete");
    assert.ok(log.audits[0]!.detail.includes("2"), `detail 要带条数：${log.audits[0]!.detail}`);
    assertNoLeak(log.audits[0]!.detail, "site.batchDelete");
});

test("审计③ group.delete：删分组记一行，detail 只有分组 id", async () => {
    const { res, log } = await call("groups/3", "DELETE");
    assert.equal(res?.status, 200);
    assert.equal(log.audits.length, 1);
    assert.equal(log.audits[0]!.action, "group.delete");
    assert.ok(log.audits[0]!.detail.includes("3"));
    assertNoLeak(log.audits[0]!.detail, "group.delete");
});

test("审计④ note.delete：删笔记记一行，detail 只有笔记 id", async () => {
    const { res, log } = await call("notes/5", "DELETE");
    assert.equal(res?.status, 200);
    assert.equal(log.audits.length, 1);
    assert.equal(log.audits[0]!.action, "note.delete");
    assert.ok(log.audits[0]!.detail.includes("5"));
    assertNoLeak(log.audits[0]!.detail, "note.delete");
});

test("审计⑤ data.import：导入记事本记一行，detail 只有条数，不带标题/正文", async () => {
    const notes = [
        { uuid: "u-1", title: LEAK_TITLE, content: "正文也不许进审计", pinned: false, order_num: 0 },
        { uuid: "u-2", title: "第二条", content: "…", pinned: false, order_num: 1 },
    ];
    const { res, log } = await call("notes/import", "POST", {}, { kind: "notes", notes });
    assert.equal(res?.status, 200);
    assert.deepEqual(log.imported, [2], "整批记事本一次交给 api（不是逐条循环）");
    assert.equal(log.audits.length, 1, "一次导入只该有一行审计");
    assert.equal(log.audits[0]!.action, "data.import");
    assert.deepEqual(
        JSON.parse(log.audits[0]!.detail) as unknown,
        { notes: 2 },
        "detail 只写条数：审计表不是第二份数据副本"
    );
    assert.ok(!log.audits[0]!.detail.includes("正文"), "笔记正文不许进审计");
});

test("审计⑥ data.restore：恢复成功后真库的 audit_log 多一行，detail 只有三个计数", async () => {
    // 恢复出口在 api 层（src/API/methods/transfer.ts 的 importData），不是某个路由分支，
    // 所以这一条必须用**真 SQLite**：审计是跟提交一起落库的，假 db 验不出「真写了一行」。
    resetMigrationCacheForTests();
    const db = makeRealD1();
    const api = makeRealApi(db);
    await api.migrate();

    const countRestore = async (): Promise<number> => {
        const row = await api.db
            .prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'data.restore'")
            .first<{ c: number }>();
        return Number(row?.c ?? 0);
    };
    assert.equal(await countRestore(), 0, "恢复之前一条都不该有");

    const backup: ExportData = {
        groups: [{ id: 1, name: "常用工具", order_num: 0 }],
        sites: [
            {
                id: 10,
                group_id: 1,
                name: LEAK_TITLE,
                url: LEAK_URL,
                icon: "",
                description: "",
                notes: "",
                username: "",
                password: "",
                order_num: 0,
            },
        ],
        notes: [
            {
                uuid: "u-restore-1",
                title: LEAK_TITLE,
                content: "恢复进来的正文",
                pinned: false,
                order_num: 0,
                site_id: null,
            },
        ],
        configs: {},
        version: EXPORT_VERSION,
        exportDate: new Date().toISOString(),
    };

    const result = await api.importData(backup);
    assert.equal(result.success, true, "这份备份本身是合法的，必须先真的恢复成功");
    assert.equal(await countRestore(), 1, "一次恢复只该写一行 data.restore");

    const row = await api.db
        .prepare("SELECT action, actor, ip, detail FROM audit_log WHERE action = 'data.restore'")
        .first<{ action: string; actor: string; ip: string; detail: string }>();
    assert.ok(row, "没找到 data.restore 那一行");
    assert.deepEqual(
        JSON.parse(row.detail) as unknown,
        { groups: 1, sites: 1, notes: 1 },
        "detail 必须只有三个计数"
    );
    assertNoLeak(row.detail, "data.restore");
    assert.ok(!row.detail.includes("恢复进来的正文"), "笔记正文不许进审计");
    // API 层拿不到客户端 IP（ctx.ip 在路由层），这一行只能是空串；
    // 带 IP 的那条是 backup.ts 的 data-import，两者互补。
    assert.equal(row.ip, "", "API 层写审计拿不到 IP，别在这里编一个");
});

test("版本历史单条 GET/POST 必须命中修订路由，不能被 notes/{id} 截走", async () => {
    const got = await call("notes/5/revisions/12", "GET");
    assert.equal(got.res?.status, 200, "GET 单条版本应是 200，而不是被通用笔记路由当成 id=5");
    const one = (await got.res!.json()) as { id: number; content: string };
    assert.equal(one.id, 12);
    assert.equal(one.content, "旧版正文");

    const restored = await call("notes/5/revisions/12", "POST");
    assert.equal(restored.res?.status, 200, "POST 恢复版本应是 200");
    const note = (await restored.res!.json()) as { id: number; content: string };
    assert.equal(note.id, 5);
    assert.equal(note.content, "旧版正文");
});
