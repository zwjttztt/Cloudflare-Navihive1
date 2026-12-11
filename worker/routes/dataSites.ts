// worker/routes/dataSites.ts
// 分组 / 站点 / 排序的路由实现（R-04 拆 data.ts 的站点域）。
//
// 与笔记域（dataNotes.ts）分开：站点侧写路由最密（建/改/删/批量删/排序），
// 且共用 validateGroup/Site 与限速闸门。handler 体与拆分前逐字一致。
import type { Group, Site } from "../../src/API/http";
import { ApiError, errorResponse } from "../lib/apiError";
import type { GroupInput, SiteInput } from "../types";
import { validateGroup, validateSite, validateGroupPatch, validateSitePatch } from "../validate";
import { readJsonArray, readJsonBody } from "./jsonBody";
import { writeGate } from "./dataShared";
import type { RouteCtx } from "./types";

/** `GET groups`：分组列表 */
export async function handleGroupList(ctx: RouteCtx): Promise<Response> {
    const groups = await ctx.api.getGroups();
    return Response.json(groups);
}

/** `GET groups/{id}`：单查（不存在回 404，不回 200 + null） */
export async function handleGroupGet(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }
    const group = await api.getGroup(id);
    // 与 GET /api/notes/{id} 同语义：不存在就 404，不回 200 + null
    //（200 + null 会让调用方把「没有」当「有了一个空对象」）
    if (!group) throw ApiError.notFound("分组不存在");
    return Response.json(group);
}

/** `POST groups`：新建分组 */
export async function handleGroupCreate(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const data = await readJsonBody<GroupInput>(request);

    // 验证分组数据
    const validation = validateGroup(data);
    if (!validation.valid) {
        return errorResponse(ApiError.badRequest(`验证失败: ${validation.errors?.join(", ")}`));
    }

    const result = await api.createGroup(validation.sanitizedData as Group);
    return Response.json(result);
}

/** `PUT groups/{id}`：改分组 */
export async function handleGroupUpdate(ctx: RouteCtx): Promise<Response> {
    const { request, path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }

    const data = await readJsonBody<Partial<Group>>(request);
    // PATCH 化校验：与 POST 同一套规则（trim + 截断 100），只校验传了的字段。
    // 以前只查「非空串」，name 没有长度上限 —— 与 POST 不对称。
    const validation = validateGroupPatch(data);
    if (!validation.valid) {
        return errorResponse(ApiError.badRequest(`验证失败: ${validation.errors?.join(", ")}`));
    }

    const result = await api.updateGroup(id, validation.sanitizedData as Partial<Group>);
    // updateGroup 返回 null = 分组不存在或不属于当前账号；不能回 200 的 null，
    // 否则客户端会把「没改成」当成功（跨账号/并发删除时尤其误导）。
    if (!result) throw ApiError.notFound("分组不存在");
    return Response.json(result);
}

/** `DELETE groups/{id}`：软删除分组（结果含 recycleId，前端撤销时据此精确还原） */
export async function handleGroupDelete(ctx: RouteCtx): Promise<Response> {
    const { path, api, ip } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }

    const result = await api.deleteGroup(id, {
        action: "group.delete",
        actor: "",
        ip,
        detail: `分组 ${id}`,
    });
    return Response.json(result);
}

/**
 * `GET sites/changes`：卡片侧增量同步（2026-10-13）——只回「自 since 以来删掉了哪些」。
 * 增删改里的改与增客户端比对 bootstrap 就能发现，只有删除是物理删行、看不见。
 * no-store：轮询带游标，缓存了会让其它设备永远看不见变更。
 */
export async function handleSiteChanges(ctx: RouteCtx): Promise<Response> {
    const { url, api } = ctx;
    const since = url.searchParams.get("since") || undefined;
    return Response.json(await api.siteChanges(since), {
        headers: { "Cache-Control": "no-store" },
    });
}

/** `GET sites`：站点列表（可按 ?groupId= 过滤） */
export async function handleSiteList(ctx: RouteCtx): Promise<Response> {
    const { url, api } = ctx;
    const groupId = url.searchParams.get("groupId");
    // 非法值不能放过去：parseInt("abc") 是 NaN，NaN 进 bind 的行为未定义
    if (groupId !== null && !Number.isSafeInteger(Number(groupId))) {
        throw ApiError.badRequest("无效的分组ID");
    }
    const sites = await api.getSites(groupId ? parseInt(groupId) : undefined);
    return Response.json(sites);
}

/** `GET sites/{id}`：单查站点 */
export async function handleSiteGet(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }

    const site = await api.getSite(id);
    // 与 GET /api/notes/{id} 同语义：不存在就 404，不回 200 + null
    if (!site) throw ApiError.notFound("站点不存在");
    return Response.json(site);
}

/**
 * `GET sites/secret/{id}`：按需取站点密码。
 *
 * 首屏 / 列表只回 `hasPassword`，明文密码只在这里取；调用方是已登录用户，
 * `api.getSite` 自带账号隔离（别人的站点查到 null → 404）。
 * 不返回整条站点，只回密码字段，避免这个端点被当成「绕过列表脱敏」的全量读。
 */
export async function handleSiteSecret(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const id = parseInt(path.slice("sites/secret/".length), 10);
    if (isNaN(id)) throw ApiError.badRequest("无效的ID");
    const site = await api.getSite(id);
    if (!site) throw ApiError.notFound("站点不存在");
    return Response.json({ password: site.password || null });
}

