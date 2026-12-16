// src/components/navigationCenter/model.ts
// 导航页「设置」中心的**条目注册表**：分组、id、名称、说明、图标、可见性。
//
// 为什么单独一个文件、且刻意不带 JSX（.ts 而不是 .tsx）：
//   · 注册表是**数据**，渲染在 NavigationCenterDialog 里做。两边分开之后，
//     权限过滤（谁能看到哪几项）就成了这里的一个纯函数，能单独测，
//     不必先挂出一棵 React 树；
//   · 不带 JSX 的模块不会被打包器当成组件块，将来「按 id 懒加载面板」的
//     边界也干净 —— 注册表本身永远进不了面板块。
//
// 信息架构（2026-10-31 A+B 方案用户确认）：
//   数据与活动（统计 / 数据与维护 / 站点整理 / 备份与恢复 / 审计日志）
//   外观与工具（外观与搜索 / AI 设置）
//   个人与支持（账号与安全 / 快捷键与操作帮助）
// 2026-12-16 P2：密码保险库是「工具」不是设置，移出中心回到顶栏入口；
// 站点整理台从「中心里再套弹窗」改为中心内面板「站点整理」（数据与活动）。
//   底部危险区（退出登录 —— 不做导航项，固定在左栏底部、隔分隔线、error 色）
// 原「数据安全」在 2026-12-13 按用户定案拆开：本项只留备份与恢复，
// 回收站/保留迁入「数据与维护」，「高级」此前已拆散（CSS→外观，
// 版本升级→数据与维护）：11 条收敛到 9 条，每个分组重新只讲一个主题。
// 原来的「帮助」「会话」两个单条分组删掉：一个分组只装一项，等于多一层目录。
import type SvgIcon from "@mui/material/SvgIcon";
import InsightsIcon from "@mui/icons-material/Insights";
import SettingsBackupRestoreIcon from "@mui/icons-material/SettingsBackupRestore";
import HistoryIcon from "@mui/icons-material/History";
import PaletteIcon from "@mui/icons-material/Palette";
import StorageIcon from "@mui/icons-material/Storage";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import ManageAccountsIcon from "@mui/icons-material/ManageAccounts";
import KeyboardIcon from "@mui/icons-material/Keyboard";
import LogoutIcon from "@mui/icons-material/Logout";

/** 图标组件的类型：与 @mui/icons-material 的 SvgIconComponent 同一个东西 */
export type NavCenterIcon = typeof SvgIcon;

/** 面板 id。它同时是面板懒加载的分发键，改名要连 panels 一起改 */
export type NavCenterId =
    | "stats"
    | "backup"
    | "audit"
    | "config-appearance"
    | "config-data"
    | "ai"
    | "hygiene"
    | "account"
    | "shortcuts"
    | "logout";

/**
 * 谁能看到这一项。
 *   always —— 跟登录无关（统计对所有人可见；全站设置 / AI 设置 / 站点整理也一直是这个入口）
 *   authed —— 仅登录态（账号与安全、退出登录）
 *   owner  —— 仅站点所有者（审计日志；后端同样会挡，这里只是别让人白点一次）
 */
export type NavCenterAudience = "always" | "authed" | "owner";

/** 面板内一枚页签的可搜索元数据（见 NavCenterItem.tabs） */
export interface NavPanelTab {
    index: number;
    label: string;
    keywords?: string[];
}

export interface NavCenterItem {
    id: NavCenterId;
    /** 左栏条目与右栏标题共用这个名字 —— 用户点完要能看到「我到了哪儿」 */
    label: string;
    /** 右栏标题下那句一行说明 */
    description: string;
    /**
     * 过滤用的别名（可搜索词）。左栏过滤框同时匹配 label / keywords / description ——
     * description 已经覆盖了大部分同义词（「主色」「圆角」「CSS」都在外观与搜索的
     * 说明里），这里只补说明里**没有**、但人一定会拿来找它的词。
     * 不写 = 只按「名称 + 一行说明」搜。
     */
    keywords?: string[];
    /**
     * 面板内页签元数据（2026-12-13）：左栏搜索命中页签名/别名时，
     * 打开面板的同时直接落到那个页签 —— 搜「壁纸」不该还要再点一次「视觉」。
     * 只有真有页签的面板才写；没有 = 点开落默认页签。
     */
    tabs?: NavPanelTab[];
    icon: NavCenterIcon;
    audience: NavCenterAudience;
}

