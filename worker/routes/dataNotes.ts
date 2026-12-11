// worker/routes/dataNotes.ts
// 笔记 / 文件夹 / 标签 / 版本历史 / 批量删除的路由实现（R-04 拆 data.ts）。
//
// 这些都是「记事本」这条资源线上的 handler，与分组/站点/附件分开后，
// 主文件只留 route table 与首屏 bootstrap。handler 体与拆分前逐字一致，
// 只把私有工具改成从 ./dataShared 引入、函数加上 export。
import type { Note, NoteFolder, NoteTag } from "../../src/API/http";
import { NoteConflictError } from "../../src/utils/noteConflict";
import { ApiError, errorResponse } from "../lib/apiError";
import { segmentCJK, FTS_CONTENT_LIMIT } from "../../src/utils/ftsQuery";
import { readJsonBody, readJsonValue } from "./jsonBody";
import { currentUserIdentity } from "./account";
import { assertOwnedSiteForNote, parsePositiveInt, writeGate } from "./dataShared";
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

/** `GET notes/shares`：自己发出的笔记分享清单 */
export async function handleNoteShares(ctx: RouteCtx): Promise<Response> {
    return Response.json(await ctx.api.listNoteShares());
}

/** `POST notes/reindex`：重建全文索引 */
export async function handleNotesReindex(ctx: RouteCtx): Promise<Response> {
    const { api, env } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;
    await api.migrate();
    await api.migrateNotesFtsTable();
    if (!api.notesFtsReady) throw ApiError.serviceUnavailable("当前数据库不支持全文索引，搜索已使用备用模式");
    const notes = await api.listNotes();
    // 每条只重建读取后未被其他请求改写的版本，不能用旧快照覆盖并发保存的新索引。
    //
    // ⚠️ 定位一律走 **rowid**（2026-10-28）：notes_fts 的 note_id 是 UNINDEXED 列，
    // `WHERE note_id = ?` 在 fts5 上只能整表扫（1 万条 1.14ms/次 vs rowid 0.007ms，
    // EQP 从 `INDEX 0:` 变 `INDEX 0:=`）。契约是「fts 行的 rowid 恒等于 notes.id」，
    // 见 internals.ts NOTES_FTS_TABLE_SQL。孤儿清理那段改用 rowid 之后语义完全等价
    // （迁移步骤 notes-fts-rowid 已经把老库按新契约重建过）。
    const statements = [env.DB.prepare(
        "DELETE FROM notes_fts WHERE user_id IS ? AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.id = notes_fts.rowid AND n.user_id IS notes_fts.user_id)"
    ).bind(api.currentUserId)];
    for (const note of notes) {
        statements.push(env.DB.prepare(
            "DELETE FROM notes_fts WHERE user_id IS ? AND rowid = ? AND EXISTS (SELECT 1 FROM notes WHERE id = ? AND user_id IS ? AND rev IS ?)"
        ).bind(api.currentUserId, note.id, note.id, api.currentUserId, note.rev ?? null));
        statements.push(env.DB.prepare(
            "INSERT INTO notes_fts (rowid, note_id, user_id, title, body) SELECT id, id, user_id, ?, ? FROM notes WHERE id = ? AND user_id IS ? AND rev IS ?"
        ).bind(segmentCJK(note.title ?? ""), segmentCJK((note.content ?? "").slice(0, FTS_CONTENT_LIMIT)), note.id, api.currentUserId, note.rev ?? null));
    }
    // D1 batch 保证同一条删除与插入原子化；控制单批大小，避免大型笔记库超限。
    for (let i = 1; i < statements.length; i += 80) await env.DB.batch(statements.slice(i, i + 80));
    await statements[0].run();
    return Response.json({ success: true, count: notes.length });
}

/** `GET notes/stats`：数据页概览「双链 / 版本历史」两格的全站计数（只读，不走 writeGate） */
export async function handleNotesStats(ctx: RouteCtx): Promise<Response> {
    return Response.json(await ctx.api.notesStats());
}

