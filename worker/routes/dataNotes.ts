// worker/routes/dataNotes.ts
// 笔记 / 文件夹 / 标签 / 版本历史 / 批量删除的路由实现（R-04 拆 data.ts）。
//
// 这些都是「记事本」这条资源线上的 handler，与分组/站点/附件分开后，
// 主文件只留 route table 与首屏 bootstrap。handler 体与拆分前逐字一致，
// 只把私有工具改成从 ./dataShared 引入、函数加上 export。
import type { Note, NoteFolder, NoteTag } from "../../src/API/http";
import { NoteConflictError } from "../../src/utils/noteConflict";
import { ApiError, errorResponse } from "../lib/apiError";
import { readJsonBody, readJsonValue } from "./jsonBody";
import { assertOwnedSiteForNote, writeGate } from "./dataShared";
import type { RouteCtx } from "./types";

export async function handleFolderCreate(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const data = await readJsonBody<Partial<NoteFolder>>(request);
    // 白名单：只有 name / 外观两列是文件夹的字段，其它（id / user_id / count）一律不收
    const name = typeof data.name === "string" ? data.name.trim().slice(0, 80) : "";
    if (!name) throw ApiError.badRequest("文件夹名不能为空");
    if (data.parent_id !== undefined && data.parent_id !== null && (!Number.isInteger(data.parent_id) || data.parent_id <= 0)) {
        throw ApiError.badRequest("父文件夹 ID 无效");
    }
    return Response.json(
        await api.createFolder({
            name,
            parent_id: data.parent_id ?? null,
            icon: typeof data.icon === "string" ? data.icon.slice(0, 32) : null,
            color: typeof data.color === "string" ? data.color.slice(0, 32) : null,
        })
    );
}

/** `PUT notes/folders/{id}`：改文件夹（名字 / 排序 / 外观 / 父节点） */
export async function handleFolderUpdate(ctx: RouteCtx): Promise<Response> {
    const { request, path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[2]);
    if (isNaN(id)) throw ApiError.badRequest("无效的ID");

    const data = await readJsonBody<Partial<NoteFolder>>(request);
    const patch: Partial<NoteFolder> = {};
    if (typeof data.name === "string") patch.name = data.name.trim().slice(0, 80) || "";
    if (data.order_num !== undefined) patch.order_num = Number(data.order_num) || 0;
    // 文件夹外观：可空字符串 = 恢复默认样式；只收短串，防脏数据撑大行
    if (data.icon !== undefined) patch.icon = typeof data.icon === "string" ? data.icon.slice(0, 32) : null;
    if (data.color !== undefined) patch.color = typeof data.color === "string" ? data.color.slice(0, 32) : null;
    if (data.parent_id !== undefined) {
        if (data.parent_id !== null && (!Number.isInteger(data.parent_id) || data.parent_id <= 0)) {
            throw ApiError.badRequest("父文件夹 ID 无效");
        }
        patch.parent_id = data.parent_id;
    }
    const folder = await api.updateFolder(id, patch);
    if (!folder) throw ApiError.notFound("文件夹不存在");
    return Response.json(folder);
}

/** `DELETE notes/folders/{id}`：删文件夹（里面的笔记回收到「未归类」） */
export async function handleFolderDelete(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[2]);
    if (isNaN(id)) throw ApiError.badRequest("无效的ID");
    // 回收到「未归类」，orphaned 给 UI 提示用
    return Response.json(await api.deleteFolder(id));
}

/**
 * `GET notes/tag-links`：全量标签关联，形如 { "12": [3, 5] } —— 列表页算每个标签的条数
 * 要用到，逐条查会是 N+1，而这点数据一次拿到最省事。
 */
export async function handleTagLinks(ctx: RouteCtx): Promise<Response> {
    return Response.json(await ctx.api.listNoteTags());
}

/** `GET notes/tags`：标签列表 */
export async function handleTagList(ctx: RouteCtx): Promise<Response> {
    return Response.json(await ctx.api.listTags());
}

/** `POST notes/tags`：新建标签 */
export async function handleTagCreate(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const data = await readJsonBody<Partial<NoteTag>>(request);
    const name = typeof data.name === "string" ? data.name.trim().slice(0, 40) : "";
    if (!name) throw ApiError.badRequest("标签名不能为空");
    return Response.json(
        await api.createTag({ name, color: typeof data.color === "string" ? data.color : null })
    );
}

/** `PUT notes/tags/{id}`：改标签 */
export async function handleTagUpdate(ctx: RouteCtx): Promise<Response> {
    const { request, path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[2]);
    if (isNaN(id)) throw ApiError.badRequest("无效的ID");

    const data = await readJsonBody<Partial<NoteTag>>(request);
    const patch: Partial<NoteTag> = {};
    if (typeof data.name === "string") patch.name = data.name.trim().slice(0, 40) || "";
    if (data.color !== undefined) patch.color = typeof data.color === "string" ? data.color : null;
    const tag = await api.updateTag(id, patch);
    if (!tag) throw ApiError.notFound("标签不存在");
    return Response.json(tag);
}

