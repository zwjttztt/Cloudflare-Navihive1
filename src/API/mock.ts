import type { Group, Site, Note, NoteAttachment, BootstrapData } from "./http";
import { DEFAULT_TOKEN_TTL } from "./configKeys";
import { validateFolderMove } from "../utils/folderTree";
// 会话标记 cookie 的读写与真客户端共用同一份实现（见 transport.ts 的说明）：
// 演示模式以前自己拼字符串、还漏了 Max-Age，和真机行为分叉且不会报错。
import { clearSessionCookie, hasSessionCookie, setSessionCookie } from "./transport";
// R-04 按领域拆分：方法体都在 ./mock/*.ts，状态由本文件装配时注入。
// 主文件只留「演示数据 + 装配 + 传输核心 + 首屏」，不再放业务方法。
import { createRecycleImpl, type MockRecycleItem, type RecycleApi } from "./mock/recycle";
import { createOpsImpl, type MockAuditEntry, type OpsApi } from "./mock/ops";
import { createStubImpl, type StubApi } from "./mock/stubs";
import {
    createNotesOrgImpl,
    createNotesOrgState,
    syncNotesOrgInlineTags,
    type NotesOrgApi,
} from "./mock/notesOrg";
import { createNotesImpl, type NotesApi } from "./mock/notes";
import { createAttachmentsImpl, type AttachmentsApi } from "./mock/attachments";
import { createSitesImpl, releaseSiteBinding, withBoundNote, type SitesApi } from "./mock/sites";
import { createSystemImpl, type SystemApi } from "./mock/system";
import { createAuthImpl, type AuthApi } from "./mock/auth";
import { createIdempotencyImpl, type IdempotencyApi } from "./mock/idempotency";

/** 演示模式的幂等记录：scope|opId -> 记录（模块级共享，见 mock/idempotency.ts） */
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

// 阶段三收尾：文件夹 / 标签 / 关联 / 版本状态搬到了 ./mock/notesOrg.ts。
// 这里只留一份状态对象：createNote / updateNote 要给正文里的 #标签 建关联，
// validateMockParent 要查文件夹树 —— 两者都通过这份引用看到同一份内存数据。
// 与 mockNotes 一样刷新即重置（演示模式没有服务端）。
const notesOrgState = createNotesOrgState();

// 本地没有服务端审计流水，这里保持空列表（接口形状与真实实现一致）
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
            const folder = notesOrgState.folders.find(f => f.id === id);
            // ⚠️ 不能写 `folder?.parent_id ?? undefined` —— 那会把「存在但它是根」
            //    （parent_id 是 null）也变成 undefined，于是把根下的文件夹判成不存在。
            return folder ? (folder.parent_id ?? null) : undefined;
        },
        // mock 没有账号概念，父级不存在的说法不带「不属于当前账号」
        notFoundMessage: "目标文件夹不存在",
    });
}

// 正文 #标签 的同步已随标签状态一起搬进 ./mock/notesOrg.ts 的
// syncNotesOrgInlineTags(noteOrgState, note)；createNote / updateNote 调它。

// 各域的方法签名在这里合并回类上（interface 与 class 同名会声明合并）。
// 与 client.ts 同一个范式：实现对象在 ./mock/*.ts，Object.assign 混回原型，
// 签名靠 `typeof 实现对象` 补回类上 —— 漏搬的方法会立刻报错。
// interface 没有自有成员，eslint 的声明合并规则会报；这与 client.ts 的多域合并
// 是同一件事，显式关掉并写明理由。
/* eslint-disable @typescript-eslint/no-unsafe-declaration-merging */
export interface MockNavigationClient
    extends RecycleApi,
        OpsApi,
        StubApi,
        NotesOrgApi,
        NotesApi,
        AttachmentsApi,
        SitesApi,
        SystemApi,
        AuthApi,
        IdempotencyApi {}

export class MockNavigationClient {
    /* eslint-enable @typescript-eslint/no-unsafe-declaration-merging */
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
        // 各域方法体在 ./mock/*.ts，这里把方法混回原型。
        //
        // ⚠️ 必须在构造函数里混，**不能放到模块顶层**：顶层 Object.assign 是副作用，
        // 生产构建就无法把整个演示客户端 tree-shake 掉 —— 实测首屏 index 从 252 KB
        // 涨到 286 KB（+34 KB），直接顶破预算。放在构造函数里，类被摇掉时
        // 这些工厂调用也一起消失；保留时每次实例化重复 assign 也是幂等的。
        // 逐个 assign 而不是一次 Object.assign(原型, a, b, c...)：后者重载只到三个源。
        for (const mixin of [
            createRecycleImpl({ groups: mockGroups, sites: mockSites, bin: mockRecycleBin }),
            createOpsImpl({
                auditLog: mockAuditLog,
                groups: mockGroups,
                sites: mockSites,
                notes: mockNotes,
                attachments: mockAttachments,
            }),
            createStubImpl(),
            createNotesOrgImpl({
                state: notesOrgState,
                notes: mockNotes,
                validateParent: validateMockParent,
                // 版本恢复写回笔记走已混入原型的 notes 域方法
                updateNote: (id, patch) => this.updateNote(id, patch),
            }),
            createNotesImpl({
                notes: mockNotes,
                groups: mockGroups,
                nextRecycleId: () => mockRecycleSeq++,
                validateParent: validateMockParent,
                syncInlineTags: note => syncNotesOrgInlineTags(notesOrgState, note),
                pushRevision: (id, title, content) => this.pushRevision(id, title, content),
                releaseSiteBinding: (siteId, keepNoteId) =>
                    releaseSiteBinding(mockNotes, siteId, keepNoteId),
            }),
            createAttachmentsImpl({ attachments: mockAttachments, notes: mockNotes }),
            createSitesImpl({
                groups: mockGroups,
                sites: mockSites,
                notes: mockNotes,
                bin: mockRecycleBin,
                nextRecycleId: () => mockRecycleSeq++,
            }),
            createSystemImpl({ configs: mockConfigs, groups: mockGroups, sites: mockSites }),
            createAuthImpl({
                setToken: token => this.setToken(token),
                clearToken: () => this.clearToken(),
                isLoggedIn: () => this.isLoggedIn(),
            }),
            createIdempotencyImpl({ store: mockIdempotency }),
        ]) {
            Object.assign(MockNavigationClient.prototype, mixin);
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

    // 首屏 / 刷新：与真实客户端保持一致，一次返回全部数据
    async bootstrap(): Promise<BootstrapData> {
        await new Promise(resolve => setTimeout(resolve, 200));
        return {
            groups: [...mockGroups],
            // 与真机 bootstrap 对齐：站点带着 note_id / note_title 回来
            // （否则绑定后演示模式要刷新一次才看得到，真机不会这样）
            sites: mockSites.map(site => withBoundNote(mockNotes, site)),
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
}