/**
 * `GET notes/changes`：跨设备变更轮询（2026-10-11）——自 since 以来的变更计数
 * + 文件夹/标签快照。只读、轻量（不回正文），客户端发现变更后自己走 reload()。
 * no-store：轮询响应带游标，缓存了会让其它设备永远看不见变更。
 *
 * ?fp=（2026-10-28）：客户端上一轮拿到的快照指纹。与本轮相同 → 服务端只回
 * `{unchanged:true, fingerprint}`，三个快照字段回空（省掉每轮几十 KB 的死数据）。
 * 不带 fp 就是老行为：永远回全量快照。
 */
export async function handleNotesChanges(ctx: RouteCtx): Promise<Response> {
    const { url, api } = ctx;
    const since = url.searchParams.get("since") || undefined;
    const fp = url.searchParams.get("fp") || undefined;
    return Response.json(await api.notesChanges(since || undefined, fp || undefined), {
        headers: { "Cache-Control": "no-store" },
    });
}

/**
 * `POST notes/search`：服务端全文检索（2026-10-09）——有 FTS5 就走索引 + bm25 排序，
 * 没有就退回 LIKE 全表扫；前端拿到的是同一份形状（id + 摘要 + 分数）。
 * 只读，不走 writeGate；但它确实查库，所以还是过一次登录守卫。
 * 请求体可能压根不是 JSON（老客户端 / 探测请求）：解析失败就当空查询，
 * 别把 500 抛给用户 —— 搜索失败的结果是「列表照常显示」，不是「页面报错」。
 */
export async function handleNotesSearch(ctx: RouteCtx): Promise<Response> {
    const { request, api } = ctx;
    let body: { query?: unknown; limit?: unknown };
    try {
        body = await readJsonBody<{ query?: unknown; limit?: unknown }>(request);
    } catch {
        body = {};
    }
    const query = typeof body?.query === "string" ? body.query : "";
    const limit = typeof body?.limit === "number" ? body.limit : 50;
    if (!query.trim()) return Response.json({ mode: "like", results: [] });
    return Response.json(await api.searchNotes(query, limit), {
        headers: { "Cache-Control": "no-store" },
    });
}

/**
 * `POST notes/import`：导入「记事本导出」JSON —— 只动记事本，按 uuid 合并（文件较新才覆盖）。
 * 是写操作，走 writeGate 限速；失败由 api 层整批回滚。
 */
export async function handleNotesImport(ctx: RouteCtx): Promise<Response> {
    const { request, api, ip } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;
    const body = await readJsonBody<{ kind?: unknown; notes?: unknown }>(request);
    const incoming = body?.notes;
    if (!body || !Array.isArray(incoming)) {
        throw ApiError.badRequest("文件里没有笔记数据（这不是记事本导出的 JSON）");
    }

    const result = await api.importNotesData(body as never);

    // 数据面审计（第 5 条）：整份记事本一次性写库，是这个模块里唯一「一个请求改掉
    // 整站笔记」的入口 —— 与删站点同一个量级，必须有痕。
    //
    // detail 只写**条数**：审计表要长期保留（默认 7 天、周清最长多留 7 天），
    // 它不是第二份数据副本 —— 标题 / 正文 / 附件 URL 一个字都不许进来。
    // writeAudit 内部整段 try/catch，所以这里不包 try、也不因它失败中断主流程；
    // await 只是为了在响应发出去之前把这一行落定（Workers 里响应后的 promise 会被掐掉）。
    // actor 取当前账号名（拿不到就是空串，单账号部署下 currentUserIdentity 回 guest）。
    const actor = (await currentUserIdentity(api).catch(() => null))?.username ?? "";
    await api.writeAudit("data.import", actor, ip, JSON.stringify({ notes: incoming.length }));

    return Response.json(result);
}

