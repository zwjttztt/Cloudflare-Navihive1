import {
    Group,
    Site,
    Note,
    AttachmentUploadResult,
    NoteAttachment,
    NoteFolder,
    NoteRevision,
    NoteTag,
    LoginResponse,
    ExportData,
    ImportResult,
    BootstrapData,
    WebDavConfig,
    WebDavFile,
    WebDavResult,
    WebDavErrorCode,
    SiteOrderUpdateResult,
    SiteBatchDeleteResult,
    NoteBatchDeleteResult,
    RecycleBatchRestoreResult,
    SessionInfo,
    ImportOptions,
    ImportStage,
    AiStatus,
    AiSuggestResponse,
    AiTestResponse,
    DEFAULT_TOKEN_TTL,
} from "./http";
import { verifyBackupIntegrity, withBackupIntegrity } from "../utils/backupIntegrity";
import { isEncryptedConfigKey } from "./configGuards";
import { pickExportConfigs, pickImportConfigEntries } from "../utils/backupScope";
import type { SiteMetaSuggestion, TagSuggestion } from "../utils/aiMeta";
import {
    IDEMPOTENCY_MAX_BODY,
    IDEMPOTENCY_TTL_MS,
    type IdempotencyRecord,
} from "./methods/idempotency";
import type { OpsStats } from "./methods/audit";
import { validateFolderMove } from "../utils/folderTree";
// 轮询快照指纹与真机共用同一份实现（真机在 methods/notes/notesBackup.ts 用它）
import { notesSnapshotFingerprint } from "./methods/notes/notesShared";
import { groupClientErrors } from "../utils/clientErrorGroups";
import { NOTE_LIST_MAX_LIMIT, REVISION_KEEP_PER_NOTE, needsSummary, summarizeContent } from "../utils/noteLimits";
// 双链计数与真机共用同一份实现（真机在 notesNote.ts 的写路径里用它算 link_count）
import { countWikiLinks } from "../utils/noteWikiLinkCount";
import { sqlNow } from "../utils/sqlTime";
import type { VaultEntryInput, VaultEntryRecord, VaultKeysInput, VaultKeysRecord } from "./types";
// 会话标记 cookie 的读写与真客户端共用同一份实现（见 transport.ts 的说明）：
// 演示模式以前自己拼字符串、还漏了 Max-Age，和真机行为分叉且不会报错。
import { clearSessionCookie, hasSessionCookie, setSessionCookie } from "./transport";

/** 演示模式的幂等记录：scope|opId -> 记录 */
const mockIdempotency = new Map<
    string,
    {
        state: "pending" | "done";
        status: number | null;
        body: string | null;
        created_at: number;
        expires_at: number;
    }
>();


// 模拟数据
const mockGroups: Group[] = [
    {
        id: 1,
        name: "常用工具",
        order_num: 1,
        created_at: "2024-01-01T00:00:00Z",
        updated_at: "2024-01-01T00:00:00Z",
    },
    {
        id: 2,
        name: "开发资源",
        order_num: 2,
        created_at: "2024-01-01T20:00:00Z",
        updated_at: "2024-01-01T30:00:00Z",
    },
    {
        id: 3,
        name: "开发资源3",
        order_num: 3,
        created_at: "2024-01-01T40:00:00Z",
        updated_at: "2024-01-01T50:00:00Z",
    },
];

const mockSites: Site[] = [
    {
        id: 1,
        group_id: 1,
        name: "Google",
        url: "https://www.google.com",
        icon: "https://img.zhengmi.org/file/1742480539412_微信图片_20240707011628.jpg",
        description: "搜索引擎",
        notes: "",
        order_num: 1,
        created_at: "2024-01-01T00:00:00Z",
        updated_at: "2024-01-01T00:00:00Z",
    },
    {
        id: 2,
        group_id: 1,
        name: "GitHub",
        url: "https://github.com",
        icon: "https://img.zhengmi.org/file/1742480539412_微信图片_20240707011628.jpg",
        description: "代码托管平台",
        notes: "",
        order_num: 2,
        created_at: "2024-01-01T00:00:00Z",
        updated_at: "2024-01-01T00:00:00Z",
    },
    {
        id: 3,
        group_id: 1,
        name: "Google",
        url: "https://www.google.com",
        icon: "https://img.zhengmi.org/file/1742480539412_微信图片_20240707011628.jpg",
        description: "搜索引擎",
        notes: "",
        order_num: 1,
        created_at: "2024-01-01T00:00:00Z",
        updated_at: "2024-01-01T00:00:00Z",
    },
    {
        id: 4,
        group_id: 1,
        name: "GitHub",
        url: "https://github.com",
        icon: "github.png",
        description: "代码托管平台",
        notes: "",
        order_num: 2,
        created_at: "2024-01-01T00:00:00Z",
        updated_at: "2024-01-01T00:00:00Z",
    },
    {
        id: 5,
        group_id: 1,
        name: "GitHub",
        url: "https://github.com",
        icon: "github.png",
        description: "代码托管平台",
        notes: "",
        order_num: 2,
        created_at: "2024-01-01T00:00:00Z",
        updated_at: "2024-01-01T00:00:00Z",
    },
    {
        id: 6,
        group_id: 1,
        name: "GitHub",
        url: "https://github.com",
        icon: "github.png",
        description: "代码托管平台6",
        notes: "",
        order_num: 2,
        created_at: "2024-01-01T00:00:00Z",
        updated_at: "2024-01-01T00:00:00Z",
    },
];

// 添加模拟配置数据
const mockConfigs: Record<string, string> = {
    "site.title": "我的导航站",
    "site.name": "个人导航",
    "site.customCss": ""
};

// 回收站：本地 mock 也是真的软删除 —— 删掉的分组/站点先搬到这儿，还原时按原数据塞回去。
interface MockRecycleItem {
    id: number;
    kind: "site" | "group" | "note";
    name: string;
    deletedAt: number;
    group?: Group;
    sites?: Site[];
    site?: Site;
}
const mockRecycleBin: MockRecycleItem[] = [];
let mockRecycleSeq = 1;

/**
 * 图片附件的内存副本（2026-07）。
 *
 * ⚠️ 演示模式**不存字节** —— 只留元数据、url 指向一个占位图。
 * 目的是让「插入图片」的交互链路在演示模式下能跑通（弹窗 / 插入 / 删除），
 * 而不是让人以为上传坏了。真实字节要靠后端的 R2/KV。
 */
const mockAttachments: NoteAttachment[] = [];

/** 演示模式的占位图：1×1 透明 PNG。抽成常量是因为 uploadAttachment 里要用两次。 */
const PLACEHOLDER_PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

// 记事本：给两条示例，其中一条用 Markdown 演示渲染层要处理的语法
const mockNotes: Note[] = [
    {
        id: 1,
        uuid: "m1-note-a",
        title: "常用入口",
        content: "# 常用入口\n\n- [x] 部署文档\n- [ ] 监控面板\n\n> 记得改完先跑一遍冒烟",
        pinned: true,
        order_num: 0,
        site_id: null,
        // 示例正文里没有 [[双链]]，与真机写入时算出来的值一致（见 countWikiLinks）
        link_count: 0,
        // 演示数据刻意留一条**在文件夹里**的笔记（2026-10-07）：
        // 否则「选中文件夹 → 笔记内联在左栏 → 内联笔记右键」这条路径在演示模式
        // 里根本走不到，文件夹树看起来永远是空的。
        folder_id: 1,
    },
    {
        id: 2,
        uuid: "m1-note-b",
        title: "待办",
        content: "## 待办\n\n1. 备份加密\n2. 整理标签",
        pinned: false,
        order_num: 1,
        site_id: null,
        link_count: 0,
        folder_id: null,
    },
];

// 阶段三收尾：演示模式下的文件夹 / 标签内存状态。
// 与 mockNotes 一样是模块级可变数组 —— 演示模式没有服务端，刷新即重置。
const mockFolders: NoteFolder[] = [{ id: 1, name: "收集箱", order_num: 0 }];
const mockTags: NoteTag[] = [{ id: 1, name: "待办", color: "#f59e0b" }];
/** 笔记 ↔ 标签关联。故意不挂 id：关联表本身就是「两列 + 主键」的形状 */
const mockNoteTagLinks: { note_id: number; tag_id: number }[] = [{ note_id: 2, tag_id: 1 }];
let mockFolderSeq = mockFolders.length;
let mockTagSeq = mockTags.length;
/** 版本历史快照（演示模式）。只保留最近若干条，与后端同一套裁剪语义。 */
const mockRevisions: NoteRevision[] = [];
let mockRevisionSeq = 0;