export interface NavCenterGroup {
    id: string;
    title: string;
    items: NavCenterItem[];
}

/** 左栏的三个分组（顺序即显示顺序） */
export const NAV_CENTER_GROUPS: NavCenterGroup[] = [
    {
        id: "data",
        title: "数据与活动",
        items: [
            {
                id: "stats",
                label: "统计",
                description: "访问统计与运营看板：哪些网站常被点开、什么时候最活跃。",
                // 「访问 / 看板 / 活跃」说明里都有了，这里只补说明里没有的几种叫法
                keywords: ["排行", "趋势", "热度"],
                tabs: [
                    { index: 0, label: "访问统计", keywords: ["点击", "活跃"] },
                    { index: 1, label: "运营看板", keywords: ["RUM", "LCP", "INP", "性能", "真实用户"] },
                ],
                icon: InsightsIcon,
                audience: "always",
            },
            {
                id: "config-data",
                label: "数据与维护",
                description: "回收站与数据保留、版本升级、离线缓存与跨设备同步。",
                // 失效链接检测 2026-12-16 迁到「站点整理」，这里只留数据维护相关词
                keywords: ["更新", "存储", "清理"],
                tabs: [
                    { index: 0, label: "清理", keywords: ["回收站", "保留", "沉睡", "天数"] },
                    { index: 1, label: "升级", keywords: ["版本", "升级", "更新"] },
                    { index: 2, label: "离线同步", keywords: ["离线", "缓存", "同步", "星标", "白名单"] },
                ],
                icon: StorageIcon,
                audience: "always",
            },
            {
                // 2026-12-16 P2：站点整理台从「中心里再套弹窗」搬进中心成为独立面板
                // （从「数据与维护 → 检测」的「站点整理」按钮或左栏直接进）。
                id: "hygiene",
                label: "站点整理",
                description: "失效链接、重复站点与整理建议，集中处理。",
                keywords: ["死链", "失效", "检测", "重测", "重复", "整理建议", "清理"],
                // 2026-12-16：失效链接检测迁到这里（结果在失效页签），页签可搜直达
                tabs: [
                    { index: 0, label: "失效链接", keywords: ["死链", "失效", "检测", "重测", "404"] },
                    { index: 1, label: "重复站点", keywords: ["重复", "合并"] },
                    { index: 2, label: "整理建议", keywords: ["建议", "缺描述", "缺图标"] },
                ],
                icon: AutoFixHighIcon,
                audience: "always",
            },
            // 2026-12-13 用户定案：本项更名「备份与恢复」，只讲怎么不丢；
            // 回收站与保留策略已迁「数据与维护」（清理一侧，且那里有保存按钮）。
            {
                id: "backup",
                // 2026-12-13（用户定）：本屏只留「备份与恢复」；回收站与保留策略迁到
                // 「数据与维护」，id 保持 backup 以免深链与测试定位失效。
                label: "备份与恢复",
                // 2026-12-13（二次定）：描述行曾整行删掉造成「别的屏有、这屏没有」
                // 的不齐；改回一句不重复标题的短说明，与其他面板保持一致。
                description: "本地文件与 WebDAV 备份、恢复与导入预览。",
                keywords: ["还原", "导入", "导出", "WebDAV", "快照", "本地备份", "恢复预览"],
                tabs: [
                    { index: 0, label: "备份", keywords: ["导出", "下载", "定时"] },
                    { index: 1, label: "恢复 / 导入", keywords: ["还原", "覆盖", "导入"] },
                ],
                icon: SettingsBackupRestoreIcon,
                audience: "always",
            },
            {
                id: "audit",
                label: "审计日志",
                description: "谁在什么时候改了什么。仅站点所有者可见。",
                keywords: ["记录", "历史", "操作"],
                icon: HistoryIcon,
                audience: "owner",
            },
        ],
    },
    {
        id: "system",
        title: "外观与工具",
        items: [
            // 全站设置原是一个面板内三张 Tab（外观与搜索 / 数据 / 高级），
            // 2026-10-31（B1）摊平：外观与搜索 / 数据与维护进左栏，
            // 「高级」拆散吸收（CSS → 外观与搜索，版本升级 → 数据与维护）。
            // 两条共用同一个懒加载 chunk（见 panels/ConfigPanel.tsx）。
            {
                id: "config-appearance",
                label: "外观与搜索",
                description: "站点名称、主色、圆角字号、背景壁纸、自定义 CSS、图标与拼音搜索。",
                // 「主色 / 字号 / 壁纸 / CSS / 图标」说明里已有；补主题向的词
                keywords: ["主题", "深色", "暗色", "颜色", "字体"],
                tabs: [
                    { index: 0, label: "基础", keywords: ["标题", "名称", "站点名"] },
                    { index: 1, label: "视觉", keywords: ["壁纸", "毛玻璃", "蒙版", "清爽模式", "圆角", "字号", "主色"] },
                    { index: 2, label: "搜索与高级", keywords: ["CSS", "拼音", "样式", "图标", "缩略图", "iconApi"] },
                ],
                icon: PaletteIcon,
                audience: "always",
            },
            {
                id: "ai",
                label: "AI 设置",
                description: "模型服务与凭据配置，配好才能用智能补全与语义搜索。",
                keywords: ["密钥", "API", "Key"],
                icon: AutoAwesomeIcon,
                audience: "always",
            },
        ],
    },
    {
        id: "personal",
        title: "个人与支持",
        items: [
            {
                id: "account",
                label: "账号与安全",
                description: "账号密码、恢复密钥、登录设备与注销账号。",
                // 「登录 / 设备 / 注销」说明里已有；补会话与改密码
                keywords: ["会话", "修改密码"],
                tabs: [
                    { index: 0, label: "账号信息", keywords: ["密码", "注册", "会话"] },
                    { index: 1, label: "密码健康", keywords: ["强度", "弱密码", "重复", "体检"] },
                    { index: 2, label: "管理", keywords: ["邀请码", "邀请", "沉睡", "治理", "账号清单", "扫描"] },
                ],
                icon: ManageAccountsIcon,
                audience: "authed",
            },
            {
                id: "shortcuts",
                label: "快捷键与操作帮助",
                description: "键盘快捷键一览，以及把本页安装到桌面。",
                keywords: ["热键", "PWA"],
                icon: KeyboardIcon,
                audience: "always",
            },
        ],
    },
];

