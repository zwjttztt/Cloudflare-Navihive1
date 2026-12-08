// 进出 NavigationAPI 的数据形状，以及只跟这些形状打交道的纯函数。
//
// 从 http.ts 拆出来：这一整块是「数据长什么样」，跟数据库读写无关，
// 前端、Worker 路由、测试都要 import，不该被塞在一个四千行的类前面。

import type { BackupIntegrity } from "../utils/backupIntegrity";

// 数据类型定义
export interface Group {
    id?: number;
    name: string;
    order_num: number;
    created_at?: string;
    updated_at?: string;
}

export interface Site {
    id?: number;
    group_id: number;
    name: string;
    url: string;
    icon: string;
    description: string;
    notes: string;
    // 站点登录凭据（可选，保存在数据库中，备份时会一起导出）
    username?: string;
    /**
     * 站点密码。
     *
     * ⚠️ 首屏 / 站点列表返回的 `password` 恒为空串：只回 `hasPassword`，
     * 用户点「复制密码」或打开设置时才走 `getSiteSecret(id)` 按需取。
     * 这样 bootstrap 里不再带一批明文凭据（XSS / 会话失守时爆炸半径更小）。
     * 备份导出仍走服务端 queryExportBundle，不受这里影响。
     */
    password?: string;
    /** 只读：这条站点是否存了密码（首屏据此决定显不显示「复制密码」） */
    hasPassword?: boolean;
    order_num: number;
    created_at?: string;
    updated_at?: string;
    /**
     * **只读**：绑定到这张卡片的那篇笔记（#477，一个站点最多一篇）。
     *
     * 这个字段**不在 sites 表里**，是 querySites / querySite 用相关子查询从
     * `notes.site_id` 反查出来的（见 data.ts 的 SITE_SELECT_WITH_NOTE）。
     * 写入请走 `updateNote(noteId, { site_id })` —— 绑定关系只存在笔记那一侧，
     * 这样「卡片删了笔记还在」不需要级联，也不会出现两份真相。
     * 没绑定时是 null。
     */
    note_id?: number | null;
    /** **只读**：绑定笔记的标题（列表上直接显示，省一次往返）。没绑定时是 null */
    note_title?: string | null;
}

/**
 * 记事本里的一条笔记。
 *
 * 与 `Site.notes`（每个站点一条、跟着卡片生灭）是两回事，两者并存：
 * 站点备注记「这个站怎么登录」，记事本记「临时想法、待办、片段」。
 */
export interface Note {
    id?: number;
    /**
     * 跨设备 / 跨导入识别同一条笔记。**合并导入靠它去重** ——
     * 没有它就只能按「标题 + 内容」硬比，用户改过一次的笔记会被当成两条。
     * 服务端在 createNote 时生成。
     */
    uuid?: string;
    title: string;
    /** Markdown 源码，不是 HTML */
    content: string;
    /**
     * 这条的 **content 只是摘要**（列表用了 ?fields=list，正文被截短）。
     * 要用全文得再取一次 GET /api/notes/<id>。
     * 只有真被截短的才会带这个标记 —— 短笔记（不到 200 字）本来就是全文。
     */
    content_truncated?: boolean;
    /** 置顶排在最前（与「收藏」是两回事：置顶管排序，收藏管筛选） */
    pinned?: boolean;
    /**
     * 收藏（2026-10-09 与置顶分离）。
     *
     * 之前「收藏」视图判的是 `pinned` —— 于是「置顶」和「收藏」其实是同一个开关，
     * 用户想把一条临时置顶的笔记标记成常用，一点就把它的排序也改了。
     * inkstone 是两个独立字段：is_pinned 管排序、is_starred 管筛选。
     */
    starred?: boolean;
    /**
     * 乐观并发版本号（2026-10-09）。
     *
     * 每次成功写入 +1；客户端保存时带上「我改的是 rev=N 那版」，服务端发现
     * 已经是 N+1 就返回 409 + 当前内容 —— 多端同时打开同一条笔记时，
     * 后写的那个会看见「这条在别处改过」，而不是静默覆盖掉别人的改动。
     */
    rev?: number;
    order_num?: number;
    /**
     * 可选：这条笔记是关于哪个站点的。
     * **不建外键** —— 卡片删了，笔记要留下来；所以它只是一个可空引用。
     */
    site_id?: number | null;
    /** 阶段三：归档。归档后不在「全部」里列表，但还好好留着，可以随时取回 */
    archived?: boolean;
    /** 阶段三收尾：归入哪个文件夹。NULL = 未归类 */
    folder_id?: number | null;
    /**
     * 这一行正文里的 `[[双链]]` 条数（2026-10-24 起由写入侧算好落库，见 countWikiLinks）。
     * NULL = 老数据还没被迁移回填过 —— 调用方按「未知」处理，别当成 0。
     * PR1 只是为了「列表/详情不用为了这个数字再读一遍正文」而把它读出来。
     */
    link_count?: number | null;
    created_at?: string;
    updated_at?: string;
}

/** 分享令牌只在主人接口返回；公开接口仅返回正文白名单。时间单位为毫秒。 */
export interface NoteShare {
    token: string;
    expires_at: number | null;
    /** 所属笔记的创建时间（getNoteShare 顺带返回；公开页等其它链路可能没有） */
    created_at?: string;
    /** 累计浏览次数（每次公开页成功打开 +1；后端补全站计数） */
    views?: number;
    /** 是否设置了访问口令（true = 公开页需要输口令才能看；仅主人接口返回） */
    hasPassword?: boolean;
}