/**
 * 站点侧带出「绑定的那篇笔记」（#477）—— 与真机 SITE_SELECT_WITH_NOTE 对齐。
 *
 * 真机是 SQL 相关子查询，这里就是在内存里查一遍；规则必须一致：
 * 同一个站点有多条时取「最近更新的那条」（真机 ORDER BY updated_at DESC, id DESC）。
 * 演示模式如果偷懒直接 find() 第一个，就会出现「演示里显示 A、真机上显示 B」。
 */
function withBoundNote(site: Site): Site {
    const bound = mockNotes
        .filter(n => typeof n.site_id === "number" && n.site_id === site.id)
        .sort(
            (a, b) =>
                String(b.updated_at || "").localeCompare(String(a.updated_at || "")) ||
                (b.id || 0) - (a.id || 0)
        )[0];
    return { ...site, note_id: bound?.id ?? null, note_title: bound?.title ?? null };
}

/** 一站一笔记：把同一个站点上除 keepNoteId 之外的笔记全部解绑（keepNoteId=null 表示全解） */
function releaseMockSiteBinding(siteId: number, keepNoteId: number | null): void {
    for (const n of mockNotes) {
        if (n.site_id === siteId && n.id !== keepNoteId) n.site_id = null;
    }
}

// 本地没有服务端审计流水，这里保持空列表（接口形状与真实实现一致）
type MockAuditEntry = {
    id: number;
    action: string;
    actor: string;
    ip: string;
    detail: string;
    created_at: string;
};
const mockAuditLog: MockAuditEntry[] = [];

// 模拟API实现
// 3.3 同源化（2026-10-22）：这条规则原先在这里有一份自己的实现，与
// src/API/methods/notes.ts 那份**文案都不一样**（这里把「ID 无效」并进循环里抛，
// 那边是单独一条）。现在两侧都调 utils/folderTree 的同一份 ——
// 规则只有一条，改的时候不会只改一半。
async function validateMockParent(parent: number | null, moving?: number): Promise<void> {
    await validateFolderMove({
        parent,
        moving,
        lookup: id => {
            const folder = mockFolders.find(f => f.id === id);
            // ⚠️ 不能写 `folder?.parent_id ?? undefined` —— 那会把「存在但它是根」
            //    （parent_id 是 null）也变成 undefined，于是把根下的文件夹判成不存在。
            return folder ? (folder.parent_id ?? null) : undefined;
        },
        // mock 没有账号概念，父级不存在的说法不带「不属于当前账号」
        notFoundMessage: "目标文件夹不存在",
    });
}

async function syncMockInlineTags(note: Note): Promise<void> {
    if (note.id === undefined || !note.content.includes("#")) return;
    const { extractNoteTags } = await import("../utils/markdownNoteTags");
    for (const name of extractNoteTags(note.content)) {
        let tag = mockTags.find(t => t.name === name);
        if (!tag) {
            tag = { id: Math.max(0, ...mockTags.map(t => t.id ?? 0)) + 1, name, color: null };
            mockTags.push(tag);
            mockTagSeq = Math.max(mockTagSeq, tag.id! + 1);
        }
        if (!mockNoteTagLinks.some(l => l.note_id === note.id && l.tag_id === tag.id))
            mockNoteTagLinks.push({ note_id: note.id, tag_id: tag.id! });
    }
}

export class MockNavigationClient {
    /**
     * 传输层成员的**同形实现**：只为与 NavigationClient 保持同一个对外形状。
     *
     * App / useAccountSession / useBackupController 里两个客户端是联合类型
     * `NavigationClient | MockNavigationClient`，而域方法体在 clientMethods/*.ts 里
     * 声明了 `this: NavigationClient` —— Mock 少任何一个成员，TS 就不让在联合类型上
     * 调方法（TS2684）。演示模式不发 HTTP，所以 request 直接抛：真被调用到说明
     * 有个域方法忘了在 Mock 里实现，早报错比静默走空好。
     */
    baseUrl = "/api";
    idempotencyKey: string | null = null;

    setIdempotencyKey(key: string | null): void {
        this.idempotencyKey = key;
    }

    async request<T = unknown>(_endpoint?: string, _options?: unknown): Promise<T> {
        throw new Error("演示模式不发 HTTP 请求（这个域方法应该在 MockNavigationClient 里实现）");
    }

    setSessionCookie(ttlSeconds: number): void {
        setSessionCookie(ttlSeconds);
    }

    // 与真实 client 保持一致：登录态看可读的 session cookie，令牌本身不落 JS
    constructor() {
        if (typeof localStorage !== 'undefined') {
            localStorage.removeItem('auth_token');
        }
    }

    // 检查是否已登录
    //
    // ⚠️ 读写**不再自己拼 cookie 字符串**：以前这里漏了 Max-Age（落成会话 cookie），
    // 真客户端那条是带 Max-Age 的持久 cookie —— 同一个「记住我」在演示模式和真机上
    // 表现不同，而这种差异没有任何东西会报错。现在两侧都调 transport.ts 的同一份实现。
    isLoggedIn(): boolean {
        return hasSessionCookie();
    }

    // 设置认证令牌（Secure 属性同 NavigationClient：与服务端那条令牌 cookie 保持一致）
    setToken(_token: string): void {
        setSessionCookie(DEFAULT_TOKEN_TTL);
    }

    // 清除认证令牌
    clearToken(): void {
        clearSessionCookie();
    }

    // ---- vault（方案 B 保险库，演示模式：无后端，回空态，仅为与真客户端同形）----
    // 演示模式没有已建的保险库；真客户端的加解密在 VaultDialog 里做，这里只对齐方法名（apiMockParity 盯）。
    async getVaultKeys(): Promise<VaultKeysRecord | null> {
        return null;
    }
    async saveVaultKeys(_input: VaultKeysInput): Promise<boolean> {
        return true;
    }
    async listVaultEntries(): Promise<VaultEntryRecord[]> {
        return [];
    }
    async saveVaultEntry(input: VaultEntryInput): Promise<VaultEntryRecord> {
        return { id: Date.now(), ciphertext: input.ciphertext, iv: input.iv, site_id: input.site_id ?? null };
    }
    async deleteVaultEntry(_id: number): Promise<boolean> {
        return true;
    }

    // 登录API
    async login(username: string, password: string, _remember = false): Promise<LoginResponse> {
        await new Promise(resolve => setTimeout(resolve, 500));
        void password;
        // 这里曾经 console.log(username, password) —— 本地 mock 模式下密码会原样打进控制台。
        // 虽然是假的后端，但用户填的往往是真密码（尤其在本机调试登录流程时），
        // 截图、录屏、贴控制台输出都会把它带出去，不值得为省一行冒这个险。
        // 模拟登录验证逻辑 - 在Mock环境中任何账号密码都能登录
        const token = btoa(`${username}:${new Date().getTime()}`);
        this.setToken(token);

        return {
            success: true,
            token: token,
            message: "登录成功(模拟环境)"
        };
    }

    // 登出
    /**
     * ⚠️ 必须与真客户端同为 async：真机的 logout 要先通知服务端拉黑令牌（await fetch），
     * 返回 Promise<void>；这里以前是同步的 —— 调用方 `await api.logout()` 在两种模式下
     * 都能编译（await void 合法），但真机上「登出后立刻刷新」与演示模式的时序不同。
     * 现在两侧形状一致，谁改了一边 TS 立刻说。
     */
    async logout(): Promise<void> {
        this.clearToken();
    }

    // 用恢复令牌重置管理员密码（模拟环境仅返回成功）
    async recoverPassword(_token: string): Promise<{ success: boolean; message?: string }> {
        await new Promise(resolve => setTimeout(resolve, 300));
        return { success: true, message: "模拟环境未真正修改管理员凭据" };
    }

    // 是否已配置恢复公钥（模拟环境默认已配置）
    async getRecoveryStatus(): Promise<{ configured: boolean }> {
        return { configured: true };
    }