/**
 * 底部危险区：退出登录。
 *
 * 它**不是导航项** —— 点了不会打开一个面板，而是直接二次确认后执行。
 * 之所以沉在左栏最底部、隔一条分隔线、用 error 色，是因为它和上面那些
 * 「改一改设置」的动作性质完全不同：它是「离开当前状态」。
 */
export const NAV_CENTER_DANGER: NavCenterItem[] = [
    {
        id: "logout",
        label: "退出登录",
        description: "结束当前登录会话。",
        icon: LogoutIcon,
        audience: "authed",
    },
];

/** 有右栏面板的 id：退出登录不是导航项，没有面板 */
export type NavCenterPanelId = Exclude<NavCenterId, "logout">;

/**
 * 左栏过滤用的全文本：名称 + 别名 + 一行说明。纯拼接，规矩写在一处，好让守卫盯得住。
 *
 * 为什么抽出来：这三段拼成的那串字符串是左栏过滤**唯一的**搜索面
 * （`filterNavGroups` 只做 `includes`），但它原来是散在
 * NavigationCenterDialog 的 JSX 里一行内联的数组拼 join —— 拼错、漏掉一段、
 * 或者误以为「说明不参与过滤」，编译和类型都看不出来，只有人打字搜不到才发现。
 * 抽成纯函数之后，tests/settingsNavFilter.test.ts 能拿**真实注册表**去断言
 * 「说明也参与过滤」「别名 + 大小写不敏感」这些行为。
 */