/**
 * 图片附件的存储通道（2026-07）。
 *
 * ⚠️ 这是**有主次**的，不是二选一（见 worker/attachments.ts 的 selectAttachmentStorage）：
 *   "r2" 优先（R2 更合适：读配额便宜、可设缓存头）；没有 R2 才退 "kv"。
 * 现在部署只配了 KV，所以实际都落在 "kv"；以后加一条 r2 绑定就自动切换，
 * **前端与 API 都不用改**。
 *
 * 之所以单独定义而不是引用 worker/attachments.ts 的类型：那份文件在 worker/
 * 目录里、依赖 Workers 运行时；前端 bundle 不能引它（会把 @cloudflare/workers-types
 * 拖进浏览器构建，与 DOM lib 打架 —— tsconfig.tests.json:10-12 记着这个坑）。
 */
export type AttachmentStorage = "r2" | "kv";

/**
 * 一张图片的**元数据**（2026-07）。二进制不在这里 —— 25MB 的图走 JSON 会撑爆响应体。
 * 取图走 `GET /api/notes/attachments/<id>`。
 */
export interface NoteAttachment {
    /** uuid 字符串（不是自增整数）：对象 key 里带它，见 worker/attachments.ts */
    id: string;
    note_id: number | null;
    filename: string;
    mime: string;
    size: number;
    width?: number | null;
    height?: number | null;
    storage: AttachmentStorage;
    /** 只在服务端用；列给前端时会被剥掉（暴露它等于泄漏存储布局） */
    object_key?: string;
    created_at: number;
    /**
     * 有多少条笔记的正文引用了这个附件（PR1 只读字段）。
     * 0 = 没有任何正文提到它（pruneAttachments 会按同一套判据清理）。
     */
    ref_count?: number | null;
}

/**
 * 上传一张图的返回结果。
 *
 * ⚠️ 单独起个名字而不是内联写 `Promise<{…}>` ——
 * mock.ts 那个内联写法让 TS 解析器在 `noteId?: number | null): Promise<{…}> {`
 * 这里卡住（TS1068 连报三行），排查绕了很久。具名类型没这个问题。
 */
export interface AttachmentUploadResult {
    id: string;
    /** 取图地址。⚠️ 走鉴权，`<img src>` 不能直接用（会 401），要 fetch 成 blob */
    url: string;
    filename: string;
    mime: string;
    size: number;
}
/** 分享列表的一行（设置页「分享列表」用；把笔记标题一起带出来，省一次请求） */
export interface NoteShareListItem {
    note_id: number;
    title: string;
    token: string;
    /** null = 永不过期 */
    expires_at: number | null;
    created_at?: string;
    updated_at?: string;
    /** 累计浏览次数（后端补全站计数） */
    views?: number;
}

/**
 * 数据页概览里「双链」「版本历史」两格需要的全站计数（inkstone 的 settings.stats）。
 * 这两项是后端现算的：版本历史 = note_revision 总行数；双链 = 全站正文里
 * `[[目标]]` 引用出现的总次数（不含 `![[...]]` 嵌入）。前端不持有全量正文，
 * 不能像「笔记/文件夹/标签/总字数」那样在本地现算，必须走这个端点。
 */
export interface NoteStats {
    /** 全部笔记的历史快照总数（note_revision 行数，按账号隔离） */
    versions: number;
    /** 全站 `[[双链]]` 引用出现次数（不含 `![[嵌入]]`） */
    links: number;
    /**
     * 全部笔记正文的**非空白字符数**（去掉空格 / 换行 / 制表符后求和）。
     * 由 SQL 一次算完，正文不进 Worker —— 老实现是前端把每条笔记读回来再数字数。
     */
    words: number;
}

/** 服务端全文检索命中的一条（2026-10-09，FTS5 + LIKE 回退） */
export interface NoteSearchHit {
    id: number;
    title: string;
    /** 命中位置附近的一段正文（用于列表里的摘要行） */
    snippet: string;
    /** 相关度：FTS 是 -bm25（越大越相关），LIKE 回退是「标题命中 + 命中次数」 */
    score: number;
    updated_at?: string;
}

export interface NoteSearchResult {
    /** 这条结果是怎么搜出来的：fts = 走了 FTS5，like = 索引不可用、退回全表扫 */
    mode: "fts" | "like";
    results: NoteSearchHit[];
}
export interface PublicNote {
    title: string;
    content: string;
    updated_at?: string;
    /** 累计浏览次数（随这次访问 +1 后的值） */
    views?: number;
}

/**
 * 公开取笔记的结果（getPublicNote 的返回）。
 * 用判别联合把「没找到 / 要口令 / 正文」三态分清楚，路由与公开页都按 status 分支，
 * 不用再靠「null 到底是没找到还是没权限」这种含糊语义猜。
 */
export type PublicNoteAccess =
    | { status: "ok"; note: PublicNote; views: number }
    | { status: "need-password" }
    | { status: "not-found" };

