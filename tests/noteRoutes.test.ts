// tests/noteRoutes.test.ts
// 记事本路由（worker/routes/data.ts 里的 notes 分支）的行为用例。
//
// routeCoverage 只证明「这些 path/method 有模块认领」，这里钉的是**认领之后做的事**，
// 而这一组最容易坏的地方有三处：
//   1. **请求体是用户可控的** —— 不能让它决定往哪几列写值。
//      写反了不会报错，只会把不该改的列改掉（或者把类型当 SQL 片段用）。
//   2. **`site_id: null` 与「不传」是两件事**：前者解除关联，后者不动它。
//      混了会把「没碰关联」的笔记全解绑。
//   3. **写操作必须过 writeGate**：漏掉就是限速形同虚设。
// 另外 `notes/count` 必须排在 `notes/:id` 前面 —— 后者会把 "count" 当 id 去 parseInt。
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleDataRoutes } from "../worker/routes/data";
import { errorResponse } from "../worker/lib/apiError";
import type { RouteCtx } from "../worker/routes/types";
import type { NavigationAPI } from "../src/API/navigationApi";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

/** 单测会被复制到 script/tmp-tests/ 下再跑，逐级向上找真身 */
function findProjectDir(): string {
    for (let dir = dirname(fileURLToPath(import.meta.url)), i = 0; i < 6; i++) {
        try {
            readFileSync(resolve(dir, "package.json"), "utf-8");
            return dir;
        } catch {
            dir = dirname(dir);
        }
    }
    throw new Error("找不到项目根目录");
}

const HOST = "https://nav.example.com";
const IP = "203.0.113.9";

interface Log {
    list: number;
    count: number;
    got: number[];
    created: unknown[];
    updated: Array<{ id: number; patch: unknown }>;
    deleted: number[];
    ordered: Array<{ id: number; order_num: number }[]>;
}

function makeApi(log: Log, opts: { note?: unknown; ownedSiteIds?: number[] } = {}): NavigationAPI {
    return {
        // writeGate 内部要问「当前是谁」才能按账号限速，stub 得给一个
        getCurrentUserId: () => 1,
        // #477：笔记绑定站点前，路由会问一句「这张卡片是不是你的」。
        // 默认「都算自己的」（绝大多数用例只是顺带传了个 site_id）；
        // 要测越权就传 ownedSiteIds: [] 把所有站点挡掉。
        getSite: async (id: number) => {
            if (opts.ownedSiteIds && !opts.ownedSiteIds.includes(id)) return null;
            return {
                id,
                group_id: 1,
                name: `站点${id}`,
                url: "https://example.com",
                icon: "",
                description: "",
                notes: "",
                order_num: 0,
            };
        },
        listNotes: async () => {
            log.list += 1;
            return [];
        },
        countNotes: async () => {
            log.count += 1;
            return 7;
        },
        getNote: async (id: number) => {
            log.got.push(id);
            return (opts.note as never) ?? null;
        },
        createNote: async (draft: unknown) => {
            log.created.push(draft);
            return { id: 1, title: "t", content: "c", ...(draft as object) };
        },
        updateNote: async (id: number, patch: unknown) => {
            log.updated.push({ id, patch });
            return { id, title: "t", content: "c", ...(patch as object) };
        },
        deleteNote: async (id: number) => {
            log.deleted.push(id);
            return { success: true, recycleId: 42 };
        },
        updateNoteOrder: async (orders: { id: number; order_num: number }[]) => {
            log.ordered.push(orders);
            return true;
        },
    } as unknown as NavigationAPI;
}

function ctx(api: NavigationAPI): RouteCtx {
    return {
        request: new Request(`${HOST}/api/notes`, { method: "GET" }),
        url: new URL(`${HOST}/api/notes`),
        path: "notes",
        method: "GET",
        api,
        ip: IP,
        writeGate: async () => null as Response | null,
        env: {} as never,
    } as unknown as RouteCtx;
}