/** `POST sites`：新建站点 */
export async function handleSiteCreate(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const data = await readJsonBody<SiteInput>(request);

    // 验证站点数据
    const validation = validateSite(data);
    if (!validation.valid) {
        return errorResponse(ApiError.badRequest(`验证失败: ${validation.errors?.join(", ")}`));
    }

    // 目标分组必须是自己的：批量排序路径修过同一个洞（updateSiteOrder 的
    // filterOwnedGroupIds），POST 这条路不能漏 —— 否则卡片能建进别人的分组，
    // 从自己视图里消失。
    const owned = await api.filterOwnedGroupIds([validation.sanitizedData!.group_id]);
    if (!owned.has(validation.sanitizedData!.group_id)) {
        return errorResponse(ApiError.badRequest("目标分组不存在"));
    }

    const result = await api.createSite(validation.sanitizedData as Site);
    return Response.json(result);
}

/** `PUT sites/{id}`：改站点 */
export async function handleSiteUpdate(ctx: RouteCtx): Promise<Response> {
    const { request, path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }

    const data = await readJsonBody<Partial<Site>>(request);

    // PATCH 化校验：与 POST 同一套规则（trim / 截断 / URL 规范化 / 图标清洗），
    // 只校验传了的字段。以前只有「URL 能不能 new URL」几条 —— name 可以改成
    // 空串、description/notes 没有上限、icon 不过 sanitizeIconUrl。
    const validation = validateSitePatch(data);
    if (!validation.valid) {
        return errorResponse(ApiError.badRequest(`验证失败: ${validation.errors?.join(", ")}`));
    }
    const sanitized = validation.sanitizedData as Partial<Site>;

    // 目标分组必须是自己的（同 POST；批量排序路径早已修过，这里是补单条编辑这条路）
    if (sanitized.group_id !== undefined) {
        const owned = await api.filterOwnedGroupIds([sanitized.group_id]);
        if (!owned.has(sanitized.group_id)) {
            return errorResponse(ApiError.badRequest("目标分组不存在"));
        }
    }

    const result = await api.updateSite(id, sanitized);
    if (!result) {
        // updateSite 返回 null 有两种含义：不存在/不属于当前账号，或密码清空保护拒绝。
        // 不能统一回 200 + null —— 客户端会把失败当成功。用一次只读查询区分。
        const existing = await api.getSite(id);
        if (!existing) throw ApiError.notFound("站点不存在");
        throw ApiError.conflict("站点更新被拒绝：可能是已加密密码不能直接清空");
    }
    return Response.json(result);
}

/** `DELETE sites/{id}`：软删除站点（结果含 recycleId，前端撤销时据此精确还原） */
export async function handleSiteDelete(ctx: RouteCtx): Promise<Response> {
    const { path, api, ip } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }

    // 审计并入删除事务（api 层同一个 batch）：少一次串行往返
    const result = await api.deleteSite(id, {
        action: "site.delete",
        actor: "",
        ip,
        detail: `站点 ${id}`,
    });
    return Response.json(result);
}

/** `POST sites/batch-delete`：多选删除一次请求搬完（逐个 DELETE 在 20 张卡时要等十几秒） */
export async function handleSitesBatchDelete(ctx: RouteCtx): Promise<Response> {
    const { request, api, ip } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const body = (await readJsonBody(request)) as { ids?: unknown };
    const ids = Array.isArray(body.ids)
        ? body.ids.filter((v): v is number => typeof v === "number" && Number.isInteger(v))
        : [];
    if (ids.length === 0) {
        return errorResponse(ApiError.badRequest("缺少要删除的 id"));
    }
    // 一次删太多会把 D1 单次请求顶满，也给误操作留个上限
    if (ids.length > 500) {
        return errorResponse(ApiError.badRequest("一次最多删除 500 个"));
    }
    // 审计并入删除事务（api 层同一个 batch）
    const result = await api.deleteSites(ids, {
        action: "site.batchDelete",
        actor: "",
        ip,
        detail: `站点 ${ids.length} 个`,
    });
    return Response.json(result);
}

/** `PUT group-orders`：分组批量排序 */
export async function handleGroupOrders(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const data = await readJsonArray<{ id: number; order_num: number }>(request);

    // 验证排序数据
    if (!Array.isArray(data)) {
        return errorResponse(ApiError.badRequest("排序数据必须是数组"));
    }

    for (const item of data) {
        if (
            !item.id ||
            typeof item.id !== "number" ||
            item.order_num === undefined ||
            typeof item.order_num !== "number"
        ) {
            return errorResponse(ApiError.badRequest("排序数据格式无效，每个项目必须包含id和order_num"));
        }
    }

    const result = await api.updateGroupOrder(data);
    return Response.json({ success: result });
}

/** `PUT site-orders`：站点批量排序（支持一次提交「顺序 + 所属分组」，拖拽跨组移动） */
export async function handleSiteOrders(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    // 支持一次提交「顺序 + 所属分组」，拖拽跨组移动不必再逐个请求
    const data = await readJsonArray<{
        id: number;
        order_num: number;
        group_id?: number;
    }>(request);

    // 验证排序数据
    if (!Array.isArray(data)) {
        return errorResponse(ApiError.badRequest("排序数据必须是数组"));
    }

    for (const item of data) {
        if (
            !item.id ||
            typeof item.id !== "number" ||
            item.order_num === undefined ||
            typeof item.order_num !== "number"
        ) {
            return errorResponse(ApiError.badRequest("排序数据格式无效，每个项目必须包含id和order_num"));
        }

        if (item.group_id !== undefined && typeof item.group_id !== "number") {
            return errorResponse(ApiError.badRequest("分组ID必须是数字"));
        }
    }

    // 结果里带着「成了哪几个、没成哪几个」：D1 没有跨语句事务，
    // 一批里挂掉几条是真实存在的，前端要按实际结果更新（见 App 的 bulkMove）
    const result = await api.updateSiteOrder(data);
    return Response.json(result);
}