/** 笔记文件夹（row 形状和 note_folder 表一致，count 是查询时顺带算出来的） */
export interface NoteFolder {
    id?: number;
    user_id?: number | null;
    /** NULL = 根文件夹；父子关系只允许同账号且无环。 */
    parent_id?: number | null;
    name: string;
    order_num?: number;
    /**
     * 文件夹外观（inkstone 的「文件夹外观」）：图标名 + 颜色。
     * 存的是**约定枚举的字符串**（icon 名 / 十六进制色值），不是自由文本——
     * 渲染端只认自己调色板里的名字，脏数据直接按默认样式画。
     * 两个都可空：空 = 默认图标 + 默认颜色（老数据一行都不用回填）。
     */
    icon?: string | null;
    color?: string | null;
    /** UI 要显示「这个文件夹几条」，查询时算出来，不进表里 */
    count?: number;
    created_at?: string;
    updated_at?: string;
}

/** 笔记标签（row 形状和 note_tag 表一致） */
export interface NoteTag {
    id?: number;
    user_id?: number | null;
    name: string;
    color?: string | null;
    /** 同上：用到这条标签的笔记数 */
    count?: number;
    created_at?: string;
    updated_at?: string;
}

/**
 * 笔记的一个历史快照（note_revision 表）。
 *
 * `content` 在**列表接口里是空串**（为了不一次拉十几份正文全文），
 * 只有 getNoteRevision 才带真的 —— 所以判断「有没有正文」别拿它。
 */
export interface NoteRevision {
    id: number;
    note_id: number;
    title: string;
    content: string;
    /** 列表接口返回的正文摘要，给用户一眼认出是哪一版 */
    excerpt?: string;
    created_at?: string;
    /**
     * 这一版正文的**字符数**（SQL 里是 `length(content)`）。
     * ⚠️ 不是「字数差」：列表接口本来就没算差值，别照着旧注释当差值用。
     */
    size?: number;
}

/** 导入后笔记的处理统计（合并模式下用户要知道每种各几条） */
export interface NoteImportStats {
    /** 文件里有、本地没有 → 新增 */
    created: number;
    /** 同 uuid，取了文件里较新的一份 → 覆盖 */
    updated: number;
    /** 同 uuid 但本地较新，或内容一致 → 保留本地不动 */
    skipped: number;
    /**
     * 提交批分片后中途失败，或存在 CAS 冲突时的如实说明。
     * 失败时：已提交的批保留、其余未写入，并带 `partial: true`，前端提示「重导可续传」；
     * 冲突时：说明被保留、未被覆盖的笔记数。两者都没有时不存在。
     */
    warning?: string;
    /** 完全覆盖模式下被清掉的本地笔记数 */
    removed: number;
    /**
     * CAS 未命中的笔记数：导入计划做好后、提交前被其它设备改过（库里 rev 已变），
     * 本次**没有覆盖**那几条，保留了用户较新的编辑。仅 > 0 时出现（老调用方无需处理）。
     */
    conflicts?: number;
    /**
     * 有提交批失败：已提交的部分保留，失败批及其之后的笔记未计入上面四项统计。
     * 调用方据此如实提示「重新导入可续传」，而不是当成一次完整成功的导入。
     */
    partial?: boolean;
}

/**
 * 笔记导入（从文件 / 从网盘恢复）进行中的进度。
 * total 为 0 时表示「这一阶段没法估算比例」，UI 显示不确定进度条 + phase 文案即可。
 * ⚠️ 与站点导入用的 ImportProgress（{stage,done,total}）是两个不同的接口，别混用。
 */
export interface NoteImportProgress {
    /** 当前阶段的中文文案，如「下载备份」「解包备份」「上传附件」「写入笔记」 */
    phase: string;
    /** 当前阶段已完成步数（附件上传时为已上传个数） */
    current: number;
    /** 当前阶段总步数（附件上传时为附件总数）；为 0 表示未知 */
    total: number;
}

/**
 * 记事本导出文件的形状（NotesPage exportAllData 生成，notes/import 读回）。
 * 与全站备份（ExportData）**不是一个格式**：这里没有 groups/sites/configs，
 * 导入只动记事本，绝不碰导航站数据 —— 所以也不能复用 transfer.importData
 * （那条路径会先清空再重建分组/站点，空数组等于清光导航站）。
 */
export interface NotesImportPayload {
    /** "navihive-notes-export"（老导出文件没写也接受，按字段形状判）；备份文件写 "navihive-notes-backup" */
    kind?: string;
    /** 服务端导出时间（ISO）；importNotesData 只按笔记自身 updated_at 合并，这个字段仅供人看 */
    exportedAt?: string;
    notes?: Note[];
    /** 备份内引用的文件夹/标签 id，导入时按「父路径+名称」/「名称」去重重建 */
    folders?: NoteFolder[];
    tags?: NoteTag[];
    /** 导出方笔记 id -> 标签 id 列表（JSON 的键一定是字符串）；导入时翻译到新 id */
    noteTags?: Record<string, number[]>;
    /** 笔记绑定的站点指纹（只带被引用的站点）：site_id 跨库会重排，导入按「URL/名称」重连 */
    boundSites?: NoteBackupSiteRef[];
}

/** 笔记备份里的站点指纹：notes.site_id 只在导出方的库里有效，只有指纹能跨库对上 */
export interface NoteBackupSiteRef {
    /** 导出方的站点 id（对应 notes[].site_id） */
    id: number;
    name: string;
    url: string;
}