/** `DELETE notes/tags/{id}`：删标签 */
export async function handleTagDelete(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[2]);
    if (isNaN(id)) throw ApiError.badRequest("无效的ID");
    return Response.json(await api.deleteTag(id));
}

/** `PUT notes/{id}/tags`：设置一条笔记的标签集合 */
export async function handleNoteTagAssign(ctx: RouteCtx): Promise<Response> {
    const { request, path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) throw ApiError.badRequest("无效的ID");

    const body = await readJsonBody<{ tagIds?: unknown }>(request);
    const tagIds = Array.isArray((body as { tagIds?: unknown })?.tagIds)
        ? ((body as { tagIds?: unknown[] }).tagIds as unknown[]).map(Number).filter(n => Number.isInteger(n) && n > 0)
        : [];
    return Response.json(await api.setNoteTags(id, tagIds));
}

/** `GET notes/{id}/revisions`：版本历史列表 */
export async function handleNoteRevisions(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) throw ApiError.badRequest("无效的ID");
    return Response.json(await api.listNoteRevisions(id));
}

/** `GET notes/{id}/revisions/{rev}`：单查一个版本 */
export async function handleNoteRevisionGet(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    // path 形如 notes/5/revisions/12：第 1 段是笔记 id，第 3 段是版本 id。
    const parts = path.split("/");
    const noteId = parseInt(parts[1] || "");
    const revisionId = parseInt(parts[3] || "");
    if (isNaN(noteId) || isNaN(revisionId)) {
        throw ApiError.badRequest("无效的ID");
    }
    const revision = await api.getNoteRevision(noteId, revisionId);
    if (!revision) throw ApiError.notFound("该版本不存在");
    return Response.json(revision);
}

/** `POST notes/{id}/revisions/{rev}`：把某个版本恢复成当前内容 */
export async function handleNoteRevisionRestore(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    // path 形如 notes/5/revisions/12：第 1 段是笔记 id，第 3 段是版本 id。
    const parts = path.split("/");
    const noteId = parseInt(parts[1] || "");
    const revisionId = parseInt(parts[3] || "");
    if (isNaN(noteId) || isNaN(revisionId)) {
        throw ApiError.badRequest("无效的ID");
    }
    const note = await api.restoreNoteRevision(noteId, revisionId);
    if (!note) throw ApiError.notFound("该版本不存在");
    return Response.json(note);
}

/** `GET notes/{id}`：单查笔记 */
export async function handleNoteGet(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }
    const note = await api.getNote(id);
    if (!note) throw ApiError.notFound("笔记不存在");
    return Response.json(note);
}

/** `POST notes`：新建笔记 */
export async function handleNoteCreate(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const data = await readJsonBody<Partial<Note>>(request);
    // 绑定的站点必须是自己的（#477，见 assertOwnedSiteForNote）
    if (typeof data.site_id === "number") await assertOwnedSiteForNote(api, data.site_id);
    // 只留认识的字段：请求体是用户可控的，不能让它决定往哪几列写值
    const draft: Partial<Note> = {
        title: typeof data.title === "string" ? data.title : "",
        content: typeof data.content === "string" ? data.content : "",
        pinned: Boolean(data.pinned),
        site_id: typeof data.site_id === "number" ? data.site_id : null,
        // 只对**正整数**认文件夹，其余（字符串、0、负数、数组）一律落 NULL = 未归类。
        // 不拿 `data.folder_id ?? null` 直传：0 会被当成「id 为 0 的文件夹」写进库里。
        folder_id:
            typeof data.folder_id === "number" && Number.isInteger(data.folder_id) && data.folder_id > 0
                ? data.folder_id
                : null,
    };
    return Response.json(await api.createNote(draft));
}

/** `PUT note-orders`：笔记批量排序 */
export async function handleNoteOrders(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    // ⚠️ 这个接口两种形状都认（顶层数组 / { orders }），所以不能用 readJsonBody
    // （它会把数组形状挡掉，等于把原来能用的请求改成 400 —— 改错过一次）。
    const body = await readJsonValue(request);
    const orders = Array.isArray(body)
        ? body
        : (body as { orders?: unknown }).orders;
    if (!Array.isArray(orders)) {
        throw ApiError.badRequest("无效的排序数据");
    }
    // 与 group-orders / site-orders 同一道逐项校验：元素缺 id/order_num 时
    // undefined 会直接进 bind，D1 报错变成 500 —— 应该是 400。
    for (const item of orders) {
        const row = item as { id?: unknown; order_num?: unknown } | null;
        if (
            !row ||
            typeof row.id !== "number" ||
            !Number.isSafeInteger(row.id) ||
            row.order_num === undefined ||
            typeof row.order_num !== "number"
        ) {
            throw ApiError.badRequest("排序数据格式无效，每个项目必须包含id和order_num");
        }
    }
    return Response.json({
        success: await api.updateNoteOrder(orders as { id: number; order_num: number }[]),
    });
}

