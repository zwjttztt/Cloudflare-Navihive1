// worker/routes/dataAttachments.ts
// 附件路由实现（R-04 拆 data.ts）：上传 / 列表 / 取图 / 改名 / 改内容 / 删除 / 清理。
//
// 全部 handler 与它们的私有工具都搬到这里；共享闸门从 ./dataShared 引，
// 主文件只保留路由表里的引用。
import { ApiError, API_ERROR_CODES, errorResponse } from "../lib/apiError";
import { readImageSize } from "../imageSize";
import {
    ATTACHMENT_MAX_BYTES,
    attachmentObjectKey,
    acquireUploadLease,
    checkReplaceQuota,
    checkUploadQuota,
    finishAttachmentDeletion,
    imageExtension,
    putAttachmentObject,
    readAttachmentObject,
    recordUpload,
    releaseUploadLease,
    sniffImageMime,
    sniffTextMime,
    textExtension,
} from "../attachments";
import { readJsonBody } from "./jsonBody";
import { currentUserIdOf, quotaError, writeGate } from "./dataShared";
import type { RouteCtx } from "./types";

/**
 * 图片上传（2026-07）。
 *
 * 请求体是**原始二进制**（前端 `fetch(url, {method:"POST", body: file, headers})`），
 * 不是 multipart、也不是 base64 ——
 *   base64 会把体积撑大 33%，而单文件上限就是 KV 单条的 25MB，base64 之后必然超；
 *   multipart 要在 Worker 里手写解析（`request.formData()` 对 25MB 的体很吃内存），
 *   而我们只需要一个文件 + 一个文件名，用不上那么多表单字段。
 * 元数据（文件名 / 归属笔记）走 query 或 header，不塞进 body。
 *
 * 类型**不信 Content-Type**：客户端可以随便写。我们嗅探文件头
 * （sniffImageMime），只放行 PNG/JPEG/GIF/WebP/AVIF。
 * SVG 故意不在白名单里 —— 它能带脚本，正文里的 `<img src=…svg>` 由浏览器原生解析，
 * 绕过我们的渲染层。
 * 2026-10-18 起追加纯文本（sniffTextMime）：txt / json，按内容判定
 * （UTF-8 + 无 NUL + 控制字符占比；JSON 还要整体 parse 通过）。文本附件
 * 下载时按 text/plain;charset=utf-8 出，浏览器只当纯文本，不构成 XSS 面。
 */
async function handleUploadAttachment(ctx: RouteCtx): Promise<Response> {
    const { request, env } = ctx;

    // ⚠️ 先按 Content-Length 拒掉超大请求体（省得真去读 100MB 进内存）：
    // Workers 的请求体有上限，超了会直接 413/500，报错还不友好。
    const declared = Number(request.headers.get("Content-Length") ?? "0");
    if (declared > ATTACHMENT_MAX_BYTES) {
        throw ApiError.tooLarge(
            `单个文件不能超过 ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)}MB`
        );
    }

    const bytes = new Uint8Array(await request.arrayBuffer());
    // ⚠️ 租约（P2-4）：拿在**路由层**，包住「校验 + 写对象 + 写 D1」全程。
    // 原来租约藏在 checkUploadQuota 里，判完配额就放 —— 两个并发上传可以都通过
    // 检查再各自写盘，1GB 配额能被写出 1.1GB。现在校验到落库全程持锁。
    // key 按用户（quotaLeaseKey）：不同账号的上传互不阻塞，同一账号串行化。
    const lease = await acquireUploadLease(env, currentUserIdOf(ctx));
    if (!lease) {
        throw quotaError({ status: 409, error: "另一个上传正在进行，请稍后重试" });
    }
    try {
        return await persistUploadedAttachment(ctx, bytes);
    } finally {
        await releaseUploadLease(env, lease);
    }
}