/**
 * 一次笔记备份的运行记录（inkstone 的 BackupRun，精简到单 WebDAV 目标的字段）。
 * 存在 configs 的 notesBackup.runs（JSON 数组，最多 12 条，新的在前）。
 */
export interface NotesBackupRun {
    id: string;
    /** 开始时间（ISO 字符串） */
    startedAt: string;
    trigger: "manual" | "auto";
    status: "success" | "failure";
    /** 成功时：上传的文件名 */
    filename?: string;
    /** 成功时：备份包含的笔记条数 */
    noteCount?: number;
    /**
     * 成功时：打包进备份的附件个数（2026-10-11 起 ZIP 备份含正文引用的附件）。
     * 旧版 gzip JSON 备份没有这个字段。
     */
    attachmentCount?: number;
    /** 成功时：因超出单次备份体积预算没能打包的附件个数（0/缺省 = 全部打进去了） */
    skippedAttachments?: number;
    /** ZIP 备份通过预上传自检（解包回读 + 条数核对），2026-10-11 起的新格式备份恒为 true */
    verified?: boolean;
    /** 成功时：实际上传字节数 */
    bytes?: number;
    durationMs?: number;
    /** 失败时：失败原因 */
    error?: string;
}

/**
 * 设置→备份页的渲染状态（NotesPage 从 configs 拼出来给弹窗画）。
 * webdavUrl / webdavUsername 是「自动带入」的导航页网盘配置（只读展示）；
 * 其余是 notesBackup.* 自己的差异项。
 */
export interface NotesBackupState {
    webdavUrl: string;
    webdavUsername: string;
    /** 备份目录（默认 navihive-notes-backup，与导航页的 navihive-backup 分开） */
    path: string;
    /** notesBackup.backupPassword；空串 = 沿用导航页的 webdav.backupPassword */
    backupPassword: string;
    /** 导航页是否设过 webdav.backupPassword（给「留空则沿用导航页口令」的占位提示用） */
    hasNavBackupPassword?: boolean;
    /** off / hourly / sixHourly / daily / weekly / monthly / yearly */
    schedule: string;
    /** 自动备份保留份数；0 = 全部保留 */
    retention: number;
    runs: NotesBackupRun[];
}

export interface NotesBackupSavePatch {
    path?: string;
    /** string = 重设；null/空串 = 清掉（回落导航页备份密码） */
    backupPassword?: string | null;
    schedule?: string;
    retention?: number;
    /** 全量写回「最近备份」记录（删除单条时用，2026-10-10） */
    runs?: NotesBackupRun[];
}

/**
 * 跨设备变更轮询的响应（2026-10-11，GET notes/changes）。
 * 只含轻量信号：变更计数 + 文件夹/标签全量快照（几十行的小表，客户端比对用），
 * 笔记正文不在其中 —— 客户端发现变更后走既有 reload() 整表重拉。
 */
/**
 * 分组分享的主人侧配置（group_share 行的脱敏视图，token 是 64 位 hex）。
 * hasPassword 用布尔而不是把哈希给出去。
 */
export interface GroupShareConfig {
    token: string;
    expires_at: number | null;
    views: number;
    hasPassword: boolean;
}

/**
 * 公开分组页的读取结果（GET /api/group-shares/<token>）。
 * ok 时 sites 只有 name/url/description/icon 四个脱敏字段——
 * 站点密码与用户名结构上就不在响应里，不是「前端不显示」。
 */
export type PublicGroupAccess =
    | {
          status: "ok";
          group: { name: string };
          sites: Array<{ name: string; url: string; description: string | null; icon: string | null }>;
          views: number;
      }
    | { status: "need-password" }
    | { status: "not-found" };

export interface NotesChangesResult {
    success: boolean;
    /** 本轮游标（SQLite CURRENT_TIMESTAMP 格式），下一轮作为 since 传回 */
    now: string;
    /** 自 since 以来更新/删除（含彻底删除）的笔记条数；首次轮询（无 since）恒 0 */
    notesChanged: number;
    /** 变更笔记的 id（最多 50 条，新的在前）；彻底删除的笔记不在其中（只有墓碑计数） */
    changedNoteIds: number[];
    folders: NoteFolder[];
    tags: NoteTag[];
    noteTags: Record<number, number[]>;
    /**
     * 本轮快照与调用方上一轮拿到的**完全相同**（2026-10-28）。
     *
     * 为 true 时 folders / tags / noteTags 一律是空数组/空对象 —— **不是**「真的空了」，
     * 而是「没变，沿用你手里那份」。客户端据此跳过形状比对与 reload。
     * 不传 fingerprint 调用时恒为 false（老客户端 / 首次轮询走全量）。
     */
    unchanged?: boolean;
    /**
     * 本轮快照的指纹。客户端下一轮把它原样带回来（`notesChanges(since, fingerprint)`），
     * 服务端就能判断「快照有没有变」。算法与「为什么不能用便宜的近似量」见
     * src/API/methods/notes/notesShared.ts 的 notesSnapshotFingerprint。
     */
    fingerprint?: string;
}