    // 注册（模拟环境：任何邀请码都接受，只为让界面跑通）
    async register(
        username: string,
        _password: string,
        _inviteCode: string,
        _remember = false
    ): Promise<{ success: boolean; message?: string; username?: string }> {
        await new Promise(resolve => setTimeout(resolve, 300));
        this.setToken(btoa(`${username}:${new Date().getTime()}`));
        return { success: true, message: "注册成功(模拟环境)", username };
    }

    // 生成邀请码（模拟环境返回固定码，方便调试）
    async createInvite(): Promise<{ success: boolean; message?: string; code?: string; expiresAt?: number }> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return {
            success: true,
            code: "MOCKCODE",
            expiresAt: Math.floor(Date.now() / 1000) + 30 * 60,
            message: "模拟环境邀请码",
        };
    }

    // 注销账号（模拟环境只清登录态，不真删数据）
    async deleteAccount(_currentPassword: string): Promise<{ success: boolean; message?: string }> {
        await new Promise(resolve => setTimeout(resolve, 300));
        this.clearToken();
        return { success: true, message: "模拟环境未真正注销账号" };
    }

    // 当前身份（模拟环境固定为 owner；id 用 0 表示「无账号」这一档）
    async getMe(): Promise<{ id: number; username: string; role: "owner" | "user" } | null> {
        return { id: 0, username: "mock", role: "owner" };
    }

    // 保存恢复公钥（模拟环境仅返回成功，不真的落库）
    async setRecoveryPublicKey(
        _publicKey: string,
        _currentPassword: string
    ): Promise<{ success: boolean; message?: string }> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return { success: true, message: "模拟环境未真正保存恢复公钥" };
    }

    // 检查身份验证状态
    async checkAuthStatus(): Promise<boolean> {
        await new Promise(resolve => setTimeout(resolve, 300));
        
        // 模拟真实环境中的行为：有登录标记则认为已认证
        if (this.isLoggedIn()) {
            return true;
        }
        
        // 开发环境中，也可以设置为总是返回true，便于开发
        // return true;
        
        // 没有token则需要登录
        return false;
    }

    async getGroups(): Promise<Group[]> {
        // 模拟网络延迟
        await new Promise(resolve => setTimeout(resolve, 200));
        return [...mockGroups];
    }

    // 首屏 / 刷新：与真实客户端保持一致，一次返回全部数据
    async bootstrap(): Promise<BootstrapData> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return {
            groups: [...mockGroups],
            // 与真机 bootstrap 对齐：站点带着 note_id / note_title 回来
            // （否则绑定后演示模式要刷新一次才看得到，真机不会这样）
            sites: mockSites.map(withBoundNote),
            configs: { ...mockConfigs },
            // 与真实服务端的 ?full=1 对齐：身份与恢复密钥状态一起回来，
            // 这样本地用 mock 跑时也是在验「启动少两次请求」那条路径。
            me: { id: 0, username: "guest", role: "owner" },
            recovery: { configured: false },
        };
    }

    /** 维护模式探测：mock 里永远是「没在维护」（见 client.checkMaintenance） */
    async checkMaintenance(): Promise<boolean> {
        return false;
    }

    async getGroup(id: number): Promise<Group | null> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return mockGroups.find(g => g.id === id) || null;
    }

    // ---- 记事本 ----
    // 演示模式没有公开服务，不能生成看似可用但无法打开的分享链接。
    /** 分享列表（演示模式：内存里没有就返回空数组，形状与真实实现一致） */
    async listNoteShares(): Promise<import("./types").NoteShareListItem[]> {
        await new Promise(resolve => setTimeout(resolve, 120));
        return [];
    }

    async getNoteShare(_id: number): Promise<import("./types").NoteShare | null> {
        return null;
    }
    async createNoteShare(_id: number, _days: number | null, _password?: string | null): Promise<import("./types").NoteShare | null> {
        throw new Error("演示模式不支持公开分享，请连接真实账号");
    }
    async revokeNoteShare(_id: number): Promise<{ success: boolean }> {
        return { success: true };
    }
    async updateNoteShare(_id: number, _days: number | null, _password?: string | null): Promise<import("./types").NoteShare | null> {
        throw new Error("演示模式不支持公开分享，请连接真实账号");
    }

    async listNotes(opts?: { summary?: boolean; limit?: number; offset?: number }): Promise<Note[]> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const sorted = [...mockNotes].sort(
            // ⚠️ 尾列 `id` 不能省：真实侧是 `ORDER BY pinned DESC, order_num, id`，
            // 少了它，同一 order_num 的两条笔记在两边可能排出不同顺序 ——
            // 分页一旦顺序不确定，翻页就会重复/漏条目。
            (a, b) =>
                (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
                (a.order_num || 0) - (b.order_num || 0) ||
                (a.id ?? 0) - (b.id ?? 0)
        );
        // 分页（2026-10-28）：夹取口径与真实侧**逐条对齐**
        // （src/API/methods/notes/notesNote.ts 的 listNotes）——
        // 非正整数 = 没传、上限 NOTE_LIST_MAX_LIMIT、只给 offset 时拉到尾。
        const rawLimit = opts?.limit;
        const limit =
            typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit >= 1
                ? Math.min(Math.floor(rawLimit), NOTE_LIST_MAX_LIMIT)
                : null;
        const rawOffset = opts?.offset;
        const offset =
            typeof rawOffset === "number" && Number.isFinite(rawOffset) && rawOffset > 0
                ? Math.floor(rawOffset)
                : 0;
        const list =
            limit === null && offset === 0
                ? sorted
                : sorted.slice(offset, limit === null ? undefined : offset + limit);
        // 与真实服务端的 ?fields=list 对齐：截短正文并打标记，
        // 这样演示模式下也能看出「摘要条目长什么样」。
        if (opts?.summary !== true) return list;
        return list.map(note =>
            // 阈值与标记规则和真机共用（原先这里是 >200 且自己截，真机是 >= 且只打标记）
            needsSummary(note.content)
                ? { ...note, content: summarizeContent(note.content), content_truncated: true }
                : note
        );
    }

    async getNote(id: number): Promise<Note | null> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return mockNotes.find(n => n.id === id) || null;
    }

    async createNote(draft: Partial<Note>): Promise<Note> {
        await new Promise(resolve => setTimeout(resolve, 200));
        // 一站一笔记（#477）：与真机 updateNote/createNote 同一约束
        if (typeof draft.site_id === "number") releaseMockSiteBinding(draft.site_id, null);
        const note: Note = {
            id: Math.max(0, ...mockNotes.map(n => n.id || 0)) + 1,
            uuid: draft.uuid || `m1-${Date.now().toString(36)}`,
            title: draft.title || "",
            content: draft.content || "",
            // 与真机 createNote 同一步：写入时就把双链数算好（数据页统计读它）
            link_count: countWikiLinks(draft.content || ""),
            pinned: draft.pinned || false,
            order_num: Math.max(0, ...mockNotes.map(n => n.order_num || 0)) + 1,
            site_id: draft.site_id ?? null,
        };
        await validateMockParent(draft.folder_id ?? null);
        note.folder_id = draft.folder_id ?? null;
        mockNotes.push(note);
        await syncMockInlineTags(note);
        return note;
    }

    async updateNote(id: number, patch: Partial<Note>): Promise<Note | null> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const note = mockNotes.find(n => n.id === id);
        if (!note) return null;
        // 一站一笔记（#477）：换绑先把同一个站点上的别的笔记解绑（与真机同一语义）
        if (typeof patch.site_id === "number") releaseMockSiteBinding(patch.site_id, id);
        if (patch.folder_id !== undefined) await validateMockParent(patch.folder_id);
        // 版本历史：改动前先存一份（与后端 updateNote 同一时机与判据）
        if (patch.content !== undefined && patch.content !== note.content) {
            await this.pushRevision(id, note.title, note.content);
        }
        Object.assign(note, patch, { updated_at: new Date().toISOString() });
        // 正文变了要跟着重算，否则这个数字会停在旧值（真机在 updateNote 里做同一件事）
        if (patch.content !== undefined) note.link_count = countWikiLinks(note.content);
        if (patch.content !== undefined) await syncMockInlineTags(note);
        return note;
    }

    async deleteNote(id: number): Promise<{ success: boolean; recycleId?: number }> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const idx = mockNotes.findIndex(n => n.id === id);
        if (idx === -1) return { success: false };
        mockNotes.splice(idx, 1);
        return { success: true, recycleId: mockRecycleSeq++ };
    }

    /** 演示模式的多选删除：与 deleteSites 同一套 items / failed 口径（界面一次更新） */
    async deleteNotes(ids: number[]): Promise<NoteBatchDeleteResult> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const items: Array<{ id: number; recycleId?: number }> = [];
        const failed: number[] = [];
        for (const id of ids) {
            const idx = mockNotes.findIndex(n => n.id === id);
            if (idx === -1) {
                failed.push(id);
                continue;
            }
            mockNotes.splice(idx, 1);
            items.push({ id, recycleId: mockRecycleSeq++ });
        }
        return { items, failed };
    }

    async updateNoteOrder(orders: { id: number; order_num: number }[]): Promise<boolean> {
        await new Promise(resolve => setTimeout(resolve, 200));
        for (const item of orders) {
            const note = mockNotes.find(n => n.id === item.id);
            if (note) note.order_num = item.order_num;
        }
        return true;
    }

    async countNotes(): Promise<number> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return mockNotes.length;
    }

    /** 演示模式没有版本历史，双链按内存笔记现算（与真实实现同一套判据） */
    /**
     * 重建全文索引：演示模式没有 FTS 表，这里只能是个空操作。
     *
     * 真客户端有这个方法、Mock 以前没有 —— 调用方（NotesSettingsDialog）用
     * `shareApi?.reindexNotes &&` 挡着，所以一直没炸，但那意味着「Mock 少了方法」
     * 这类缺口没有任何东西会报错。现在两侧形状必须一致（见 MockNavigationClient
     * 顶部注释），缺一个 TS 就拦下。
     */
    async reindexNotes(): Promise<{ success: boolean; count: number }> {
        return { success: true, count: 0 };
    }

    async notesStats(): Promise<import("./types").NoteStats> {
        await new Promise(resolve => setTimeout(resolve, 150));
        // Q4 尝试复用 countWikiLinks 会把它依赖的 markdown-it 拖进首屏（+106KB），
        // 已回退：mock 保留本地正则，代价是规则变更时两侧要同步（低风险哑弹）。
        let links = 0;
        for (const n of mockNotes) {
            const re = /\[\[([^\]\n]+)\]\]/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(n.content)) !== null) {
                if (m.index > 0 && n.content[m.index - 1] === "!") continue;
                links += 1;
            }
        }
        // words：与真机 SQL 同一个口径 —— 去掉空格 / 换行 / 制表符后的字符数
        let words = 0;
        for (const n of mockNotes) words += n.content.replace(/[ \n\t]/g, "").length;
        return { versions: 0, links, words };
    }

    // 演示模式的分组分享：内存 Map，一个分组一份（真实实现是 group_share 表）
    private groupShares = new Map<number, { token: string; expires_at: number | null; password: string | null; views: number }>();

    async createGroupShare(id: number, days: number | null, password?: string | null): Promise<import("./types").GroupShareConfig | null> {
        await new Promise(resolve => setTimeout(resolve, 120));
        if (!mockGroups.some(g => g.id === id)) return null;
        const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
        const entry = {
            token,
            expires_at: days === null ? null : Date.now() + days * 86_400_000,
            password: password && password.length > 0 ? password : null,
            views: 0,
        };
        this.groupShares.set(id, entry);
        return { token: entry.token, expires_at: entry.expires_at, views: entry.views, hasPassword: Boolean(entry.password) };
    }
    async updateGroupShare(id: number, days: number | null, password?: string | null): Promise<import("./types").GroupShareConfig | null> {
        await new Promise(resolve => setTimeout(resolve, 120));
        const entry = this.groupShares.get(id);
        if (!entry) return null;
        entry.expires_at = days === null ? null : Date.now() + days * 86_400_000;
        if (password !== undefined) entry.password = password && password.length > 0 ? password : null;
        return { token: entry.token, expires_at: entry.expires_at, views: entry.views, hasPassword: Boolean(entry.password) };
    }
    async revokeGroupShare(id: number): Promise<{ success: boolean }> {
        await new Promise(resolve => setTimeout(resolve, 100));
        this.groupShares.delete(id);
        return { success: true };
    }
    async getGroupShareConfig(id: number): Promise<import("./types").GroupShareConfig | null> {
        await new Promise(resolve => setTimeout(resolve, 100));
        const entry = this.groupShares.get(id);
        if (!entry) return null;
        return { token: entry.token, expires_at: entry.expires_at, views: entry.views, hasPassword: Boolean(entry.password) };
    }

    /**
     * 演示模式的变更轮询：演示数据只有一个浏览器会话，永远「没有变更」，
     * 只回快照让客户端初始化游标（形状与真实实现一致，前端不用区分）。
     */
    async notesChanges(since?: string, fingerprint?: string): Promise<import("./types").NotesChangesResult> {
        await new Promise(resolve => setTimeout(resolve, 100));
        void since;
        // 演示模式的快照恒为空（mock 没有跨设备概念），所以指纹是个常数 ——
        // 用**同一把尺子**（notesSnapshotFingerprint）而不是自己编一个常量，
        // 这样真机与 mock 的指纹形状、截断长度、判等语义完全一致。
        const current = notesSnapshotFingerprint([], [], {});
        // 与真实现同一条件：调用方带回来的指纹与本轮相同 → 只回 unchanged。
        if (typeof fingerprint === "string" && fingerprint.length > 0 && fingerprint === current) {
            return {
                success: true,
                now: sqlNow(),
                notesChanged: 0,
                changedNoteIds: [],
                folders: [],
                tags: [],
                noteTags: {},
                unchanged: true,
                fingerprint: current,
            };
        }
        return {
            success: true,
            now: sqlNow(),
            notesChanged: 0,
            changedNoteIds: [],
            folders: [],
            tags: [],
            noteTags: {},
            unchanged: false,
            fingerprint: current,
        };
    }

    /**
     * 演示模式的全文检索：内存里 LIKE 一遍（没有 FTS5，mode 恒为 like）。
     * 形状与真实实现一致，前端不用区分。
     */
    async notesSearch(query: string, limit = 50): Promise<import("./types").NoteSearchResult> {
        const kw = (query || "").trim().toLowerCase();
        if (!kw) return { mode: "like", results: [] };
        const terms = kw.split(/\s+/).filter(Boolean);
        const results = mockNotes
            .map(n => {
                const title = n.title ?? "";
                const content = n.content ?? "";
                const lowerTitle = title.toLowerCase();
                const lowerContent = content.toLowerCase();
                let score = 0;
                for (const term of terms) {
                    if (lowerTitle.includes(term)) score += 10;
                    let at = lowerContent.indexOf(term);
                    while (at >= 0) {
                        score += 1;
                        at = lowerContent.indexOf(term, at + term.length);
                    }
                }
                if (score === 0) return null;
                const at = lowerContent.indexOf(terms[0] ?? "");
                const start = Math.max(0, at - 40);
                return {
                    id: n.id ?? 0,
                    title,
                    snippet:
                        at < 0
                            ? content.slice(0, 80)
                            : (start > 0 ? "…" : "") + content.slice(start, start + 80),
                    score,
                    updated_at: n.updated_at,
                };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);
        return { mode: "like", results };
    }

    /** 演示模式的导入：按 uuid 合并进内存数组（与真实实现同一套「较新者胜」判据） */
    async importNotes(payload: import("./types").NotesImportPayload): Promise<import("./types").NoteImportStats> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const stats = { created: 0, updated: 0, skipped: 0, removed: 0 };
        const incoming = (Array.isArray(payload?.notes) ? payload.notes : [])
            .filter((n): n is Note => !!n && typeof n.title === "string" && typeof n.content === "string");
        const byUuid = new Map(mockNotes.map(n => [n.uuid, n]));
        for (const n of incoming) {
            const local = n.uuid ? byUuid.get(n.uuid) : undefined;
            if (!local) {
                mockNotes.push({ ...n, uuid: n.uuid || `mock-${Date.now()}-${Math.random().toString(36).slice(2)}` });
                stats.created += 1;
            } else if (Date.parse(n.updated_at || "") > Date.parse(local.updated_at || "")) {
                local.title = n.title;
                local.content = n.content;
                local.updated_at = n.updated_at;
                stats.updated += 1;
            } else {
                stats.skipped += 1;
            }
        }
        return stats;
    }

    // ---- 图片附件（2026-07，演示模式下的内存实现）----
    // ⚠️ 与 client.ts 一一对应：契约守卫测试盯着两边的方法集合，少一个 mock 就会
    // 在演示模式下抛「不是函数」。

    async uploadAttachment(file: File, noteId?: number | null): Promise<AttachmentUploadResult> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const id = `mock-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
        const mime = file.type || "image/png";
        mockAttachments.unshift({
            id,
            note_id: noteId ?? null,
            filename: file.name || `image.${(mime.split("/")[1] || "png").split("+")[0]}`,
            mime,
            size: file.size,
            storage: "kv",
            created_at: Date.now(),
        });
        // 占位图：1×1 透明 PNG（data URI 直接能进 <img src>）。
        // 演示模式没有后端存储，给一张真实可显示的图，好过让用户对着裂图困惑。
        return {
            id,
            url: PLACEHOLDER_PNG,
            filename: file.name || "image.png",
            mime,
            size: file.size,
        };
    }

    async listAttachments(): Promise<NoteAttachment[]> {
        await new Promise(resolve => setTimeout(resolve, 80));
        // ref_count 与真机同一个判据：正文里出现 `/api/notes/attachments/<id>` 就算引用
        return mockAttachments.map(a => ({
            ...a,
            ref_count: mockNotes.filter(n => n.content.includes(`/api/notes/attachments/${a.id}`)).length,
        }));
    }

    async deleteAttachment(id: string): Promise<{ ok: boolean }> {
        await new Promise(resolve => setTimeout(resolve, 80));
        const i = mockAttachments.findIndex(a => a.id === id);
        if (i >= 0) mockAttachments.splice(i, 1);
        return { ok: i >= 0 };
    }

    /**
     * 重命名（2026-10-19）。演示模式同样只改元数据，id 不变。
     * ⚠️ 正文同步在 mock 里返回 0：演示模式没有服务端那套「扫正文改 label」，
     * 编一个假数字只会让人以为它真的改了。
     */
    async renameAttachment(
        id: string,
        filename: string
    ): Promise<{ id: string; filename: string; updatedNotes: number }> {
        await new Promise(resolve => setTimeout(resolve, 80));
        const att = mockAttachments.find(a => a.id === id);
        if (!att) throw new Error("附件不存在");
        att.filename = filename;
        return { id, filename, updatedNotes: 0 };
    }

    /** 原地改写内容（2026-10-19）：演示模式只更新元数据里的 size */
    async updateAttachmentContent(
        id: string,
        text: string
    ): Promise<{ id: string; size: number; mime: string }> {
        await new Promise(resolve => setTimeout(resolve, 80));
        const att = mockAttachments.find(a => a.id === id);
        if (!att) throw new Error("附件不存在");
        const size = new TextEncoder().encode(text).byteLength;
        att.size = size;
        return { id, size, mime: att.mime };
    }

    /** 设置→数据→维护：演示模式下所有附件都挂在示例笔记里，无未引用 → 空清理 */
    async pruneAttachments(): Promise<{ removed: number; freedBytes: number }> {
        await new Promise(resolve => setTimeout(resolve, 120));
        return { removed: 0, freedBytes: 0 };
    }

    // ---- 阶段三收尾：笔记文件夹 / 标签（演示模式下的内存实现）----
    // 与 client.ts 一一对应：两者的方法集合是对齐的（有契约守卫测试盯着），
    // 少一个 mock 那边就会在演示模式下抛「不是函数」。
    async listFolders(): Promise<NoteFolder[]> {
        await new Promise(resolve => setTimeout(resolve, 120));
        return mockFolders.map(f => ({ ...f, count: mockNotes.filter(n => !n.archived && n.folder_id === f.id).length }));
    }

    async createFolder(name: string, parent_id: number | null = null): Promise<NoteFolder> {
        await new Promise(resolve => setTimeout(resolve, 120));
        await validateMockParent(parent_id);
        const folder: NoteFolder = {
            id: mockFolderSeq++,
            name,
            parent_id,
            order_num: mockFolders.length,
            count: 0,
        };
        mockFolders.push(folder);
        return folder;
    }

    async updateFolder(id: number, patch: Partial<NoteFolder>): Promise<NoteFolder | null> {
        await new Promise(resolve => setTimeout(resolve, 120));
        const folder = mockFolders.find(f => f.id === id);
        if (!folder) return null;
        if (patch.parent_id !== undefined) await validateMockParent(patch.parent_id, id);
        Object.assign(folder, patch);
        return folder;
    }

    async deleteFolder(id: number): Promise<{ success: boolean; orphaned: number }> {
        await new Promise(resolve => setTimeout(resolve, 120));
        const idx = mockFolders.findIndex(f => f.id === id);
        if (idx === -1) return { success: false, orphaned: 0 };
        mockFolders.splice(idx, 1);
        for (const folder of mockFolders) if (folder.parent_id === id) folder.parent_id = null;
        // 笔记不跟着删：只把它们挪到未归类，和后端 deleteFolder 一个语义
        const orphaned = mockNotes.filter(n => n.folder_id === id).length;
        for (const note of mockNotes) {
            if (note.folder_id === id) note.folder_id = null;
        }
        return { success: true, orphaned };
    }

    async listTags(): Promise<NoteTag[]> {
        await new Promise(resolve => setTimeout(resolve, 120));
        return mockTags.map(t => ({
            ...t,
            // 与后端 listTags / 前端 tagCounts 同一口径：归档笔记不算
            count: mockNoteTagLinks.filter(
                l => l.tag_id === t.id && !mockNotes.find(n => n.id === l.note_id)?.archived
            ).length,
        }));
    }

    async createTag(name: string, color?: string | null): Promise<NoteTag> {
        await new Promise(resolve => setTimeout(resolve, 120));
        const tag: NoteTag = { id: mockTagSeq++, name, color: color ?? null, count: 0 };
        mockTags.push(tag);
        return tag;
    }

    async updateTag(id: number, patch: Partial<NoteTag>): Promise<NoteTag | null> {
        await new Promise(resolve => setTimeout(resolve, 120));
        const tag = mockTags.find(t => t.id === id);
        if (!tag) return null;
        Object.assign(tag, patch);
        return tag;
    }

    async deleteTag(id: number): Promise<{ success: boolean }> {
        await new Promise(resolve => setTimeout(resolve, 120));
        const idx = mockTags.findIndex(t => t.id === id);
        if (idx === -1) return { success: false };
        mockTags.splice(idx, 1);
        // 只删关联，笔记留着
        for (let i = mockNoteTagLinks.length - 1; i >= 0; i -= 1) {
            if (mockNoteTagLinks[i]?.tag_id === id) mockNoteTagLinks.splice(i, 1);
        }
        return { success: true };
    }

    async listNoteTags(): Promise<Record<number, number[]>> {        await new Promise(resolve => setTimeout(resolve, 120));
        return mockNoteTagLinks.reduce<Record<number, number[]>>((acc, link) => {
            (acc[link.note_id] ||= []).push(link.tag_id);
            return acc;
        }, {});
    }

    async setNoteTags(noteId: number, tagIds: number[]): Promise<NoteTag[]> {
        await new Promise(resolve => setTimeout(resolve, 120));
        const kept = new Set(tagIds.filter(n => Number.isInteger(n) && n > 0));
        for (let i = mockNoteTagLinks.length - 1; i >= 0; i -= 1) {
            if (mockNoteTagLinks[i]?.note_id === noteId) mockNoteTagLinks.splice(i, 1);
        }
        for (const tagId of kept) mockNoteTagLinks.push({ note_id: noteId, tag_id: tagId });
        return this.listTags();
    }

    // ---- 版本历史（与后端同一套语义：存改动前的内容 + 只留 N 条）----
    async pushRevision(noteId: number, title: string, content: string): Promise<void> {
        await new Promise(resolve => setTimeout(resolve, 60));
        mockRevisions.push({
            id: ++mockRevisionSeq,
            note_id: noteId,
            title,
            content,
            created_at: sqlNow(),
        });
        const mine = mockRevisions.filter(r => r.note_id === noteId);
        // 与后端 REVISION_KEEP_PER_NOTE 一致：超出的从最旧开始裁
        // 上限与真机共用同一个常量（原先这里硬编码 60，只靠注释维系一致）
        for (const old of mine.slice(0, Math.max(0, mine.length - REVISION_KEEP_PER_NOTE))) {
            const at = mockRevisions.indexOf(old);
            if (at >= 0) mockRevisions.splice(at, 1);
        }
    }

    async listNoteRevisions(noteId: number): Promise<NoteRevision[]> {
        await new Promise(resolve => setTimeout(resolve, 120));
        // 与后端一致：列表**不带正文**，只给长度
        return mockRevisions
            .filter(r => r.note_id === noteId)
            .sort((a, b) => b.id - a.id)
            .map(({ content, ...rest }) => ({ ...rest, content: "", size: content.length }));
    }

    async getNoteRevision(noteId: number, revisionId: number): Promise<NoteRevision | null> {
        await new Promise(resolve => setTimeout(resolve, 120));
        return mockRevisions.find(r => r.note_id === noteId && r.id === revisionId) ?? null;
    }

    async restoreNoteRevision(noteId: number, revisionId: number): Promise<Note | null> {
        const revision = await this.getNoteRevision(noteId, revisionId);
        if (!revision) return null;
        return this.updateNote(noteId, { title: revision.title, content: revision.content });
    }

    async createGroup(group: Group): Promise<Group> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const newGroup = {
            ...group,
            id: Math.max(0, ...mockGroups.map(g => g.id || 0)) + 1,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        };
        mockGroups.push(newGroup);
        return newGroup;
    }

    async updateGroup(id: number, group: Partial<Group>): Promise<Group | null> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const index = mockGroups.findIndex(g => g.id === id);
        if (index === -1) return null;

        const prev = mockGroups[index];
        if (!prev) return null;
        const next = {
            ...prev,
            ...group,
            updated_at: new Date().toISOString(),
        };
        mockGroups[index] = next;
        return next;
    }

    async deleteGroup(id: number): Promise<{ success: boolean; recycleId?: number }> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const index = mockGroups.findIndex(g => g.id === id);
        if (index === -1) return { success: false };

        const group = mockGroups[index];
        if (!group) return { success: false };
        const sites = mockSites.filter(s => s.group_id === id);
        const recycleId = mockRecycleSeq++;
        mockRecycleBin.push({
            id: recycleId,
            kind: "group",
            name: `${group.name}（含 ${sites.length} 张卡片）`,
            deletedAt: Math.floor(Date.now() / 1000),
            group,
            sites,
        });
        mockGroups.splice(index, 1);
        return { success: true, recycleId };
    }

    async getSites(groupId?: number): Promise<Site[]> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const list = groupId ? mockSites.filter(site => site.group_id === groupId) : [...mockSites];
        return list.map(withBoundNote);
    }

    // 实现其他方法，与NavigationClient保持一致的接口...
    async getSite(id: number): Promise<Site | null> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const site = mockSites.find(s => s.id === id);
        return site ? withBoundNote(site) : null;
    }

    async getSiteSecret(id: number): Promise<string | null> {
        await new Promise(resolve => setTimeout(resolve, 120));
        return mockSites.find(s => s.id === id)?.password || null;
    }

    async createSite(site: Site): Promise<Site> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const newSite = {
            ...site,
            id: Math.max(0, ...mockSites.map(s => s.id || 0)) + 1,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        };
        mockSites.push(newSite);
        return newSite;
    }

    async updateSite(id: number, site: Partial<Site>): Promise<Site | null> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const index = mockSites.findIndex(s => s.id === id);
        if (index === -1) return null;

        const prev = mockSites[index];
        if (!prev) return null;
        const next = {
            ...prev,
            ...site,
            updated_at: new Date().toISOString(),
        };
        mockSites[index] = next;
        return next;
    }

    async deleteSites(ids: number[]): Promise<SiteBatchDeleteResult> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const items: Array<{ id: number; recycleId?: number }> = [];
        const failed: number[] = [];
        for (const id of ids) {
            const index = mockSites.findIndex(s => s.id === id);
            if (index === -1) {
                failed.push(id);
                continue;
            }
            const site = mockSites[index];
            if (!site) {
                failed.push(id);
                continue;
            }
            const recycleId = mockRecycleSeq++;
            mockRecycleBin.push({
                id: recycleId,
                kind: "site",
                name: site.name,
                deletedAt: Math.floor(Date.now() / 1000),
                site,
            });
            mockSites.splice(index, 1);
            items.push({ id, recycleId });
        }
        return { items, failed };
    }

    async deleteSite(id: number): Promise<{ success: boolean; recycleId?: number }> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const index = mockSites.findIndex(s => s.id === id);
        if (index === -1) return { success: false };

        const site = mockSites[index];
        if (!site) return { success: false };
        const recycleId = mockRecycleSeq++;
        mockRecycleBin.push({
            id: recycleId,
            kind: "site",
            name: site.name,
            deletedAt: Math.floor(Date.now() / 1000),
            site,
        });
        mockSites.splice(index, 1);
        return { success: true, recycleId };
    }

    /**
     * 演示模式的增量同步：演示数据全在本机内存里，没有「其它设备」这回事，
     * 所以恒回「没有删除」—— 提供这个方法只是为了形状对齐（App 靠
     * `typeof api.siteChanges === "function"` 决定要不要开轮询）。
     */
    async siteChanges(since?: string): Promise<{ deleted: number[]; since: string }> {
        void since;
        return { deleted: [], since: new Date().toISOString() };
    }

    async updateGroupOrder(groupOrders: { id: number; order_num: number }[]): Promise<boolean> {
        await new Promise(resolve => setTimeout(resolve, 200));
        for (const order of groupOrders) {
            const index = mockGroups.findIndex(g => g.id === order.id);
            const group = index === -1 ? undefined : mockGroups[index];
            if (group) {
                group.order_num = order.order_num;
            }
        }
        return true;
    }

    async updateSiteOrder(
        siteOrders: { id: number; order_num: number; group_id?: number }[]
    ): Promise<SiteOrderUpdateResult> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const updated: number[] = [];
        const failed: number[] = [];
        for (const order of siteOrders) {
            const index = mockSites.findIndex(s => s.id === order.id);
            if (index === -1) {
                failed.push(order.id);
                continue;
            }
            const s = mockSites[index];
            if (!s) {
                failed.push(order.id);
                continue;
            }
            s.order_num = order.order_num;
            if (order.group_id !== undefined) {
                s.group_id = order.group_id;
            }
            updated.push(order.id);
        }
        return { success: failed.length === 0, updated, failed };
    }

    // 配置相关API
    async getConfigs(): Promise<Record<string, string>> {
        await new Promise(resolve => setTimeout(resolve, 200));
        // 与真实服务端一致（R-09，2026-12-09）：加密键（WebDAV / AI / 备份口令）
        // 不随批量读取下发明文，只留空串占位；要值走 getConfig 单条按需取。
        const result: Record<string, string> = {};
        for (const [key, value] of Object.entries(mockConfigs)) {
            result[key] = isEncryptedConfigKey(key) ? "" : value;
        }
        return result;
    }

    async getConfig(key: string): Promise<string | null> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return mockConfigs[key] || null;
    }

    async setConfig(key: string, value: string): Promise<boolean> {
        await new Promise(resolve => setTimeout(resolve, 200));
        mockConfigs[key] = value;
        return true;
    }

    // 服务端那版把「比较 + 写入」压进同一条 SQL；内存版只有一个 Map，
    // 读-改-写不会被别的请求插进来，直接在这里一次性比完即可。
    async compareAndSetConfig(key: string, expected: string | null, next: string): Promise<boolean> {
        await new Promise(resolve => setTimeout(resolve, 200));
        const current = key in mockConfigs ? mockConfigs[key] : null;
        if (current !== expected) return false;
        mockConfigs[key] = next;
        return true;
    }

    async setConfigs(entries: Record<string, string>): Promise<boolean> {
        await new Promise(resolve => setTimeout(resolve, 200));
        Object.assign(mockConfigs, entries);
        return true;
    }

    async deleteConfig(key: string): Promise<boolean> {
        await new Promise(resolve => setTimeout(resolve, 200));
        if (key in mockConfigs) {
            delete mockConfigs[key];
            return true;
        }
        return false;
    }

    // ---- AI 助手 ----
    // 演示模式一律「没开」：这台机器上没有模型，也没有密钥，
    // 与其编一份假建议让人以为 AI 能用，不如老实说没配。

    async aiStatus(): Promise<AiStatus> {
        return {
            enabled: false,
            provider: "workers-ai",
            textModel: "",
            embedModel: "",
            embedded: 0,
            problem: "演示模式没有 AI",
        };
    }

    private aiUnavailable(): { success: false; message: string } {
        return { success: false, message: "演示模式没有 AI" };
    }

    async aiSiteMeta(): Promise<AiSuggestResponse<{ suggestion: SiteMetaSuggestion }>> {
        return this.aiUnavailable();
    }

    async aiSuggestTags(): Promise<AiSuggestResponse<{ suggestions: TagSuggestion[] }>> {
        return this.aiUnavailable();
    }

    async aiEmbed(): Promise<{ success: boolean; done: number; total: number; message?: string }> {
        return { success: false, done: 0, total: 0, message: "演示模式没有 AI" };
    }

    async aiSearch(): Promise<
        AiSuggestResponse<{ results: { id: number; score: number }[]; empty?: boolean }>
    > {
        return this.aiUnavailable();
    }

    async aiTest(): Promise<AiTestResponse> {
        return { success: false, message: "演示模式没有 AI" };
    }

    // 修改管理员账号密码（模拟环境仅返回成功）
    async updateAuthCredentials(
        _username: string,
        _password: string,
        _currentPassword: string
    ): Promise<{ success: boolean; message?: string }> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return { success: true, message: "模拟环境未真正修改管理员凭据" };
    }

    // 数据导出
    async exportData(): Promise<ExportData> {
        await new Promise(resolve => setTimeout(resolve, 200));
        // 与真实链路同一道关：什么进备份文件由 utils/backupScope 判定
        // （敏感键 auth./webdav./notesBackup. 与几个服务端镜像不带；AI 那组
        // 2026-10-24 起跟着走）。以前这里 {...mockConfigs} 全量吐 —— 演示模式
        // 下导出/导入规则与真实双端不一致，备份范围的改动在这里验证不到。
        const { own, shared } = pickExportConfigs(mockConfigs, null);
        return await withBackupIntegrity({
            groups: [...mockGroups],
            sites: [...mockSites],
            configs: own,
            sharedConfigs: shared,
            version: "1.0",
            exportDate: new Date().toISOString()
        });
    }
    
    // ============ WebDAV 备份（模拟环境不支持，仅返回提示） ============
    async webdavTest(_config: Partial<WebDavConfig> = {}): Promise<WebDavResult> {
        return { success: false, message: "模拟环境不支持 WebDAV，请使用真实 API（设置 VITE_USE_REAL_API=true）" };
    }

    async webdavUpload(
        _config: Partial<WebDavConfig> = {},
        _data?: ExportData,
        _filename?: string
    ): Promise<WebDavResult<{ filename: string; size: number }>> {
        return { success: false, message: "模拟环境不支持 WebDAV 备份" };
    }

    async webdavList(_config: Partial<WebDavConfig> = {}): Promise<WebDavResult<WebDavFile[]>> {
        return { success: false, message: "模拟环境不支持 WebDAV 备份", data: [] };
    }

    async webdavDownload(
        _filename: string,
        _config: Partial<WebDavConfig> = {}
    ): Promise<WebDavResult<ExportData>> {
        return { success: false, message: "模拟环境不支持 WebDAV 备份" };
    }

    async webdavDelete(_filename: string, _config: Partial<WebDavConfig> = {}): Promise<WebDavResult> {
        return { success: false, message: "模拟环境不支持 WebDAV 备份" };
    }

    // ============ 记事本备份（2026-10-09 照 inkstone 的 BackupSettings） ============
    // 模拟环境没有真网盘，但接口契约要跟真 client 一致（形状守卫盯着）。
    async notesBackupTest(): Promise<WebDavResult> {
        return { success: false, message: "模拟环境不支持 WebDAV，请使用真实 API（设置 VITE_USE_REAL_API=true）" };
    }

    async notesBackupUpload(): Promise<WebDavResult<{ filename: string; size: number }>> {
        return { success: false, message: "模拟环境不支持 WebDAV 备份" };
    }

    async notesBackupListRemote(): Promise<{
        success: boolean;
        message?: string;
        code?: WebDavErrorCode;
        files?: { name: string; size: number; lastModified: string }[];
    }> {
        return { success: false, message: "模拟环境不支持 WebDAV 备份" };
    }

    async notesBackupDownload(
        _filename: string,
        _password?: string
    ): Promise<{
        success: boolean;
        code?: WebDavErrorCode;
        message?: string;
        payload?: import("./types").NotesImportPayload;
        zipBase64?: string;
    }> {
        return { success: false, message: "模拟环境不支持 WebDAV 备份" };
    }

    async notesBackupDeleteRemote(_filename: string): Promise<WebDavResult> {
        return { success: false, message: "模拟环境不支持 WebDAV 备份" };
    }

    // 数据导入
    async importData(data: ExportData, opts?: ImportOptions): Promise<ImportResult> {
        await new Promise(resolve => setTimeout(resolve, 500));

        // 与真实实现同一道关：文件坏了就别清空现有数据
        const integrityCheck = await verifyBackupIntegrity(data);
        if (!integrityCheck.ok) {
            return {
                success: false,
                message: integrityCheck.reason || "备份文件校验失败",
                groupIdMap: {},
                siteIdMap: {},
            };
        }
        const report = (stage: ImportStage, done: number, total: number) => {
            try {
                opts?.onProgress?.({ stage, done, total });
            } catch {
                // 进度回调出错不能把导入拖垮
            }
        };

        try {
            const groupTotal = data.groups?.length ?? 0;
            const siteTotal = data.sites?.length ?? 0;
            report("verify", 1, 1);
            report("encrypt", siteTotal, siteTotal);

            // 清空现有数据
            mockSites.length = 0;
            mockGroups.length = 0;

            // 模拟环境里 id 原地沿用，映射就是「自己映射自己」
            const groupIdMap: Record<string, number> = {};
            const siteIdMap: Record<string, number> = {};

            // 导入分组数据
            data.groups.forEach((group, index) => {
                mockGroups.push({...group});
                if (group.id !== undefined) groupIdMap[String(group.id)] = group.id;
                report("write", index + 1, groupTotal + siteTotal);
            });

            // 导入站点数据
            data.sites.forEach((site, index) => {
                mockSites.push({...site});
                if (site.id !== undefined) siteIdMap[String(site.id)] = site.id;
                report("write", groupTotal + index + 1, groupTotal + siteTotal);
            });

            // 导入配置数据（共享配置从 1.3 起放在 sharedConfigs，老的还在 configs）
            // 与真实链路同一道关：备份文件里的敏感键不写回（文件可能被改过），
            // 非全站键在单账号演示模式下都可写。以前这里全量收下。
            const configEntries = pickImportConfigEntries(
                { configs: data.configs, sharedConfigs: data.sharedConfigs },
                null
            );
            configEntries.forEach(([key, value]) => {
                mockConfigs[key] = value;
            });
            // 没有 cleanup 阶段了：增量导入只做加法和就地更新，不清任何旧数据
            report("done", groupTotal + siteTotal, groupTotal + siteTotal);

            return { success: true, groupIdMap, siteIdMap };
        } catch (error) {
            console.error("模拟导入数据失败:", error);
            return { success: false, groupIdMap: {}, siteIdMap: {} };
        }
    }

    // ============ 审计日志（本地没有服务端流水，按接口形状返回空列表） ============
    async getAuditLog(opts: { limit?: number; offset?: number; actor?: string } = {}): Promise<{
        success: boolean;
        log: Array<{ id: number; action: string; actor: string; ip: string; detail: string; created_at: string }>;
        hasMore: boolean;
    }> {
        await new Promise(resolve => setTimeout(resolve, 100));
        const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
        const offset = Math.max(opts.offset ?? 0, 0);
        const rows = opts.actor ? mockAuditLog.filter(r => r.actor === opts.actor) : mockAuditLog;
        const page = rows.slice(offset, offset + limit);
        return { success: true, log: page, hasMore: rows.length > offset + limit };
    }

    /** 运维统计看板（本地演示）：计数取 mock 状态，审计活跃按 mock 流水聚合，分享/健康暂空。 */
    async getOpsStats(): Promise<OpsStats> {
        await new Promise(resolve => setTimeout(resolve, 100));
        const byDay = new Map<string, number>();
        const byAction = new Map<string, number>();
        const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        for (const r of mockAuditLog) {
            const day = (r.created_at || "").slice(0, 10);
            if (day) byDay.set(day, (byDay.get(day) ?? 0) + 1);
            if (day >= cutoff) byAction.set(r.action, (byAction.get(r.action) ?? 0) + 1);
        }
        const auditDaily: OpsStats["auditDaily"] = [];
        const now = new Date();
        for (let i = 29; i >= 0; i--) {
            const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
            const day = d.toISOString().slice(0, 10);
            auditDaily.push({ day, count: byDay.get(day) ?? 0 });
        }
        return {
            counts: {
                sites: mockSites.length,
                groups: mockGroups.length,
                notes: mockNotes.length,
                attachments: mockAttachments.length,
                attachmentBytes: mockAttachments.reduce((sum, a) => sum + (Number(a.size) || 0), 0),
            },
            auditDaily,
            auditTopActions: [...byAction.entries()]
                .map(([action, count]) => ({ action, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 8),
            shareTop: [],
            health: { total: 0, deadCount: 0, deadLatest: [] },
        };
    }

    async getClientErrors(limit = 200): Promise<{
        success: boolean;
        groups: Array<{
            key: string;
            source: string;
            message: string;
            count: number;
            lastAt: string;
            paths: string[];
        }>;
    }> {
        await new Promise(resolve => setTimeout(resolve, 100));
        // 3.3 同源化（2026-10-22）：归并规则与真机共用 utils/clientErrorGroups。
        // 原先这里手写了一遍，且**漏了 paths 收集**（真机版有、这里没有）——
        // 本地看着正常，其实少了一整列信息。现在没有「本地一套、线上一套」这回事。
        const rows = mockAuditLog
            .filter(r => r.action === "client-error")
            .slice(0, limit)
            .map(r => ({ detail: r.detail, created_at: r.created_at }));
        return { success: true, groups: groupClientErrors(rows) };
    }

    // ============ 回收站（与真实实现一致：软删除后可还原 / 彻底删除 / 清空） ============
    async getRecycleBin(scope?: "nav" | "note"): Promise<{
        success: boolean;
        items: Array<{ id: number; kind: "site" | "group" | "note"; name: string; deletedAt: number }>;
    }> {
        await new Promise(resolve => setTimeout(resolve, 100));
        const items = mockRecycleBin
            .filter(r =>
                scope === "nav" ? r.kind !== "note" : scope === "note" ? r.kind === "note" : true
            )
            .map(r => ({ id: r.id, kind: r.kind, name: r.name, deletedAt: r.deletedAt }));
        return { success: true, items };
    }

    async restoreRecycleItem(id: number): Promise<{ success: boolean }> {
        await new Promise(resolve => setTimeout(resolve, 100));
        const index = mockRecycleBin.findIndex(r => r.id === id);
        if (index === -1) return { success: false };

        const item = mockRecycleBin[index];
        if (!item) return { success: false };
        if (item.kind === "group" && item.group) {
            mockGroups.push(item.group);
            (item.sites || []).forEach(site => mockSites.push(site));
        } else if (item.site) {
            mockSites.push(item.site);
        }
        mockRecycleBin.splice(index, 1);
        return { success: true };
    }

    async restoreRecycleItems(ids: number[]): Promise<RecycleBatchRestoreResult> {
        await new Promise(resolve => setTimeout(resolve, 100));
        const restored: Site[] = [];
        const failed: number[] = [];
        for (const id of ids) {
            const index = mockRecycleBin.findIndex(r => r.id === id);
            if (index === -1) {
                failed.push(id);
                continue;
            }
            const item = mockRecycleBin[index];
            if (!item) {
                failed.push(id);
                continue;
            }
            if (item.kind === "group" && item.group) {
                mockGroups.push(item.group);
                (item.sites || []).forEach(site => mockSites.push(site));
            } else if (item.site) {
                mockSites.push(item.site);
                restored.push(item.site);
            }
            mockRecycleBin.splice(index, 1);
        }
        return { restored, failed };
    }

    async purgeRecycleItems(ids: number[]): Promise<{ purged: number[] }> {
        await new Promise(resolve => setTimeout(resolve, 100));
        const purged: number[] = [];
        for (const id of ids) {
            const index = mockRecycleBin.findIndex(r => r.id === id);
            if (index === -1) continue;
            mockRecycleBin.splice(index, 1);
            purged.push(id);
        }
        return { purged };
    }

    async purgeRecycleItem(id: number): Promise<{ success: boolean }> {
        await new Promise(resolve => setTimeout(resolve, 100));
        const index = mockRecycleBin.findIndex(r => r.id === id);
        if (index === -1) return { success: false };

        mockRecycleBin.splice(index, 1);
        return { success: true };
    }

    async emptyRecycleBin(scope?: "nav" | "note"): Promise<{ success: boolean }> {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (scope === "nav") {
            for (let i = mockRecycleBin.length - 1; i >= 0; i--) {
                if (mockRecycleBin[i]?.kind !== "note") mockRecycleBin.splice(i, 1);
            }
        } else if (scope === "note") {
            for (let i = mockRecycleBin.length - 1; i >= 0; i--) {
                if (mockRecycleBin[i]?.kind === "note") mockRecycleBin.splice(i, 1);
            }
        } else {
            mockRecycleBin.length = 0;
        }
        return { success: true };
    }

    // ============ 登录设备（会话） ============
    // 本地演示模式不发真实令牌，也就没有「设备」可列：返回空列表，
    // 界面上「登录设备」那一段会因此直接不显示（与真实接口拿不到时一致）。
    async getSessions(): Promise<SessionInfo[]> {
        await new Promise(resolve => setTimeout(resolve, 60));
        return [];
    }

    async revokeSession(_jti: string): Promise<{ success: boolean; message?: string }> {
        await new Promise(resolve => setTimeout(resolve, 60));
        return { success: true };
    }

    async revokeOtherSessions(): Promise<{
        success: boolean;
        revoked: number;
        message?: string;
    }> {
        await new Promise(resolve => setTimeout(resolve, 60));
        return { success: true, revoked: 0 };
    }

    // ============ 幂等键 ============
    // 本地演示模式不发真实请求，重放也就撞不到「响应丢了又补发」那道缝。
    // 这里仍然照实走一遍状态机（占位 → 完成 → 回放），让界面与调用的语义
    // 跟服务端一致，而不是让每个方法都撒手不管。
    async readIdempotency(scope: string, opId: string): Promise<IdempotencyRecord | null> {
        const rec = mockIdempotency.get(`${scope}|${opId}`);
        if (!rec) return null;
        if (rec.expires_at <= Date.now()) return null;
        return { state: rec.state, status: rec.status, body: rec.body, createdAt: rec.created_at };
    }

    async claimIdempotency(scope: string, opId: string): Promise<boolean> {
        const key = `${scope}|${opId}`;
        const existing = mockIdempotency.get(key);
        if (existing && existing.expires_at > Date.now()) return false;
        mockIdempotency.set(key, {
            state: "pending",
            status: null,
            body: null,
            created_at: Date.now(),
            expires_at: Date.now() + IDEMPOTENCY_TTL_MS,
        });
        return true;
    }

    // 三态版只给服务端恢复锁用，前端演示客户端不调它，所以这里刻意不实现：
    // Mock 的 importData 是自己的简化实现，不走服务端那把锁。

    async completeIdempotency(
        scope: string,
        opId: string,
        result: { status: number; body: string | null }
    ): Promise<void> {
        const key = `${scope}|${opId}`;
        const existing = mockIdempotency.get(key);
        if (!existing) return;
        existing.state = "done";
        existing.status = result.status;
        existing.body =
            result.body !== null && result.body.length <= IDEMPOTENCY_MAX_BODY
                ? result.body
                : null;
        existing.expires_at = Date.now() + IDEMPOTENCY_TTL_MS;
    }

    async releaseIdempotency(scope: string, opId: string): Promise<void> {
        mockIdempotency.delete(`${scope}|${opId}`);
    }

    async purgeExpiredIdempotency(now = Date.now()): Promise<number> {
        let removed = 0;
        for (const [key, rec] of [...mockIdempotency]) {
            if (rec.expires_at <= now) {
                mockIdempotency.delete(key);
                removed++;
            }
        }
        return removed;
    }
}