/** 上传主体：配额判定 → 嗅探 MIME → 写对象 → 写 D1 元数据。**调用方必须已持租约** */
async function persistUploadedAttachment(ctx: RouteCtx, bytes: Uint8Array): Promise<Response> {
    const { request, api, env } = ctx;
    // 配额判定（每小时次数 / 总量 / 存储通道 / 单文件上限）。
    // 租约已由 handleUploadAttachment 持有（先拿锁再算配额，照 inkstone storage.ts:44），
    // 否则并发下配额会算错。
    const quota = await checkUploadQuota(env, currentUserIdOf(ctx), bytes.byteLength);
    if (!quota.ok) throw quotaError(quota);

    // 嗅探文件头定类型：先试图片，再试纯文本（txt/json，2026-10-18）
    let mime = sniffImageMime(bytes);
    let ext = mime ? imageExtension(mime) : null;
    if (!mime || !ext) {
        const textMime = sniffTextMime(bytes);
        const textExt = textMime ? textExtension(textMime) : null;
        if (textMime && textExt) {
            mime = textMime;
            ext = textExt;
        }
    }
    if (!mime || !ext) {
        throw ApiError.unsupportedMedia("只支持 PNG / JPEG / GIF / WebP / AVIF 图片与 txt / json 纯文本（按文件内容判定，不看文件名）");
    }

    const id = crypto.randomUUID();
    const key = attachmentObjectKey(currentUserIdOf(ctx), id);
    // 文件名只用于展示与下载；剥掉路径分隔符与控制字符，避免它出现在响应头里时出问题
    const rawName = new URL(request.url).searchParams.get("filename") ?? "";
    // ⚠️ 不拼扩展名（对齐 inkstone）：`probe.png` 就该是 `probe.png`，
    // 拼了会变成 `probe.png.png`。ext 只用于对象 key，不进展示名。
    const filename = sanitizeFilename(rawName);
    const noteIdRaw = new URL(request.url).searchParams.get("noteId");
    const noteId = noteIdRaw ? Number(noteIdRaw) : null;
    // N1：归属校验。以前只判断「是正整数」就写进 attachments.note_id，
    // 与已修的「笔记绑站点」(#477) 同型遗漏。getNote 走 scopeSql，
    // 读不到（不存在 / 不是自己的）一律 400，不区分「存在但不属于你」。
    if (noteId !== null && Number.isInteger(noteId) && noteId > 0) {
        const owned = await api.getNote(noteId);
        if (!owned) throw ApiError.badRequest("归属笔记不存在");
    }

    try {
        await putAttachmentObject(env, quota.storage, key, bytes, {
            userId: currentUserIdOf(ctx),
            mime,
        });
    } catch (error) {
        // ⚠️ 对象写失败**不能**写 D1 记录 —— 否则留下一条指向不存在对象的元数据，
        // 用户刷新后图裂了却删不掉。
        console.error("附件对象写入失败", error);
        throw ApiError.badGateway("图片写入存储失败，请稍后重试");
    }

    try {
        await api.createAttachment({
            id,
            note_id: Number.isInteger(noteId) && (noteId as number) > 0 ? noteId : null,
            filename,
            mime,
            size: bytes.byteLength,
            storage: quota.storage,
            object_key: key,
        });
        const dimensions = readImageSize(bytes, mime);
        if (dimensions) await env.DB.prepare("UPDATE attachments SET width = ?, height = ? WHERE id = ?").bind(dimensions.width, dimensions.height, id).run();
        await recordUpload(env, currentUserIdOf(ctx));
    } catch (error) {
        // 对象已落盘但 D1 元数据写入失败 → 永久孤儿对象。入队一个 GC 任务，
        // 让现有的附件清理 cron（消费 auth.attachment.gc.% 前缀）把孤儿对象回收掉。
        try {
            await env.DB.prepare("INSERT OR REPLACE INTO configs (key, value) VALUES (?, ?)")
                .bind(`auth.attachment.gc.${id}`, JSON.stringify({ storage: quota.storage, objectKey: key })).run();
        } catch (gcError) {
            console.error("附件孤儿对象 GC 任务入队失败:", gcError);
        }
        console.error("附件元数据写入失败（已入队对象 GC）:", error);
        throw new ApiError(500, API_ERROR_CODES.internal, "附件记录写入失败，请稍后重试");
    }

    // 回 URL 而不是字节：前端拿到 URL 就能插进正文。
    // ⚠️ 这个 URL 走鉴权，所以 <img> 不能直接用它 —— 前端要 fetch 成 blob 再 set src
    // （见 NotesPage 的 attachImage 流程）。
    return Response.json({
        id,
        url: `/api/notes/attachments/${id}`,
        filename,
        mime,
        size: bytes.byteLength,
    }, { status: 201 });
}