// WebDAV 备份配置
export interface WebDavConfig {
    url: string;
    username: string;
    password: string;
    path: string;
    /**
     * 备份文件的加密口令（可选，留空 = 不加密）。
     *
     * 刻意不用 AUTH_SECRET 当备份密钥：AUTH_SECRET 是 JWT 签名密钥，轮换它会让此前
     * 所有备份一起变成解不开的废文件；而备份一旦传到网盘，本来就不在服务端密钥的
     * 保护范围内。用用户自己的口令，换服务端密钥不影响历史备份。
     * 落库时和 webdav.password 一样加密（只是静态保护，密钥本身仍由用户掌握）。
     */
    backupPassword?: string;
    /**
     * 允许 WebDAV 服务器指向内网 / 本机地址（如家里 NAS 的 192.168.x.x、xxx.local）。
     * 默认关闭 —— Worker 代发请求前会挡掉内网地址，防止账号一旦被攻破就把 Basic 凭据
     * 打到内网服务上。只有确认 WebDAV 就在自己内网时才打开。
     */
    allowPrivateNetwork?: boolean;
}

// WebDAV 远端备份文件信息
export interface WebDavFile {
    name: string;
    size: number;
    lastModified: string;
}

/**
 * WebDAV 失败原因代码。
 * 「口令加密」「口令不对」都靠它区分：备份文件是别的账号传的、或本账号没存过备份口令时，
 * 前端要能弹出口令输入框，而不是笼统报一句「下载失败」让人不知道下一步该干嘛。
 */
export type WebDavErrorCode = "encrypted" | "badPassword";

// WebDAV 操作通用返回
export interface WebDavResult<T = unknown> {
    success: boolean;
    message?: string;
    data?: T;
    code?: WebDavErrorCode;
}

// 新增配置接口
export interface Config {
    key: string;
    value: string;
    created_at?: string;
    updated_at?: string;
}

// 只存在浏览器本机、但跟着备份文件一起走的偏好（星标站点 + 站点标签）。
// 它们没有对应的数据库字段，导出/恢复都由前端负责写入 localStorage。
export interface LocalPrefsBackup {
    /** 加了星标的站点 id */
    starred?: number[];
    /** 站点 id -> 标签名数组（JSON 的键一定是字符串） */
    tags?: Record<string, string[]>;
}

// 导出数据接口
export interface ExportData {
    groups: Group[];
    sites: Site[];
    /**
     * 记事本。老备份文件里没有这个字段 —— 那时还没有记事本。
     *
     * 可选还有一个原因：`normalizeImportData` 为「老文件没有新字段」做了兼容，
     * 导入时 `notes` 为 undefined 就**保持本地笔记原样不动**（清空会毁掉用户现有的笔记）。
     */
    notes?: Note[];
    /** 文件夹和标签的 id 仅作为备份内引用，恢复时重新映射。缺失表示老备份。 */
    noteFolders?: NoteFolder[];
    noteTags?: NoteTag[];
    /** 用笔记 uuid 关联标签，绝不依赖源库笔记 id。 */
    noteTagLinks?: { note_uuid: string; tag_id: number }[];
    /**
     * 跟着「账号」走的配置（目前没有非敏感的按账号配置，所以这里是空的；
     * webdav.* 属敏感配置，与 auth.* 一样不进备份）。
     */
    configs: Record<string, string>;
    /**
     * 全站共享的配置（标题 / 主题 / 背景…）。
     * 只有「这份备份有权改全站」时才会写进文件（站点所有者，或未启用登录的单账号部署）。
     * 老备份没有这个字段 —— 那时候全站设置混在 configs 里，导入时按同一套归属规则判断。
     */
    sharedConfigs?: Record<string, string>;
    version: string;
    /**
     * 导入时由 `normalizeImportData` 的版本闸门写入的一句话提示
     * （「这份备份来自较旧的版本」「没有版本号，按兼容模式导入」）。
     * 只在本机显示用：导出时不写、也不进请求体。
     */
    versionNotice?: string;
    exportDate: string;
    /** 本机偏好（星标 / 标签），老备份文件里没有这个字段 */
    localPrefs?: LocalPrefsBackup;
    /**
     * 内容摘要，导入前用来判断文件有没有损坏（见 utils/backupIntegrity）。
     * 老备份没有这个字段 —— 导入时一律放行，不会因为少了它就恢复不了。
     */
    integrity?: BackupIntegrity;
    /**
     * 密码保险库备份（端到端加密，只搬密文）。
     * 没有建保险库 / 老备份没有这个字段 → undefined，导入时本地保险库保持不动。
     */
    vault?: VaultBackup;
}

/**
 * 分组 / 站点的增量统计。
 *
 * 重复导入同一份备份时，`groupsCreated` / `sitesCreated` / `sitesUpdated` 必须是 0 ——
 * 这是导入幂等性唯一能被肉眼（和被测试）验证的地方。
 */
export interface ImportStats {
    /** 新建的分组数 */
    groupsCreated: number;
    /** 认出已存在、直接复用（不改名不改排序）的分组数 */
    groupsMatched: number;
    /** 新建的卡片数 */
    sitesCreated: number;
    /** 已存在且备份里那条更新的卡片数（就地 UPDATE，不换 id） */
    sitesUpdated: number;
    /** 已存在且本地更新/无法比新的卡片数（原样保留） */
    sitesSkipped: number;
    /**
     * 覆盖导入删掉的分组数。**只有覆盖模式才有值**（增量合并恒为 0）。
     *
     * 选成可选字段而不是必填：老前端构造的这个对象里没有这两项，
     * 「没有这两项」就等于「没有删除这一说」，读到的地方按 0 处理即可。
     */
    groupsRemoved?: number;
    /** 覆盖导入删掉的卡片数（同上，只有覆盖模式才有值） */
    sitesRemoved?: number;
}