/**
 * `notes/{id}/share`：单个笔记的分享配置。
 * 与 groups/{id}/share 同一套语义；同样**没有方法条件**，其余方法落到 405。
 */
export async function handleNoteShare(ctx: RouteCtx): Promise<Response> {
    const { request, path, method, api } = ctx;
    const id = Number(path.split("/")[1]);
    const headers = { "Cache-Control": "no-store" };
    if (!Number.isSafeInteger(id) || id <= 0) return errorResponse(ApiError.badRequest("无效的ID"), { headers });
    if (method === "GET") return Response.json(await api.getNoteShare(id), { headers });
    if (method === "PUT") {
        // 更新有效期但保留 token（链接不变）—— inkstone 的「更新设置」同语义
        const limited = await writeGate(ctx);
        if (limited) return limited;
        const { days, password } = await readJsonBody<{ days?: unknown; password?: unknown }>(request);
        if (days !== null && days !== 1 && days !== 7 && days !== 30) {
            return errorResponse(ApiError.badRequest("有效期仅支持1、7、30天或永久"), { headers });
        }
        // password：string = 重设口令；null = 清除口令；不传 = 保持
        const pw = password === undefined ? undefined
            : (typeof password === "string" && password.length > 0 ? password : null);
        const share = await api.updateNoteShare(id, days, pw);
        if (!share) return errorResponse(ApiError.notFound("分享不存在"), { headers });
        return Response.json(share, { headers });
    }
    if (method === "POST" || method === "DELETE") {
        const limited = await writeGate(ctx);
        if (limited) return limited;
        if (method === "DELETE") return Response.json(await api.revokeNoteShare(id), { headers });
        const { days, password } = await readJsonBody<{ days?: unknown; password?: unknown }>(request);
        if (days !== null && days !== 1 && days !== 7 && days !== 30) {
            return errorResponse(ApiError.badRequest("有效期仅支持1、7、30天或永久"), { headers });
        }
        // password：非空 string = 设访问口令；null/空/不传 = 不设（公开）
        const pw = password === undefined ? null
            : (typeof password === "string" && password.length > 0 ? password : null);
        const share = await api.createNoteShare(id, days, pw);
        if (!share) return errorResponse(ApiError.notFound("笔记不存在"), { headers });
        return Response.json(share, { headers });
    }
    return errorResponse(ApiError.methodNotAllowed(), { headers });
}

/**
 * `GET notes`：笔记列表。
 *
 * ?fields=list：列表只要摘要，不回正文（笔记多了以后这一份能到 MB 级）。
 * 不带这个参数就是原来的全量形状，老客户端不受影响。
 * 前端**现在默认不开**：几十条笔记时列表带正文才 2 KB，开了反而让
 * 每次点开笔记多一次往返。这是给「笔记涨到几百条」那天准备的阀门。
 *
 * 分页（2026-10-28）：两个参数都是**可选**，不带就是原来的全量列表 ——
 * 导出 / 备份 / 重建索引都靠「不带参数 = 全都要」这条语义，别给默认值。
 * 解析失败（非数字 / 负数 / 0）一律当没传：宁可多回几条，也不要静默回空列表。
 */
export async function handleNotesList(ctx: RouteCtx): Promise<Response> {
    const { url, api } = ctx;
    const summary = url.searchParams.get("fields") === "list";
    const limit = parsePositiveInt(url.searchParams.get("limit"));
    const offset = parsePositiveInt(url.searchParams.get("offset"));
    const notes = await api.listNotes({
        summary,
        ...(limit === null ? {} : { limit }),
        ...(offset === null ? {} : { offset }),
    });
    return Response.json(notes);
}

/** `GET notes/count`：笔记条数 */
export async function handleNotesCount(ctx: RouteCtx): Promise<Response> {
    return Response.json({ count: await ctx.api.countNotes() });
}

/** `GET notes/folders`：文件夹列表 */
export async function handleFolderList(ctx: RouteCtx): Promise<Response> {
    return Response.json(await ctx.api.listFolders());
}