/**
 * 文件名净化（对齐 inkstone `sanitizeAttachmentFilename`）。
 *
 * ⚠️ 三个细节都是照抄的，别自己发挥：
 *  1. 危险字符是**替换成 `-`** 不是删除 —— 删掉会让 `a/b.png` 变成 `ab.png`，
 *     用户看不出自己原来的分隔符在哪；inkstone 用 `-` 保住可读性。
 *  2. **不追加扩展名**。原始文件名通常自带 `.png`；我们之前追加 `.${ext}`
 *     会产出 `probe.png.png`。真没后缀的文件就让它没后缀 —— 后缀只影响
 *     下载时的「另存为」名字，不影响显示（Content-Type 由 mime 决定）。
 *  3. 剥掉前导点（`..` / `.hidden`），防它落到对象 key 里被当成相对路径。
 *
 * ⚠️ 控制字符不能直接写进正则字面量 —— eslint 的 no-control-regex 会拦
 * （它防的是「正则里混入终端控制序列」欺骗日志/终端）。用字符码过滤，
 * 同样效果且不触规则。
 */
function sanitizeFilename(name: string): string {
    const cleaned = Array.from(name)
        .map(ch => ("[\\/:*?\"<>|]".includes(ch) ? "-" : ch))
        .filter(ch => (ch.codePointAt(0) ?? 0) > 0x1f)
        .join("")
        .replace(/^\.+/, "")
        .trim();
    return (cleaned || "file").slice(0, 180);
}

/**
 * 重命名用的文件名归一（2026-10-19）：先按上传那套净化，再**锁定扩展名**。
 *
 * 为什么锁扩展名：附件类型是上传那一刻按内容嗅探定死的（mime 存在 D1 里），
 * 用户把 `data.json` 改成 `data.txt` 并不会让正文变文本、也不会让下载类型改掉，
 * 只会让「名字说的」和「实际是」对不上 —— 下次打开就是「明明是 txt 却按 json 解析」。
 * 所以扩展名跟着 mime 走，用户只改主名。
 */
function normalizeAttachmentFilename(raw: string, mime: string): string {
    const locked = textExtension(mime) ?? imageExtension(mime) ?? "";
    // sanitizeFilename 已经处理了路径分隔符 / 控制字符 / 前导点，并兜了空名
    const base = sanitizeFilename(raw).replace(/\.[A-Za-z0-9]+$/, "").trim() || "file";
    if (!locked) return base.slice(0, 120);
    // 先给扩展名留位置再截断，否则长名字会把 `.json` 切掉
    return `${base.slice(0, 120 - locked.length - 1)}.${locked}`;
}

/**
 * 重命名附件（2026-10-19，用户要「上传后的 txt / json 能重命名」）。
 *
 * 只改 D1 里的 `filename`，对象 key 与附件 id 都不动 —— 正文里的链接是
 * `/api/notes/attachments/<id>`，所以笔记里的链接不会失效（这是整个方案的地基）。
 * 正文里那行链接的**显示名**由 api.renameAttachment 顺手同步。
 *
 * 带确认过的原文件名回来（可能被净化 / 锁定扩展名），UI 直接显示返回值，
 * 不要拿用户输入的字符串当结果。
 */
async function handleRenameAttachment(ctx: RouteCtx, id: string): Promise<Response> {
    const { request, api } = ctx;
    const body = (await readJsonBody(request)) as { filename?: unknown };
    if (typeof body.filename !== "string" || !body.filename.trim()) {
        throw ApiError.badRequest("文件名不能为空");
    }
    // 先查一条拿 mime（决定扩展名锁哪个），顺便做归属校验（scopeSql 在 api 层）
    const found = await api.getAttachment(id);
    if (!found) throw ApiError.notFound("附件不存在");

    const filename = normalizeAttachmentFilename(body.filename, found.mime);
    const result = await api.renameAttachment(id, filename);
    if (!result.ok) throw ApiError.notFound(result.error);
    return Response.json({ id, filename: result.filename, updatedNotes: result.updatedNotes.length });
}

/**
 * 原地改写文本附件的内容（2026-10-19 附件预览弹窗的「编辑」）。
 *
 * 只在 **txt / json** 上开放：图片改内容没有意义（改完也不是合法图片），
 * 而类型边界不能靠「前端只对文本显示编辑按钮」——必须后端拒绝。
 *
 * 写的是**同一个对象 key**（覆盖），所以附件 id、正文链接全都不变。
 * 大小按增量算配额：改大才检查（改小永远放行）。
 */