/** 导入结果：成功与否 + 新旧 id 映射（前端的星标 / 标签记的是旧 id，要翻译一遍） */
export interface ImportResult {
    success: boolean;
    message?: string;
    /** 备份里的分组 id -> 库里新分到的 id（JSON 的键一定是字符串） */
    groupIdMap: Record<string, number>;
    /** 备份里的站点 id -> 库里新分到的 id */
    siteIdMap: Record<string, number>;
    /**
     * 笔记三态统计。
     *
     * 为什么必须有：合并模式下「本地较新就不动」是**正确行为**，但不给用户一个数字，
     * 他会以为导入没生效。老备份没有笔记时全为 0。
     *
     * `removed` 在增量合并下恒为 0、覆盖导入下是「本地有而备份里没有」的笔记数
     * （备份里没有 notes 字段时一律不删 —— 那时候无从判断「备份里没有」是什么意思）。
     */
    noteStats?: NoteImportStats;
    /** 分组 / 站点的增量统计（新增多少、复用多少、跳过多少） */
    stats?: ImportStats;
    /** 保险库导入结果（采纳 / 替换 / 跳过 / 无） */
    vault?: VaultImportResult;
}

/** 导入的阶段，顺序与服务端真实推进的顺序一致 */
export type ImportStage = "verify" | "encrypt" | "write" | "done";

/** 一次导入的阶段进度。done/total 是服务端数出来的真实条数，不是估算。 */
export interface ImportProgress {
    stage: ImportStage;
    done: number;
    total: number;
}

/**
 * 导入模式。
 *
 * - `merge`（默认，增量合并）：只做加法和就地更新，**不删任何一行**。
 * - `overwrite`（覆盖导入）：在合并的基础上，额外删掉「本地有、而这份备份里没有」的
 *   分组 / 卡片 / 笔记 —— 用于「把整站还原成备份那一刻的样子」。
 *
 * ⚠️ 覆盖模式的删除与写入在**同一个事务**里（见 transfer.importData），
 * 而且必须先由用户在预览里显式确认（界面上默认是 merge）。
 */
export type ImportMode = "merge" | "overwrite";

export interface ImportOptions {
    /**
     * 阶段进度回调。只在前端确实要显示进度时才传 —— 传了会走流式响应，
     * 服务端边跑边推真实进度；不传就是普通的一问一答。
     */
    onProgress?: (progress: ImportProgress) => void;
    /**
     * 导入模式，默认 `merge`（增量合并，不删任何东西）。
     * `overwrite` 会额外删掉备份里没有的条目 —— 只有用户显式勾选时才该传。
     */
    mode?: ImportMode;
}

/**
 * 导入进度的流式响应媒体类型。
 *
 * 前端用它当 Accept 头要进度，服务端用它当 Content-Type 回 NDJSON
 * （每行一个 {type:"progress"|"result"|"error"}），两边共用同一个常量，免得写歪。
 * 老部署不认这个 Accept，回的还是普通 JSON —— 前端按 Content-Type 自动兜住。
 */
export const IMPORT_PROGRESS_MEDIA = "application/x-ndjson";

/**
 * 批量改排序 / 移动卡片的结果。
 *
 * 以前只回一个 boolean：D1 没有跨语句事务，一批里第 50 条挂了，前 49 条照样写进去了，
 * 返回 false 之后前端整体不更新 —— 库里搬走一半、界面还停在原样，得手动刷新才看得到。
 * 现在把「成了哪几个、没成哪几个」如实回传，前端按实际结果更新并说明。
 */
export interface SiteOrderUpdateResult {
    /** 全部成功 */
    success: boolean;
    /** 真正写进去的卡片 id */
    updated: number[];
    /** 没写进去的卡片 id（卡片不存在、不是自己的，或目标分组不是自己的） */
    failed: number[];
}

/** 批量删除的结果：items 里有 recycleId 的才算真删掉了 */
export interface SiteBatchDeleteResult {
    items: Array<{ id: number; recycleId?: number }>;
    /** 一个都没动过的 id（卡片不存在 / 不是自己的 / 回收站没写进去） */
    failed: number[];
    /**
     * 跨多批删除时部分批次失败：已提交批次的删除保留在 `items`，
     * 本批及之后未提交的 id 并入 `failed`。语义对齐 `NoteImportStats.partial` ——
     * 调用方据此如实提示「重新删除可续传」，而不是当成一次完整成功的删除。
     * 单批场景保持「全或无」，失败不出现此字段（走 500 上抛）。
     */
    partial?: boolean;
}

/**
 * 笔记批量删除的结果，形状与 SiteBatchDeleteResult 一致（切批 / partial 口径照它）。
 * items 里有 recycleId 的才算真删掉了；failed 是没动过的 id —— 客户端要按它保留
 * 未删项、别一次清空勾选（useBulkActions.ts:136-141 的教训）。
 */
export interface NoteBatchDeleteResult {
    items: Array<{ id: number; recycleId?: number }>;
    failed: number[];
    partial?: boolean;
}