async function call(
    api: NavigationAPI,
    path: string,
    method: string,
    body?: unknown
): Promise<Response> {
    const c = ctx(api);
    c.path = path;
    c.method = method;
    c.url = new URL(`${HOST}/api/${path}`);
    c.request = new Request(`${HOST}/api/${path}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    // handleDataRoutes 返回 null 表示「这个路由不归我管」；这里只喂 notes 的分支，
    // 拿到的不会是 null，所以断言一下免得将来用例拿 undefined 去读 .status。
    // ⚠️ 外包 errorResponse 与 worker/index.ts 的外层兕底一致：路由里抛的
    // ApiError（错误码迁移第一批）在真实运行时由 index.ts 翻译成结构化 JSON。
    const res = await (async () => {
        try {
            return await handleDataRoutes(c);
        } catch (error) {
            return errorResponse(error);
        }
    })();
    assert.ok(res, `路由没有处理 ${method} ${path}`);
    return res;
}

function withLog(): Log {
    return { list: 0, count: 0, got: [], created: [], updated: [], deleted: [], ordered: [] };
}

test("GET notes 列出全部", async () => {
    const log = withLog();
    const res = await call(makeApi(log), "notes", "GET");
    assert.equal(res.status, 200);
    assert.equal(log.list, 1);
});

test("GET notes/count 返回条数（不能被 notes/:id 抢走）", async () => {
    const log = withLog();
    const res = await call(makeApi(log), "notes/count", "GET");
    assert.equal(res.status, 200);
    assert.equal(log.count, 1, "count 端点该走 countNotes");
    assert.deepEqual(log.got, [], "不该被当成 notes/count 这个 id 去查单条");
    assert.deepEqual(await res.json(), { count: 7 });
});

test("GET notes/:id 查不到就是 404，不该静默返回 200", async () => {
    const res = await call(makeApi(withLog()), "notes/9", "GET");
    assert.equal(res.status, 404);
});

test("POST notes 只把认识的字段交给 api", async () => {
    const log = withLog();
    await call(makeApi(log), "notes", "POST", {
        title: "标题",
        content: "# 内容",
        pinned: 1,
        site_id: 5,
        // 下面三个都不该被采纳
        id: 999,
        uuid: "伪造的",
        user_id: 4321,
        order_num: 8888,
    });
    assert.equal(log.created.length, 1);
    const draft = log.created[0] as Record<string, unknown>;
    assert.equal(draft.title, "标题");
    assert.equal(draft.content, "# 内容");
    // pinned 传的是 1，要归一成布尔（SQL 里存 0/1，但接口层给前端看到的是布尔）
    assert.equal(draft.pinned, true);
    assert.equal(draft.site_id, 5);
    assert.equal("id" in draft, false, "id 不能由请求体决定");
    assert.equal("user_id" in draft, false, "user_id 只能由服务端按登录态填");
    assert.equal("uuid" in draft, false, "uuid 由服务端生成");
    assert.equal("order_num" in draft, false, "排序由服务端接新行时自己算");
});

test("POST notes 忽略非字符串的 title/content（不把对象当文本存进去）", async () => {    const log = withLog();
    await call(makeApi(log), "notes", "POST", {
        title: { evil: true },
        content: ["a", "b"],
    });
    const draft = log.created[0] as Record<string, unknown>;
    assert.equal(draft.title, "");
    assert.equal(draft.content, "");
});

test("PUT notes/:id 只带真正改了的字段", async () => {
    const log = withLog();
    await call(makeApi(log), "notes/3", "PUT", { title: "新标题" });
    assert.equal(log.updated.length, 1);
    assert.equal(log.updated[0].id, 3);
    const patch = log.updated[0].patch as Record<string, unknown>;
    assert.equal(patch.title, "新标题");
    assert.equal("content" in patch, false, "没传的字段不该出现在 patch 里");
    assert.equal("site_id" in patch, false, "没传 site_id 就该保持不动");
});

test("site_id 显式传 null 是「解除关联」，与「不传」区分得开", async () => {
    const log = withLog();
    // 传 null → 解除关联
    await call(makeApi(log), "notes/4", "PUT", { site_id: null });
    assert.equal(
        (log.updated[0].patch as Record<string, unknown>).site_id,
        null,
        "显式 null 应当被当作解除关联传下去"
    );
    // 不传 → 不动
    await call(makeApi(log), "notes/5", "PUT", { content: "x" });
    assert.equal(
        "site_id" in (log.updated[1].patch as Record<string, unknown>),
        false,
        "不传 site_id 就不该出现在 patch 里（否则会把关联误解除）"
    );
});

test("#477 绑定站点前要确认那张卡片是自己的（否则能把笔记挂到别人卡上）", async () => {
    // 绑定关系存在笔记侧（notes.site_id），不校验就等于开了个反向信息泄露口：
    // 别人的卡片上会冒出我的笔记标题，点开还能读到正文。
    const log = withLog();
    const outsider = makeApi(log, { ownedSiteIds: [] });

    const postRes = await call(outsider, "notes", "POST", { title: "t", site_id: 5 });
    assert.equal(postRes.status, 400, "POST 带别人的站点 → 400");
    assert.equal(log.created.length, 0, "校验不过就不该建笔记");

    const putRes = await call(outsider, "notes/9", "PUT", { site_id: 5 });
    assert.equal(putRes.status, 400, "PUT 带别人的站点 → 400");
    assert.equal(log.updated.length, 0, "校验不过就不该发更新");

    // 解除绑定（null）不需要站点存在 —— 它本来就是把悬空引用清掉的那条路
    const clearRes = await call(outsider, "notes/9", "PUT", { site_id: null });
    assert.equal(clearRes.status, 200, "传 null 是解除，不该被站点校验挡住");
});

test("PUT note-orders 接受数组或 { orders } 两种形状", async () => {
    const log = withLog();
    const orders = [{ id: 1, order_num: 0 }];
    await call(makeApi(log), "note-orders", "PUT", orders);
    await call(makeApi(log), "note-orders", "PUT", { orders });
    assert.deepEqual(log.ordered, [orders, orders]);
});

test("PUT note-orders 形状不对要报 400，不能默默当空数组", async () => {
    const log = withLog();
    const res = await call(makeApi(log), "note-orders", "PUT", { nope: 1 });
    assert.equal(res.status, 400);
    assert.deepEqual(log.ordered, [], "形状不对时不该发出任何语句");
});

test("DELETE notes/:id 返回 recycleId（撤销要用）", async () => {
    const log = withLog();
    const res = await call(makeApi(log), "notes/6", "DELETE");
    assert.deepEqual(log.deleted, [6]);
    assert.deepEqual(await res.json(), { success: true, recycleId: 42 });
});

test("四个写分支都过限速闸（静态检查：漏了不会报错，只是限速形同虚设）", () => {
    // 为什么用静态检查而不是打桩：writeGate 是 data.ts **内部**定义的，
    // 它闭包引用了真实的 enforceWriteGuard（限速状态是模块级的），桩不掉。
    // 而漏掉限速闸的表现恰恰是「功能全都正常、只是限速没了」——
    // 那种缺陷只能靠数代码来钉。
    //
    // ⚠️ 2026-11 调整了「从哪里读」：分发改成有序路由表之后，分支体搬进了模块级
    // handler（`handleNoteUpdate` 这些），条件留在表里、闸门调用留在 handler 里，
    // 两者不再相邻 —— 原来那句「分支条件往后 200 字内必须有 writeGate()」在这个
    // 结构下必然落空。所以改成两步，钉的还是同一件事：
    //   ① 表里确实有这条 path+method 的判据（条件没被删/没被改）
    //   ② 那条判据指向的 handler 里确实调了 writeGate（闸门没被绕过）
    const source = readFileSync(
        join(findProjectDir(), "worker", "routes", "data.ts"),
        "utf-8"
    );
    // R-04 拆分后 handler 体在 dataNotes.ts，路由表仍在 data.ts
    const handlersSource = readFileSync(
        join(findProjectDir(), "worker", "routes", "dataNotes.ts"),
        "utf-8"
    );
    /** [表里的判据, 它指向的 handler] */
    const writeBranches: Array<[string, string]> = [
        ['path === "notes" && method === "POST"', "handleNoteCreate"],
        ['path === "note-orders" && method === "PUT"', "handleNoteOrders"],
        ['path.startsWith("notes/") && method === "PUT"', "handleNoteUpdate"],
        ['path.startsWith("notes/") && method === "DELETE"', "handleNoteDelete"],
    ];
    for (const [branch, handler] of writeBranches) {
        const at = source.indexOf(branch);
        assert.ok(at >= 0, `没找到写分支：${branch}`);
        // 表里那条判据必须真的指向这个 handler（不然「handler 里有闸门」就白证了）
        const runAt = source.indexOf(`run: ${handler}`, at);
        assert.ok(
            runAt > at && runAt - at < 300,
            `写分支 ${branch} 没有指向 ${handler} —— 路由表的顺序/归属被改动了？`
        );
        const fnAt = handlersSource.indexOf(`async function ${handler}(`);
        assert.ok(fnAt >= 0, `没找到 handler：${handler}`);
        // handler 体到模块级函数的下一个 "\n}" 为止（这些 handler 都是顶层 async function）
        const end = handlersSource.indexOf("\n}", fnAt);
        const body = handlersSource.slice(fnAt, end < 0 ? handlersSource.length : end);
        assert.ok(
            body.includes("writeGate("),
            `${handler} 里没有 writeGate( —— 写分支 ${branch} 的限速被绕过了`
        );
    }
});

test("id 不是数字就报 400，不该拿 NaN 去查库", async () => {
    const log = withLog();
    for (const [path, method] of [
        ["notes/abc", "GET"],
        ["notes/abc", "PUT"],
        ["notes/abc", "DELETE"],
    ] as const) {
        const res = await call(makeApi(log), path, method, method === "PUT" ? {} : undefined);
        assert.equal(res.status, 400, `${method} ${path}`);
    }
    assert.deepEqual(log.got, [], "非法 id 不该打到 api 层");
    assert.deepEqual(log.deleted, []);
});

test("阶段三：路由层 PUT 必须放行 archived（漏了就是静默丢弃）", () => {
    // 实测踩过：notes 数据层认 archived、路由层白名单没认 →
    // PUT archived:true 返回 200 但回显 archived: 0，用户点归档没反应。
    const routes = readFileSync(
        join(findProjectDir(), "worker", "routes", "dataNotes.ts"),
        "utf-8"
    );
    assert.ok(
        /data\.archived !== undefined\) patch\.archived = Boolean\(data\.archived\)/.test(routes),
        "路由层要把 archived 放进 patch，否则字段被静默丢掉"
    );
});