async function handleUpdateAttachmentContent(ctx: RouteCtx, id: string): Promise<Response> {
    const { request, api, env } = ctx;
    const declared = Number(request.headers.get("Content-Length") ?? "0");
    if (declared > ATTACHMENT_MAX_BYTES) {
        throw ApiError.tooLarge(
            `单个文件不能超过 ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)}MB`
        );
    }

    const found = await api.getAttachment(id);
    if (!found) throw ApiError.notFound("附件不存在");
    // 只有纯文本可以编辑（扩展名白名单与上传同一份，不另立一套）
    const lockedExt = textExtension(found.mime);
    if (!lockedExt) throw ApiError.badRequest("只有 txt / json 附件可以直接编辑");
    if (!found.object_key) {
        throw new ApiError(500, API_ERROR_CODES.internal, "附件记录不完整");
    }

    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength === 0) throw ApiError.badRequest("内容不能为空");
    if (bytes.byteLength > ATTACHMENT_MAX_BYTES) {
        throw ApiError.tooLarge(
            `单个文件不能超过 ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)}MB`
        );
    }
    // ⚠️ 编辑后的内容也要过嗅探：否则能把二进制塞进一个 txt 附件里，
    // 于是「文本附件只当纯文本出」这条边界被从后门绕开。
    const sniffed = sniffTextMime(bytes);
    if (!sniffed) throw ApiError.unsupportedMedia("内容不是合法的 UTF-8 文本");

    const quota = await checkReplaceQuota(env, currentUserIdOf(ctx), bytes.byteLength - Number(found.size ?? 0));
    if (!quota.ok) throw quotaError(quota);

    try {
        await putAttachmentObject(env, found.storage, found.object_key, bytes, {
            userId: currentUserIdOf(ctx),
            mime: found.mime,
        });
    } catch (error) {
        console.error("附件内容改写失败", error);
        throw ApiError.badGateway("内容写入存储失败，请稍后重试");
    }

    // 对象已换，元数据跟进（size 影响配额与列表显示）。
    // mime 故意保持原值：扩展名锁定了，类型不能因为「这次内容长得像 json」就漂移。
    await env.DB.prepare("UPDATE attachments SET size = ?1 WHERE id = ?2")
        .bind(bytes.byteLength, id)
        .run();
    return Response.json({ id, size: bytes.byteLength, mime: found.mime });
}

/**
 * 附件下载头（2026-10-19）。
 *
 * `inline` 保持原样（点开链接直接在标签页里看文本，而不是掉进下载栏）——
 * 前端的预览弹窗走 fetch，不依赖这个头；它只负责「另存为」时的默认文件名。
 *
 * ⚠️ 三处细节：
 *  1. `filename*` 是 RFC 5987 的百分号编码形式，中文名靠它；
 *  2. 同时给纯 ASCII 的 `filename="..."` 兜底：不认识 `filename*` 的老客户端
 *     会退回这一份，总比拿到 uuid 强；
 *  3. `encodeURIComponent` 不转义 `!'()*`，而 RFC 5987 的 attr-char 不允许
 *     `'()*` —— 文件名里带个括号就会让整个头被解析器丢弃，这里手动补转义。
 */