/** 批量从回收站还原的结果：restored 直接给前端插回界面，省掉一次全量重拉 */
export interface RecycleBatchRestoreResult {
    /** 还原出来的站点（按原始 id 插回，密码已解密） */
    restored: Site[];
    failed: number[];
}

// 首屏/刷新一次性返回的数据（分组 + 平铺的站点 + 配置）
//
// me / recovery 是 ?full=1 时才带的（见 worker/routes/data.ts）：把「我是谁」和
// 「恢复密钥配没配」并进首屏这一次请求，省掉启动那两个并发请求。
// **都是可选的** —— 老服务端不认 full 参数，返回的还是上面三个字段，
// 前端看到没有就得自己再去问一次（所以这两条永远不能当成「一定有」来用）。
export interface BootstrapData {
    groups: Group[];
    sites: Site[];
    configs: Record<string, string>;
    /** 当前登录身份（与 auth/me 同形状）；老服务端没有这个字段 */
    me?: { id: number; username: string; role: "owner" | "user" } | null;
    /** 恢复密钥是否已配置（与 auth/recovery-status 同形状） */
    recovery?: { configured: boolean } | null;
}

// 新增用户登录接口
export interface LoginRequest {
    username: string;
    password: string;
    /** 勾选「记住我」时签发更长期限的令牌（1 个月），实现免登录 */
    remember?: boolean;
}

export interface LoginResponse {
    success: boolean;
    token?: string;
    message?: string;
    /** 首次部署的种子凭据还没换过：服务端会拦住其它写操作，直到改一次密码 */
    mustChangePassword?: boolean;
    // 多账号后登录响应带上账号身份，前端不必再发一次请求问「我是谁」
    username?: string;
    role?: "owner" | "user";
}

/** 注册结果：成功时顺带把账号信息回给前端，省掉一次 /auth/me */
export interface RegisterResult {
    success: boolean;
    message: string;
    user?: UserRecord;
}

/**
 * 会话存活状态：令牌验签通过之后，还要确认账号本身还在不在。
 * missing = 账号已被清除（沉睡治理 / 注销），但手上这张 30 天令牌还没过期。
 *
 * unavailable = **未知态**（2026-11-04，审查报告 R07 新增）：库读不出来，
 * 所以「在 / 不在 / 停用」一个都答不上来。它不是一种账号状态，而是「这次没结论」——
 * 调用方必须按 fail-closed 处理（鉴权中间件回 503 + Retry-After，而不是 401：
 * DB 抖动不该把用户的令牌判死，401 会让客户端清 token，抖动恢复后还得重新登录）。
 * 之所以要专门一个值而不是拿 missing 顶替：missing 是**确定结论**，会 401 并让人重登，
 * 而且在语义上等于「账号被删了」—— 运维排查时两条路径必须能分开。
 */
export type AccountSessionState = "active" | "disabled" | "missing" | "unavailable";

/** 账号记录（不含哈希，只给能下发的字段用） */
export interface UserRecord {
    id: number;
    username: string;
    /** owner = 站点所有者（首个账号），user = 被邀请进来的普通账号 */
    role: "owner" | "user";
    created_at?: string;
}

/** 账号列表项（owner 在「账号管理」里看到的那一列，含沉睡治理状态） */
export interface AccountInfo {
    id: number;
    username: string;
    role: "owner" | "user";
    /** active = 正常；disabled = 已因长期未登录被停用（数据仍在，登录会被拒） */
    status: "active" | "disabled";
    /** 最后活跃时间（秒级时间戳；null = 从未登录过，用创建时间当锚点） */
    lastActiveAt: number | null;
    /** 被停用的时间（秒级时间戳） */
    disabledAt: number | null;
    createdAt: number | null;
    /** 按当前阈值推算：active -> 预计被停用的时间；disabled -> 预计被清除的时间 */
    willDisableAt: number | null;
    willDeleteAt: number | null;
}

/**
 * 登录会话：一台设备一张（jti 就是那张令牌的编号）。
 * 「退出登录 / 踢掉某台设备」靠它才能精确到单台 —— 否则只能改密把全部设备一起踢掉。
 */
export interface SessionInfo {
    jti: string;
    /** 浏览器 UA（入库时已截断，避免超长 UA 把行撑爆） */
    userAgent: string;
    ip: string;
    /** 签发时间（秒） */
    createdAt: number;
    /** 最后活跃（秒）；限频刷新，不代表「刚刚」 */
    lastSeenAt: number;
    /** 这张令牌的过期时间（秒） */
    expiresAt: number;
    /** 是否为发起本次请求的这一台（列表里标「当前设备」并禁用它的吊销按钮） */
    current: boolean;
}

/**
 * 沉睡治理的时间轴推算（纯函数，便于单测，不碰数据库）。
 * 判定口径：
 *   - active：以「最后活跃时间」为锚点（从没活跃过就退回创建时间），锚点 + 停用阈值；
 *   - disabled：以「被停用时间」为锚点，锚点 + 清除宽限期 -> 预计被清除。
 * 「记住我」静默恢复也会刷新最后活跃时间，所以每天来的人不会被误判沉睡。
 */