export function navSearchText(item: NavCenterItem): string {
    return [item.label, ...(item.keywords ?? []), item.description].join(" ");
}

/**
 * 有页签的面板：页签选择持久化的 sessionStorage 键。
 *
 * 键跟着**面板 id** 而不是组件走：一个面板换实现（如 ConfigPanelBody 内部
 * 再拆组件）不该换键，否则用户上次停的页签会「失忆」一次。
 */
export const NAV_TAB_STORAGE_KEY: Partial<Record<NavCenterPanelId, string>> = {
    stats: "navihive:tab:stats",
    "config-appearance": "navihive:tab:config-appearance",
    "config-data": "navihive:tab:config-data",
    hygiene: "navihive:tab:hygiene",
    backup: "navihive:tab:backup",
    account: "navihive:tab:account",
};

/**
 * 按搜索词找一个面板的页签：页签名或别名包含关键词即命中，返回第一个命中项。
 *
 * 只做 `includes`，与左栏过滤同一种匹配语义；不反向包含（关键词比别名还长
 * 的场景不存在，反向会把「板」这种单字匹配到「运营看板」——那是面板级的事）。
 * 没写 tabs 的面板、空关键词都返回 null：调用方落默认页签。
 */
export function findTabBySearch(item: NavCenterItem, keyword: string): NavPanelTab | null {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return null;
    for (const tab of item.tabs ?? []) {
        const text = [tab.label, ...(tab.keywords ?? [])].join(" ").toLowerCase();
        if (text.includes(kw)) return tab;
    }
    return null;
}

/** 按 id 取条目（左栏分组与底部危险区都查） */
export function findNavItem(id: NavCenterId): NavCenterItem | undefined {
    for (const group of NAV_CENTER_GROUPS) {
        const hit = group.items.find(item => item.id === id);
        if (hit) return hit;
    }
    return NAV_CENTER_DANGER.find(item => item.id === id);
}

export interface NavCenterVisibility {
    isAuthenticated: boolean;
    isSiteOwner: boolean;
}

function visible(item: NavCenterItem, ctx: NavCenterVisibility): boolean {
    if (item.audience === "owner") return ctx.isSiteOwner;
    if (item.audience === "authed") return ctx.isAuthenticated;
    return true;
}

/** 过滤后的分组（空分组整组不出现，不留一个光秃秃的小标题） */
export function visibleNavGroups(ctx: NavCenterVisibility): NavCenterGroup[] {
    return NAV_CENTER_GROUPS.map(group => ({
        ...group,
        items: group.items.filter(item => visible(item, ctx)),
    })).filter(group => group.items.length > 0);
}

/** 过滤后的危险区条目（未登录时一条都没有） */
export function visibleNavDanger(ctx: NavCenterVisibility): NavCenterItem[] {
    return NAV_CENTER_DANGER.filter(item => visible(item, ctx));
}

/** 所有当前可见的导航项 id，按显示顺序（不含底部危险区） */
export function visibleNavIds(ctx: NavCenterVisibility): NavCenterPanelId[] {
    return visibleNavGroups(ctx)
        .flatMap(group => group.items)
        .map(item => item.id)
        // logout 只住在底部危险区，不会出现在分组里 —— 这个 filter 只是让类型
        // 说清「分组里的 id 一定有面板」，不是在运行期兜底
        .filter((id): id is NavCenterPanelId => id !== "logout");
}

/**
 * 把当前选中项校正成一个**真的可见**的 id。
 *
 * 为什么需要它：登录后打开中心、再退出登录（或切换账号），上一个选中项
 * 可能已经不可见 —— 不校正的话右栏会留一个空面板，用户以为弹窗坏了。
 * 回退到第一个可见项（= 左栏第一项）是最不意外的选择。
 */
export function resolveNavActiveId(
    activeId: NavCenterPanelId,
    ctx: NavCenterVisibility
): NavCenterPanelId {
    const ids = visibleNavIds(ctx);
    if (ids.includes(activeId)) return activeId;
    return ids[0] ?? "stats";
}