function contentDisposition(filename: string): string {
    const name = (filename || "file").slice(0, 120);
    const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
    const encoded = encodeURIComponent(name).replace(
        /['()*]/g,
        ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
    );
    return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * `POST notes/attachments`：上传附件本体。
 *
 * ⚠️ 上传用 **raw body**（不是 multipart、不是 base64）：
 * base64 会把体积撑大 33%，而我们单文件上限就是 KV 单条的 25MB ——
 * base64 之后必然超。前端用 `fetch(url, { method:"POST", body: file })`
 * 直接把二进制送上来，服务端只读 Content-Type 定类型、**不解析** body 结构。
 * 真正的类型判定靠**嗅探文件头**（sniffImageMime），不信客户端说的。
 */
export async function handleAttachmentUpload(ctx: RouteCtx): Promise<Response> {
    const limited = await writeGate(ctx);
    if (limited) return limited;
    return await handleUploadAttachment(ctx);
}

/** `GET notes/attachments/list`：附件元数据列表（不带 object_key，见 api 层） */
export async function handleAttachmentList(ctx: RouteCtx): Promise<Response> {
    return Response.json(await ctx.api.listAttachments());
}

/**
 * `GET notes/attachments/{id}`：取图。
 *
 * ⚠️ 会走鉴权（整条 /api 都在鉴权后面），所以前端 <img> 不能直接
 * 用这个 URL —— 要么走 fetch + blob，要么由后端对公开笔记的图片走免鉴权通道。
 * 现在的做法见 public.ts（笔记分享页的图片走 /api/public/... ）。
 */
export async function handleAttachmentGet(ctx: RouteCtx): Promise<Response> {
    const { path, api } = ctx;
    const id = path.split("/")[2];
    const headers = { "Cache-Control": "private, no-store" };
    const found = await api.getAttachment(id);
    if (!found) return errorResponse(ApiError.notFound("附件不存在"), { headers });
    // ⚠️ object_key 在 listAttachments 里是**故意剥掉**的（暴露它等于泄漏存储布局），
    // 但单条查询拿得到 —— 这里取不到就说明记录异常，直接判 404 而不是硬传 undefined。
    if (!found.object_key) {
        return errorResponse(new ApiError(500, API_ERROR_CODES.internal, "附件记录不完整"), { headers });
    }
    const bytes = await readAttachmentObject(ctx.env, found.storage, found.object_key);
    if (!bytes) return errorResponse(ApiError.gone("附件数据已丢失"), { headers });
    // ⚠️ Response 的 BodyInit 在 Worker 类型里不含 Uint8Array，
    // 用它的 .buffer（零拷贝，不多复制一份 25MB）。
    // 文本附件（txt/json）补 charset=utf-8：不补的话中文按浏览器默认编码
    // 猜，UTF-8 的文件会显示成乱码（2026-10-18 加纯文本附件时一并修）。
    const contentType = found.mime.startsWith("text/")
        ? `${found.mime}; charset=utf-8`
        : found.mime;
    return new Response(bytes.buffer as ArrayBuffer, {
        headers: {
            "Content-Type": contentType,
            "Content-Length": String(bytes.byteLength),
            // private, no-store：附件是登录后才可见的，走任何中间缓存都会
            // 把它发给别人。
            //
            // ⚠️ 2026-10-19 补上文件名（原来只有裸 `inline`）：用户点「另存为」
            // 拿到的是 uuid，重命名功能等于白做。RFC 6266 的标准写法是
            // `filename*=UTF-8''<百分号编码>`，再给一个纯 ASCII 兜底名
            // 给不认识 filename* 的老客户端。两者都只出现文件名，
            // 不含 object_key（存储布局照旧不外泄）。
            "Content-Disposition": contentDisposition(found.filename),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    });
}

/** `PATCH notes/attachments/{id}`：重命名 */
export async function handleAttachmentPatch(ctx: RouteCtx): Promise<Response> {
    const limited = await writeGate(ctx);
    if (limited) return limited;
    return await handleRenameAttachment(ctx, ctx.path.split("/")[2]);
}

/** `PUT notes/attachments/{id}/content`：原地改写文本附件 */
export async function handleAttachmentPutContent(ctx: RouteCtx): Promise<Response> {
    const limited = await writeGate(ctx);
    if (limited) return limited;
    return await handleUpdateAttachmentContent(ctx, ctx.path.split("/")[2]);
}

/** `DELETE notes/attachments/{id}`：删附件（先删 D1 记录再删对象） */
export async function handleAttachmentDelete(ctx: RouteCtx): Promise<Response> {
    const { path, api, env } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;
    const id = path.split("/")[2];
    const ok = await api.deleteAttachment(id);
    if (!ok.ok) throw ApiError.notFound(ok.error);
    // 先删 D1 记录再删对象：反过来会出现「记录还在、对象没了」，
    // 用户刷新后看到图裂了却删不掉。
    await finishAttachmentDeletion(env, id, ok.storage, ok.objectKey);
    return Response.json({ ok: true });
}

/**
 * `POST notes/attachments/prune`：清理未引用附件（2026-10-08，设置 → 数据 → 维护，照 inkstone）。
 * 先删 D1 记录再删对象，与单条 DELETE 同一约定（反了会泄漏或悬空）。
 */
export async function handleAttachmentPrune(ctx: RouteCtx): Promise<Response> {
    const { api, env } = ctx;
    const limited = await writeGate(ctx);
    if (limited) return limited;
    const { removed } = await api.pruneAttachments();
    for (const a of removed) {
        await finishAttachmentDeletion(env, a.id, a.storage, a.object_key);
    }
    return Response.json(
        { removed: removed.length, freedBytes: removed.reduce((s, a) => s + a.size, 0) }
    );
}
