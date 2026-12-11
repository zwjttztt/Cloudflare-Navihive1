// worker/routes/dataShared.ts
// data.ts 的共享闸门与小工具（R-04 拆 data.ts）。
//
// 为什么单独一个文件：附件域搬出去后，writeGate / currentUserIdOf 这类
// 「所有写路由都要用」的东西若留在 data.ts，会形成 data.ts ↔ 子域的循环 import。
// 放这里，两边都只依赖本文件。
import { ApiError, API_ERROR_CODES, type ApiErrorStatus } from "../lib/apiError";
import { enforceWriteGuard, writeBucket } from "../loginGuard";
import type { RouteCtx } from "./types";

export function parsePositiveInt(raw: string | null): number | null {
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
}

/** 当前账号 id。单账号部署下可能是 null —— attachments 的 key 用 0 占位 */
export function currentUserIdOf(ctx: RouteCtx): number {
    return (ctx.api as unknown as { currentUserId: number | null }).currentUserId ?? 0;
}

/**
 * 上传配额那三道闸（worker/attachments.ts 的 checkUploadQuota）返回的是
 * `{ status: number; error: string }` —— status 有 501 / 400 / 409 / 413 / 429 五种，
 * 而 ApiError 只收白名单里的状态号。这里按状态号挑对应的 code：
 * 状态号**照原样回**（迁移前后行为一致，客户端拿到的状态码一个没变），
 * 认不出的落 bad_request。
 */
export function quotaError(quota: { status: number; error: string }): ApiError {
    const code =
        quota.status === 413
            ? API_ERROR_CODES.payloadTooLarge
            : quota.status === 409
              ? API_ERROR_CODES.conflict
              : quota.status === 429
                ? API_ERROR_CODES.rateLimited
                : quota.status === 501
                  ? API_ERROR_CODES.notImplemented
                  : API_ERROR_CODES.badRequest;
    return new ApiError(quota.status as ApiErrorStatus, code, quota.error);
}

/**
 * 写操作限速闸门：分组 / 站点 / 笔记的增删改与批量操作都要先过这一道。
 * 放行返回 null，撞上限速返回已经填好 Retry-After 的 429，调用处直接 return 出去。
 * GET 一律不过闸 —— 读不消耗 D1 写入配额，也不该因为「翻了几页」就把人锁住。
 *
 * 原来它是 dispatchDataRoutes 里的一个闭包（吃 request / api / trustXFF 那三个局部量）；
 * 分发改成表驱动之后 handler 都在模块级，所以改成从 ctx 现算 —— 算出来的
 * 桶名与调用时机跟以前一模一样，只是不再依赖某次调用的作用域。
 *
 * ⚠️ trustXFF / trustXRealIp 必须原样传下去（两个都传，别只传一个）：
 * 漏传时默认 false，反代后面所有人会落进同一个桶，一个人刷满额度全站被 429。
 */
export const writeGate = (ctx: RouteCtx): Promise<Response | null> => {
    const {
        request,
        api,
        trustXFF,
        trustXRealIp,
    } = ctx;
    return enforceWriteGuard(api, writeBucket(request, api.getCurrentUserId(), trustXFF, trustXRealIp));
};

/**
 * 笔记绑定站点前，先确认这张卡片是自己的（#477）。
 *
 * 与 `POST /api/sites` 里「目标分组必须是自己的」是同一个洞：绑定关系存在
 * 笔记那一侧（`notes.site_id`），如果这里不校验，任何人都能把自己的笔记挂到
 * **别人的站点 id** 上。危害不只是脏数据 —— 那位用户在自己的卡片上会看到
 * 一篇莫名其妙的笔记标题，点开还能读到正文，等于一个反向的信息泄露口。
 *
 * getSite 走 scopeSql，读不到（不存在 / 不是自己的）一律 400：
 * 用 404 会把「这个 id 存在但不属于你」和「压根没有」区分开。
 */
export async function assertOwnedSiteForNote(api: RouteCtx["api"], siteId: number): Promise<void> {
    const site = await api.getSite(siteId);
    if (!site) throw ApiError.badRequest("目标站点不存在");
}