/** `PUT notes/{id}`：改笔记（含乐观并发与归档 / 文件夹字段的白名单） */
export async function handleNoteUpdate(ctx: RouteCtx): Promise<Response> {
    const { request, path, api } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }
    const data = await readJsonBody<Partial<Note>>(request);
    const patch: Partial<Note> = {};
    if (typeof data.title === "string") patch.title = data.title;
    if (typeof data.content === "string") patch.content = data.content;
    if (data.pinned !== undefined) patch.pinned = Boolean(data.pinned);
    // 收藏（2026-10-09 与置顶分离）
    if (data.starred !== undefined) patch.starred = Boolean(data.starred);
    // 乐观并发：客户端带上「我改的是哪一版」。老客户端不传 → 不校验（照旧覆盖）
    if (typeof data.rev === "number" && Number.isInteger(data.rev) && data.rev >= 0) {
        patch.rev = data.rev;
    }
    // 显式传 null 才解除与站点的关联
    if (data.site_id !== undefined) {
        patch.site_id = typeof data.site_id === "number" ? data.site_id : null;
        // 绑定的站点必须是自己的（#477，见 assertOwnedSiteForNote）
        if (typeof patch.site_id === "number") await assertOwnedSiteForNote(api, patch.site_id);
    }
    // ⚠️ 阶段三的归档列。**漏了这一行就是「点了归档按钮，刷新又变回来」**：
    // 路由层白名单是照抄字段的，notes.ts 里认 archived 这里没认，
    // 请求不报错、HTTP 200，只是字段被静默丢掉（实测 archived: true → 回显 0）。
    if (data.archived !== undefined) patch.archived = Boolean(data.archived);
    // 阶段三收尾：归入 / 移出文件夹（显式传 null = 移到未归类，这和站点 site_id 一个语义）
    if (data.folder_id !== undefined) {
        patch.folder_id =
            typeof data.folder_id === "number" &&
            Number.isInteger(data.folder_id) &&
            data.folder_id > 0
                ? data.folder_id
                : null;
    }
    try {
        const note = await api.updateNote(id, patch);
        if (!note) throw ApiError.notFound("笔记不存在");
        return Response.json(note);
    } catch (error) {
        // 乐观并发冲突：不是错误，是「有人在别处改过」这句话。
        // 带上当前内容，前端才能让用户现场决定「覆盖 / 看别人的版本」。
        if (error instanceof NoteConflictError) {
            // 走统一的 ApiError：code 是机器可读的，对方的版本放 details.note。
            // 旧形状（顶层 note + error 是字符串）客户端也仍然认，所以这次替换
            // 不需要前后端同时上线 —— 老客户端读到新形状照样能弹出冲突框。
            return errorResponse(
                ApiError.conflict(error.message, { note: error.note })
            );
        }
        throw error;
    }
}

/** `DELETE notes/{id}`：软删除笔记（审计并入删除事务） */
export async function handleNoteDelete(ctx: RouteCtx): Promise<Response> {
    const { path, api, ip } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const id = parseInt(path.split("/")[1]);
    if (isNaN(id)) {
        throw ApiError.badRequest("无效的ID");
    }
    // 审计并入删除事务（api 层同一个 batch）：少一次串行往返，
    // 且「删了」与「记了审计」同生同死
    return Response.json(
        await api.deleteNote(id, {
            action: "note.delete",
            actor: "",
            ip,
            detail: `笔记 ${id}`,
        })
    );
}

/**
 * `POST notes/batch-delete`：多选删除一次请求搬完。
 *
 * 与 `POST sites/batch-delete` 同一套来由（那边是「20 张卡逐个 DELETE 要等十几秒」
 * 逼出来的）：一手请求把整组 id 交给 api 层，由它切批 + 每批一个 db.batch，
 * 界面才能一次更新、不再一条条消失。
 *
 * ⚠️ 幂等由 handleDataRoutes 对写方法统一套 withIdempotency，这里**不要**再包一层。
 */
export async function handleNotesBatchDelete(ctx: RouteCtx): Promise<Response> {
    const { request, api, ip } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;

    const body = (await readJsonBody(request)) as { ids?: unknown };
    const ids = Array.isArray(body.ids)
        ? body.ids.filter(
              (v): v is number => typeof v === "number" && Number.isInteger(v) && v > 0
          )
        : [];
    if (ids.length === 0) {
        return errorResponse(ApiError.badRequest("缺少要删除的 id"));
    }
    // 一次删太多会把 D1 单次请求顶满，也给误操作留个上限（与 sites 侧一致）
    if (ids.length > 500) {
        return errorResponse(ApiError.badRequest("一次最多删除 500 个"));
    }
    // 审计一条，detail 只写条数（照 sites/batch-delete 的口径，不把每个 id 塞进审计）
    const result = await api.deleteNotes(ids, {
        action: "note.batchDelete",
        actor: "",
        ip,
        detail: `笔记 ${ids.length} 个`,
    });
    return Response.json(result);
}