export function computeInactiveTimeline(
    base: {
        status: string;
        lastActiveAt: number | null;
        disabledAt: number | null;
        createdAt: number | null;
    },
    disableDays: number,
    graceDays: number
): { willDisableAt: number | null; willDeleteAt: number | null } {
    const day = 24 * 60 * 60;
    if (base.status === "disabled") {
        // 已停用：只关心「什么时候会被清除」
        if (base.disabledAt === null) return { willDisableAt: null, willDeleteAt: null };
        return { willDisableAt: null, willDeleteAt: base.disabledAt + graceDays * day };
    }
    // active：算「什么时候会被停用」
    const anchor = base.lastActiveAt ?? base.createdAt;
    if (anchor === null) return { willDisableAt: null, willDeleteAt: null };
    return { willDisableAt: anchor + disableDays * day, willDeleteAt: null };
}

/** 邀请码信息（生成后返回给前端展示） */
export interface InviteInfo {
    code: string;
    /** 过期时间（秒级时间戳） */
    expiresAt: number;
    /** 有效期秒数，前端用来显示「30 分钟内有效」 */
    ttlSeconds: number;
}

/** AI 助手的可用性（/api/ai/status 的返回）：前端拿它决定按钮置不置灰 */
export interface AiStatus {
    enabled: boolean;
    provider: string;
    textModel: string;
    embedModel: string;
    /** 已经算好向量的站点数量 */
    embedded: number;
    /** 还缺什么；null 表示可以正常调用 */
    problem: string | null;
}

/**
 * AI 建议类接口的返回。
 * 成功时带着建议内容，失败时只有一句话的原因 —— 前端一律把 message 摆在按钮旁边，
 * 不做弹窗、不阻断用户正在做的事（AI 帮不上忙不等于操作失败）。
 */
export type AiSuggestResponse<T> =
    | ({ success: true } & T)
    | { success: false; message: string };

/** 测试连接时某一项的探测结果（文本模型 / 嵌入模型各一项） */
export interface AiProbeResult {
    ok: boolean;
    /** 没通的原因，直接来自模型服务那边的原话 */
    message?: string;
    /** 嵌入向量的维度（仅嵌入项有） */
    dim?: number;
}

/** POST ai/test 的返回：success 表示文本与嵌入两项都通 */
export type AiTestResponse =
    | {
          success: true;
          text: AiProbeResult;
          embed: AiProbeResult;
      }
    | {
          success: false;
          message: string;
          text?: AiProbeResult;
          embed?: AiProbeResult;
      };

// ---- 保险库（方案 B，端到端加密，schema 26）----
// ⚠️ 这些形状**只有密文字段**：服务端存/搬的都是 base64 密文，永远解不出明文。
// 明文的加解密全在客户端 utils/vaultCrypto.ts 做，服务端连「条目叫什么」都不知道。

/** vault_keys 一行（每用户一条）：KDF 参数 + 两份包好的 DEK。全密文/公开参数，无敏感明文。 */
export interface VaultKeysRecord {
    /** PBKDF2 盐（base64，可公开） */
    kdf_salt: string;
    kdf_iterations: number;
    /** 用主密码包的 DEK：IV（base64）+ 密文（base64） */
    wrapped_dek_iv: string;
    wrapped_dek: string;
    /** 用恢复码包的同一份 DEK */
    wrapped_dek_recovery_iv: string;
    wrapped_dek_recovery: string;
    updated_at?: string;
}

/** 保存/更新 vault_keys 的入参（客户端生成 DEK 并两份包好后上传） */
export type VaultKeysInput = Omit<VaultKeysRecord, "updated_at">;

/** vault_entries 一行：整条的密文信封（标题/URL/用户名/密码/备注全在 ciphertext 里） */
export interface VaultEntryRecord {
    id: number;
    ciphertext: string;
    iv: string;
    /** 可选关联到某张导航卡片（不参与加密，服务端可见的明文仅此一个） */
    site_id: number | null;
    created_at?: string;
    updated_at?: string;
}

/** 保存/更新一条的入参；带 id = 更新，不带 = 新建 */
export interface VaultEntryInput {
    id?: number;
    ciphertext: string;
    iv: string;
    site_id?: number | null;
}

/**
 * 保险库备份单元（端到端加密，只搬密文）。
 *
 * 整份是「同一把 DEK 下的密文」：keys 里是 KDF 参数 + 两份包好的 DEK，
 * entries 里是全部条目密文信封。服务端永远解不开，导入时不与本地现有保险库做密文级合并
 *（不同 DEK 的密文无法拼到一起，强行混只会让一部分条目永久解不开）。
 */
export interface VaultBackup {
    /** KDF 参数 + 两份包好的 DEK（主密码包 / 恢复码包） */
    keys: VaultKeysRecord;
    /** 全部条目密文信封（标题/URL/用户名/密码/备注全在 ciphertext 里） */
    entries: VaultEntryRecord[];
}

/** 保险库导入结果（仅用于回报 UI，不影响数据） */
export interface VaultImportResult {
    /**
     * - `adopted`：合并模式且本地没有保险库，整包接纳了备份的保险库
     * - `replaced`：覆盖模式，整包替换了本地保险库
     * - `skipped`：合并模式且本地已有保险库，整体跳过（保留本地，不动那把钥匙）
     * - `none`：备份不含保险库字段（老备份 / 没建），本地原样不动
     */
    action: "adopted" | "replaced" | "skipped" | "none";
    /** 最终落库的条目数（skipped/none 时为 0） */
    entries: number;
}
