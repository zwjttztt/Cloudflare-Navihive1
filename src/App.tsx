import { reportError } from "./utils/errorReporter";
import {
    useState,
    useEffect,
    useMemo,
    useRef,
    useCallback,
    lazy,
} from "react";
import { NavigationClient } from "./API/client";
import { MockNavigationClient } from "./API/mock";
import type { BootstrapData, Site } from "./API/http";
import { GroupWithSites } from "./types";
import { AppConfigProvider } from "./context/AppConfigContext";
import { NotifyContext } from "./context/NotifyContext";
import { setClipChipNotice } from "./utils/clipChipNotice";
import { useUIPrefs, RADIUS_PX } from "./context/uiPrefsStore";
import GroupNavRail from "./components/GroupNavRail";
// 历史决策说明见 docs/app-design-notes.md#app-note-1
import AppOverlays from "./components/app/AppOverlays";
import { useOfflineBannerVisible } from "./hooks/useOfflineBannerVisible";
import { useAppIdlePrefetch } from "./hooks/useAppIdlePrefetch";
import { useAppAuthFailure } from "./hooks/useAppAuthFailure";
import { useAppBootEffects } from "./hooks/useAppBootEffects";
import { useAppNavShortcuts } from "./hooks/useAppNavShortcuts";
import { usePinyinReady } from "./hooks/usePinyinReady";
// 二次确认走按需入口：它只在用户点了删除之后才出现，不该占首屏
import ConfirmDialog from "./components/ConfirmDialogGate";
// 浮层挂载点：纯渲染的 JSX，从 App 的渲染树里抽出来
// （背景装饰层已随 AppOverlays 一起搬走，见上面那条 import）
import OverlayHost from "./components/OverlayHost";
import FirstRunGuide from "./components/FirstRunGuide";
import BuildBadge from "./components/BuildBadge";
import { useDocumentEffects } from "./hooks/useDocumentEffects";
import { useConfigController } from "./hooks/useConfigController";
import { useSiteSettings } from "./hooks/useSiteSettings";
import { useCollapseController } from "./hooks/useCollapseController";
import { useSiteSearch } from "./hooks/useSiteSearch";
import { useAccountSession } from "./hooks/useAccountSession";
import { usePwaInstall } from "./hooks/usePwaInstall";
import { useHistoryStack } from "./hooks/useHistoryStack";
import { useNotify } from "./hooks/useNotify";
import { useNewSiteAiAssist } from "./hooks/useNewSiteAiAssist";
import { useSites } from "./hooks/useSites";
import { useSiteSync } from "./hooks/useSiteSync";
import { useMultiSelect } from "./hooks/useMultiSelect";
import { useBulkActions } from "./hooks/useBulkActions";
import { useBulkMaintenanceRunner } from "./hooks/useBulkMaintenanceRunner";
import { useReducedMotionHint } from "./hooks/useReducedMotionHint";
import { useOfflineSyncEffects } from "./hooks/useOfflineSyncEffects";
import { useAddBookmarklet } from "./hooks/useAddBookmarklet";
import { useFirstRunGuideState } from "./hooks/useFirstRunGuideState";
import { useTagOpsActions } from "./hooks/useTagOpsActions";
import { useAiDomain } from "./hooks/useAiDomain";
import { AiContext } from "./context/AiContext";
import { useAppDialogs } from "./hooks/useAppDialogs";
import { useThemeController } from "./hooks/useThemeController";
import { useOverlayScrollLock } from "./hooks/useOverlayScrollLock";
import { useSortController } from "./hooks/useSortController";
import { useSiteCreator } from "./hooks/useSiteCreator";
import { useBookmarkImport } from "./hooks/useBookmarkImport";
import { useSiteActions } from "./hooks/useSiteActions";
import { useGroupActions } from "./hooks/useGroupActions";
import { useUndoRedo } from "./hooks/useUndoRedo";
import { useCronErrorNotice } from "./hooks/useCronErrorNotice";
import { useImportPreviewBridge } from "./hooks/useImportPreviewBridge";
import { usePrefSync } from "./hooks/usePrefSync";
import { useViewportUi } from "./hooks/useViewportUi";
import {
    useGroupAccent,
    useGroupAnchorNav,
    useGroupReveal,
    useLinkCheck,
} from "./hooks/useNavSceneEffects";
import {
    wrapMutations,
    setAccountUid,
    type MutationApi,
} from "./API/offlineQueue";
import { advancedHint } from "./utils/advancedSearch";
import { backgroundMaskOpacity as backgroundMaskOpacityFromSlider } from "./utils/backgroundMask";
import { brandTitle } from "./brand";
import {
    SortMode,
    headerSearchSlotSx,
} from "./constants";
import HeaderSearchBox from "./components/HeaderSearchBox";
import HeaderActionsSlot from "./components/HeaderActionsSlot";
import LoginScreen from "./components/LoginScreen";
import SearchStatusLine from "./components/SearchStatusLine";
import SearchFacets from "./components/SearchFacets";
import DisplayControls from "./components/DisplayControls";
import HeaderGroupsButton from "./components/HeaderGroupsButton";
// 新增卡片 / 新建分组：点「新增」才用得到，懒加载。
// ⚠️ 注意 OverlayHost 里那五个（命令面板 / 书签导入 / 标签管理 / 两个 AI 弹窗）也走 lazy，
//    但它们写在 OverlayHost 里 —— 别只在这里数 lazy( 的个数，得看每个组件的 import 语句本身。
const AddSiteDialog = lazy(() => import("./components/AddSiteDialog"));
const ImportPreviewDialog = lazy(() => import("./components/ImportPreviewDialog"));
const EditGroupDialog = lazy(() => import("./components/EditGroupDialog"));
// 账号管理（改账号密码 / 恢复密钥 / 邀请码 / 登录设备 / 注销）：从「设置」进入，懒加载
const AccountDialog = lazy(() => import("./components/AccountDialog"));
// 注销确认弹窗只有点「注销当前账号」才会用到，懒加载省首屏体积。
// ⚠️ 只给普通账号：站点所有者不渲染这个入口（后端也拒 owner），见下面 onDeleteAccount。
const DeleteAccountDialog = lazy(() => import("./components/DeleteAccountDialog"));
// 历史决策说明见 docs/app-design-notes.md#app-note-2
const NavCenterDialogBundle = lazy(() => import("./components/NavCenterDialogBundle"));
const VaultDialog = lazy(() => import("./components/VaultDialog"));
// 记事本：独立页面（参考 inkstone 的工作区布局）。懒加载。
/** 记事本整块（hook + 视图）懒加载：打开之前一行代码都不进首屏 */
const NotesOverlay = lazy(() => import("./components/NotesOverlay"));
import type { NavCenterPanelId } from "./components/navigationCenter/model";
// 「设置」中心的入参对象在这里显式标注类型（见 return 上方那段 navCenterArgs）：
// 只在类型位置上用到，编译后被擦掉，不会把中心那块代码拽回首屏包。
import type { NavCenterDialogArgsForBundle } from "./components/navCenterDialogProps";
// App ↔ 记事本之间的两座桥（站点侧 / 笔记侧）：整块在 components/app/notesBridges.ts
import { createNotesBridge } from "./components/app/notesBridges";
import { useNotesDomain } from "./hooks/useNotesDomain";
// bootstrap 里「分组」之外的落地（配置 / 链接健康 / 星标标签合并）：整块在 components/app
import { applyBootstrapExtras } from "./components/app/applyBootstrapExtras";
import HeaderClock from "./components/HeaderClock";
import SiteListHeader from "./components/SiteListHeader";
import {
    switchAccountBoundary,
} from "./utils/sessionBoundary";
import { LINK_HEALTH_SYNC_CONFIG } from "./appDefaults";
import { setUndoAccountUid } from "./utils/undoPersist";
import SiteListBody from "./components/SiteListBody";
// 加载失败面板：**必须静态引入**，不能 lazy —— 它出现的场合恰恰是「请求没成功」，
// 这时候再去下载一个 chunk，等于让错误提示也跟着转圈（而且那个 chunk 一样可能下不来）。
// 体积上它很便宜：一个容器 + 两行字 + 一个按钮，纯 DOM + 共用的面板样式
// （见 components/panelStyles.ts），不吃额外的 MUI 组件。
import SiteListErrorState from "./components/SiteListErrorState";
// 标签筛选栏只在「有用过的标签 / 检出失效链接 / 正在按星标筛」时才出现，
// 首屏绝大多数时候渲染它也是白占体积 —— 走 lazy，块按需下载。
const TagBar = lazy(() => import("./components/TagBar"));
// 超宽屏右侧辅助栏：只在 ≥1920 挂载，懒块避免首屏预算被它吃掉。
const NavAuxRail = lazy(() => import("./components/NavAuxRail"));
// 历史决策说明见 docs/app-design-notes.md#app-note-3
import "./App.css";
import {
    KeyboardSensor,
    PointerSensor,
    TouchSensor,
    useSensor,
    useSensors,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
// Material UI 导入
import { Container, Box, ThemeProvider, CssBaseline, useMediaQuery } from "@mui/material";
// 历史决策说明见 docs/app-design-notes.md#app-note-4
import SiteListSkeleton from "./components/SiteListSkeleton";
import ChunkBoundary from "./components/ChunkBoundary";
// 记事本加载骨架：做成**懒块**（动态 import），不写进 index.html 的 preload，
// 因此不计入首屏预算（那条 5% 余量红线盯的是首屏字节，骨架只在打开记事本时才按需下载）。
// 由 ChunkBoundary 的 loadingFallback 引用——见 ChunkBoundary 头注。
const NotesLoadingFallback = lazy(() => import("./components/NotesLoadingFallback"));
// ⚠️ 模块级**稳定元素**：原来写成 `loadingFallback={<NotesLoadingFallback />}`，
// 每次 App 重渲染都会新建一个 React element，Suspense 的 fallback 因而每次都换，
// 重新挂起时那层 zIndex:2000 的纯白骨架就会在笔记界面上重新闪一次（用户实测的
// 「下半部一整块方形白块」之一）。提成常量后 fallback 引用不变，只在懒块真正
// 首次挂起时出现一次。创建 element 不会触发那个 lazy chunk 的下载（渲染才下载）。
const NOTES_LOADING_FALLBACK = <NotesLoadingFallback />;
// 局部渲染兜底：拦在「站点列表 / 登录页」这一层，别让一张卡片崩了整页变成错误页
// （见 components/RenderBoundary.tsx 头注）。刻意不用 ChunkBoundary：它的文案是给
// 「chunk 没下载下来」写的，对渲染期异常是误导。
import RenderBoundary from "./components/RenderBoundary";
// 顶部提示条 / 读屏播报区 / 429 限流条都在 components/app/AppOverlays.tsx 里挂载：
// 提示条懒加载 + 有提示才挂（Snackbar 那套不进首屏关键路径，见
// docs/site-audit-2026-10-15.md P1），播报区与限流条则常驻 —— 理由写在那边的挂载点上。
const ShortcutsDialog = lazy(() => import("./components/ShortcutsDialog"));

// 根据环境选择使用真实API还是模拟API
const isDevEnvironment = import.meta.env.DEV;
const useRealApi = import.meta.env.VITE_USE_REAL_API === "true";

const api =
    isDevEnvironment && !useRealApi
        ? new MockNavigationClient()
        : new NavigationClient(isDevEnvironment ? "http://localhost:8788/api" : "/api");

// 离线写入队列：给所有 mutation 方法包一层。离线 / 网络失败时把操作存本地，
// 恢复连接后由下面的 online 监听自动重放。模块级只跑一次。
wrapMutations(api as unknown as MutationApi);

// 默认值与配置键名都搬到了 ./appDefaults，这里只 import —— 见那个文件的注释。

// ---- 顶部工具栏的统一尺寸 ----
// 之前搜索框（40px）比按钮（32px）高一截，一行里高矮不齐；现在统一成一个高度、一个圆角。
// 主题模式（ThemeMode）定义在 ThemeToggle 里，这里直接引用，避免两处联合类型各写一份。

// dnd-kit 的 sensor options 必须是**模块级常量**。
// 之前它们写成内联对象字面量，每次渲染都新建一份 —— options 变 → sensors 变 →
// 下游 memo 组件的 props 浅比较永远失败，看起来「数据没动」却整列表重渲染。
// 引用稳定性是 memo 生效的前提，和激活阈值本身是多少无关。
// （PointerSensor 的 distance: 5 是提高激活阈值，避免点击链接/按钮时误触发拖拽。）
const POINTER_SENSOR_OPTS = { activationConstraint: { distance: 5 } };
const TOUCH_SENSOR_OPTS = { activationConstraint: { delay: 100, tolerance: 3 } };
const KEYBOARD_SENSOR_OPTS = { coordinateGetter: sortableKeyboardCoordinates };

function App() {

    // 方案 D：≥1480 才显示右侧辅助栏；<1480 完全保持原布局。
    // （v39.9.0 原设计是 ≥1920，v39.9.1 因「1920 屏 + 125% 缩放」CSS 视口只有 1536
    // 永远不触发，下移到 1480 —— 见 CHANGELOG v39.9.1 那节，别按这行注释改回 1920。）
    const wideViewport = useMediaQuery("(min-width:1480px)");

    // 认证失败收口 / bootstrap 身份标记（阶段 1 抽出，调用点保持在 useSites 之前）
    const {
        isAuthRequired,
        setIsAuthRequired,
        isAuthenticated,
        setIsAuthenticatedTracked,
        identityFromBootstrapRef,
        recoveryFromBootstrapRef,
        handleAuthFailure,
    } = useAppAuthFailure(api);

    // 只读数据层切片：分组 / 加载中 / 错误状态与 bootstrap 落地逻辑已抽到 useSites，
    // 配置落地 + 偏好 / 链接健康合并等需要其它 App 层状态的步骤交还给 onRemoteExtras。
    // 用解构保持原局部变量名不变，下面几十处引用无需改动。
    const {
        groups,
        setGroups,
        loading,
        error,
        fetchData,
        upsertSiteLocally,
        upsertSitesLocally,
        removeSiteLocally,
        removeSitesLocally,
    } = useSites({
        api,
        onRemoteExtras: applyRemoteExtras,
        onError: (msg) => handleError(msg),
        // 与 401 广播走同一个处置口（见下面 handleAuthFailure）：两条路各自调一遍，
        // 但它是幂等的，重复进入只会命中第一行的 return。
        onAuthFail: handleAuthFailure,
    });

    const siteCount = useMemo(
        () => groups.reduce((n, group) => n + group.sites.length, 0),
        [groups]
    );

    /**
     * 错误面板上的「重试」：重新走一次 bootstrap。
     *
     * 不传 silent —— 重试就该把骨架屏举起来，让用户看到「在取」；
     * 成功时 useSites 会顺手把 error 清掉，面板自己退场。
     */
    const handleRetryLoad = () => {
        void fetchData();
    };

    // bootstrap 里「分组」之外的落地：配置、链接健康、星标 / 标签跨端合并。
    // 合并那 50 行整段在 components/app/applyBootstrapExtras.ts（2026-11 D6）——
    // 摆在一堆 hook 调用中间没人读得下去。这里只剩「身份 / 恢复密钥」两步
    // （要写 useAccountSession 的 state 与两个 ref，属于账号域的私有约定）与依赖清单。
    //
    // ⚠️ 仍然必须是**函数声明**（会被提升）：上面 useSites 调用时就要引用它，而依赖里
    //    的 applyConfigs / setDeadLinks 等在更后面才定义 —— 靠「调用时才取值」躲开 TDZ。
    function applyRemoteExtras(data: BootstrapData) {
        // ?full=1 把「我是谁」与「恢复密钥配没配」一起带回来了（见 worker/routes/data.ts）。
        // 落地之后启动就少两次并发请求；老服务端不带这两个字段，下面那两个 ref 保持 false，
        // useAccountSession 会照原样各问一次 —— 前后端不必同时上线。
        // 只有**真的带回来了**才算数：字段是可选的，缺了就不能阻止后面的兜底请求。
        if (data.me) {
            identityFromBootstrapRef.current = true;
            setCurrentUser(data.me);
            switchAccount(data.me.id ?? null);
        }
        if (data.recovery) {
            recoveryFromBootstrapRef.current = true;
            setRecoveryConfigured(data.recovery.configured === true);
        }
        applyBootstrapExtras(data, {
            applyConfigs,
            setDeadLinks,
            mergeRemotePrefs,
            mergeRemoteVisits,
        });
    }

    // 用 ref 镜像最新的 groups：事件回调可以保持稳定引用（配合 memo 减少无谓重渲染）
    const groupsRef = useRef<GroupWithSites[]>([]);
    // 「折叠状态复位」的入口：折叠表声明在文件很后面（要读 collapsedIds 的初值），
    // 而退出 / 换账号的逻辑在前面 —— 用 ref 传一个稳定的调用入口，避免提前引用
    const resetCollapsedRef = useRef<() => void>(() => {});

    useEffect(() => {
        groupsRef.current = groups;
    }, [groups]);




    // 首运行向导：登录后库里一个分组都没有时弹一次。状态与三个回调搬进
    // hooks/useFirstRunGuideState.ts（2026-12）；调用点放在 useSiteCreator 之后
    // （handleOpenAddGroup / setBookmarkOpen 到那里才解构出来，放前面会 TDZ）。
    useAppIdlePrefetch(isAuthenticated);
    // 配置域：设置弹窗 / 管理员凭据 / WebDAV 备份配置的整套状态，
    // 搬到了 hooks/useConfigController（写逻辑在 useSiteSettings）。
    // 解构出来的变量名与抽取前完全一致，下面几百行引用无需改动。
    // ⚠️ accent 之所以留在这一簇里，是因为 useThemeController 紧接着就要读它 ——
    //    主题 hook 的调用点比 useSiteSettings 靠前得多，挪走就引用不到了。
    const {
        configs, setConfigs, tempConfigs,
        setTempConfigs, openAccount, setOpenAccount,
        savingAuth, setSavingAuth, savingConfig,
        setSavingConfig, setAccentPreview, accent,
        webdavConfig, setWebdavConfig, authUsername,
        setAuthUsername, authCurrentPassword, setAuthCurrentPassword,
        authNewPassword, setAuthNewPassword, applyConfigs,
    } = useConfigController();

    // 创建Material UI主题（放在 configs 之后，才能读到自定义主色）
    const { themeMode, setThemeMode, darkMode, toggleTheme, theme } = useThemeController(accent);

    // 全站弹层背景滚动锁：observer 跟随 App 生命周期常驻，统一管理所有弹层的 html
    // overflow 锁定 / 还原（避免背景在任意弹层打开时还能被滚轮滚动）。
    useOverlayScrollLock();

    // 配置传感器，支持鼠标、触摸和键盘操作。
    // options 用模块级常量（POINTER_/TOUCH_/KEYBOARD_SENSOR_OPTS）——内联字面量会让
    // sensors 引用每次渲染都变，拖垮下游 memo 列表的 props 浅比较。
    const sensors = useSensors(
        useSensor(PointerSensor, POINTER_SENSOR_OPTS),
        useSensor(TouchSensor, TOUCH_SENSOR_OPTS),
        useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTS)
    );

    // 新增状态管理


    // 密码保险库（2026-12-16 P2：移出设置中心，顶栏锁形按钮打开独立弹窗）
    const [vaultOpen, setVaultOpen] = useState(false);
    /**
     * 「设置」中心的**打开意图**：`null` = 普通打开（点顶栏 / 底栏入口），
     * 有值 = 命令面板指名直达那一屏（R09）。
     *
     * 为什么是 `null` 而不是默认成 `"stats"`：默认成第一项会让「有没有目标」
     * 这件事在两个入口之间**看不出区别** —— 命令点「查看统计」得到的是
     * 「stats」，普通打开得到的也是「stats」，下游只能靠猜（猜出来的结果就是
     * 窄屏下命令的目标被当成普通打开、被按回目录那一页）。
     * 显式的 `null` 让「没目标」成为一个**能写进 if 的事实**。
     *
     * 清空时机：中心一关就清（见下面那个 effect）。不清的话上一次命令留下的
     * 目标会残留到下一次「点设置按钮」—— 用户点开设置，却直接落在他上次用命令
     * 去过的那一屏，看起来像「设置按钮坏了」。
     */
    const [navCenterPanel, setNavCenterPanel] = useState<NavCenterPanelId | null>(null);
    // 全部站点（含解密后的登录凭据）——喂给「账号与安全」里的「密码健康」面板做客户端分析（方案 A）
    const allSitesWithCreds = useMemo(() => groups.flatMap(g => g.sites ?? []), [groups]);



    // 全局提示条：状态与 notify 都挪进了 useNotify（App 只负责渲染 <Snackbar />）。
    // 整份返回值作为一个 prop 交给 AppOverlays —— open / message / severity / duration /
    // action / close 这六件事永远一起用，拆成六个 prop 只是让首屏包多背一串压缩不掉的
    // 属性名（首屏余量只剩 5%，见 components/app/AppOverlays.tsx 里那条注释）。
    // 本组件内部真正要用的只有两个：notify（几十处提示）与 close（登出 / 换账号时收起）。
    const snackbar = useNotify();
    const { notify, close: handleCloseSnackbar } = snackbar;

    // 行内复制胶囊复制失败时的提示通道（见 utils/clipChipNotice.ts）：
    // 胶囊渲染在 markdown 的纯函数里、还可能被 CodeMirror widget 挂到另一个 React root，
    // 拿不到 NotifyContext，所以走模块级回调。公开分享页不注册 → 保持静默。
    useEffect(() => {
        setClipChipNotice(text => notify(text, "error"));
        return () => setClipChipNotice(null);
    }, [notify]);
    // 搜索关键词：普通浏览模式下即时筛选卡片
    const [searchQuery, setSearchQuery] = useState("");

    // 传给 SiteListBody 的「清空搜索」回调：用 useCallback 固定引用，
    // 否则每次渲染都新建闭包会让 SiteListBody 的 React.memo 失效。
    const clearSearchQuery = useCallback(() => setSearchQuery(""), [setSearchQuery]);
    const searchInputRef = useRef<HTMLInputElement>(null);
    // 搜索结果下拉面板：是否聚焦 + 当前高亮项
    const [searchFocused, setSearchFocused] = useState(false);
    const [activeResult, setActiveResult] = useState(0);
    // 下拉面板的锚点：必须用 state 存，ref.current 的变化不会触发重渲染，Popper 会拿不到 anchor
    const [searchAnchor, setSearchAnchor] = useState<HTMLDivElement | null>(null);
    const searchPanelRef = useRef<HTMLDivElement>(null);

    // 本机显示偏好与访问统计
    const {
        viewMode, setViewMode, density,
        setDensity, favoritesEnabled, setFavoritesEnabled,
        glassEffects, setGlassEffects, liteMode,
        setLiteMode, offlineFull, setOfflineFull,
        iconPrivacy, setIconPrivacy, auxRailEnabled,
        setAuxRailEnabled, visits, recordVisit,
        clearVisits, radius, setRadius,
        fontScale, setFontScale, deadLinks,
        setDeadLinks, searchHistory, pushSearchHistory,
        clearSearchHistory, starred, setStarredMany,
        tags, setSiteTags, addTagsToMany,
        removeTagFromAll, applyTagOps, forgetSites,
        allTags, tagCounts, railCollapsed,
        setRailCollapsed, pinyinSearch, setPinyinSearch,
        restoreLocalPrefs, prefSync, setPrefSync,
        mergeRemotePrefs, mergeRemoteVisits, markVisitsSynced,
        setPrefsAccountUid,
    } = useUIPrefs();

    useAppBootEffects(api, groups, iconPrivacy, configs);


    const usePinyin = usePinyinReady(pinyinSearch);

    // 批量多选：进入后点卡片是「勾选」而不是打开网页。
    // 状态收进 useMultiSelect；批量动作（星标/标签/移动/删除）仍留在本组件——
    // 它们各自牵着通知/撤销/分组数据等多个子系统，收进 hook 只会变成上帝 hook。
    const {
        multiSelect,
        selectedIds,
        bulkDeleteOpen,
        setMultiSelect,
        setBulkDeleteOpen,
        exitMultiSelect,
        toggleSelect,
        clearSelection,
    } = useMultiSelect();
    // App 级弹窗的开关集中收进 useAppDialogs（命令面板/统计/快捷键/
    // 书签导入/标签管理/重复网址确认），各自的数据与提交逻辑仍留在本组件。
    const {
        commandOpen, openShortcuts, bookmarkOpen,
        tagManagerOpen, dupPrompt, setCommandOpen,
        setOpenShortcuts, setBookmarkOpen, setTagManagerOpen,
        setDupPrompt,
    } = useAppDialogs();
    // 筛选：只看星标 + 标签（可多选，取交集）
    const [starFilter, setStarFilter] = useState(false);
    const [activeTags, setActiveTags] = useState<string[]>([]);
    // 「标签管理」弹窗的开关在 useAppDialogs 里
    // 「只看失效」：失效检测跑完后可以一键把可疑链接筛出来
    const [deadOnly, setDeadOnly] = useState(false);
    // 搜索分面的「分组」单选筛选（2026-12-20）：只在有搜索词时有意义 —— 搜索一清空
    // useSiteSearch 会把它复位成 null（否则会留一个界面上看不见的过滤）。
    const [groupFilter, setGroupFilter] = useState<number | null>(null);

    // 退出多选 / 勾选切换的逻辑在 useMultiSelect 里

    // 命令面板 / 访问统计 / 快捷键 / 书签导入的开关在 useAppDialogs 里

    // 视口相关的那一簇（头部收缩 / 当前分组高亮 / 顶栏与底栏的菜单锚点，
    // 以及「锚点所在按钮被卸载时把菜单收掉」的补救）整套搬到 hooks/useViewportUi。
    const {
        navCenterOpen, setNavCenterOpen, activeGroupId,
        headerCompact, mobileGroupsAnchor, setMobileGroupsAnchor,
        groupsAnchorFromTop, setGroupsAnchorFromTop, handleMenuOpen,
        handleMenuClose, handleExitMobileViewport, handleExitGroupsButtonViewport,
    } = useViewportUi({ loading, groupCount: groups.length });

    // 命令面板直达「设置」中心的某一屏（统计 / 备份已收进中心，不再有独立弹窗）。
    // 进来就一定带目标：这正是「目标直达」与「普通打开」的差别，下游靠它决定
    // 窄屏要不要跳过目录（R09）。panel 类型收窄到 NavCenterPanelId，
    // 命令表里写错一个 id 现在编译期就红（原来是 string + as 强转）。
    const openNavCenter = useCallback(
        (panel: NavCenterPanelId) => {
            setNavCenterPanel(panel);
            setNavCenterOpen(true);
        },
        [setNavCenterOpen]
    );
    /**
     * 中心关掉就把目标清掉：下一次打开（点设置按钮 / 底栏「更多」/ 注销账号
     * 顺带收起中心）必须按普通打开处理，不能继承上一条命令留下的目标。
     *
     * 挂在「关」而不是「开」这一侧：打开有四个入口（顶栏、底栏、命令、
     * 备份控制器），逐个去清总会漏一个；关只有一条状态线。
     */
    useEffect(() => {
        if (!navCenterOpen) setNavCenterPanel(null);
    }, [navCenterOpen]);
    // 断网提示挂不挂（决定要不要去下载那个块）；见 hooks/useOfflineBannerVisible
    const showOfflineBanner = useOfflineBannerVisible();

    // ---- 撤销 / 重做 ----
    // 每个破坏性操作做完就往栈里压一条「怎么把自己倒回去」的记录，
    // 提示条上的「撤销」按钮和 Ctrl+Z 走同一份逻辑，所以能连续撤好几步。
    const {
        push: pushHistory,
        undo: undoHistory,
        redo: redoHistory,
        hydrate: hydrateHistory,
        clear: clearHistory,
        canUndo,
        canRedo,
    } = useHistoryStack();

    /**
     * 切换账号时统一收拾本地状态（D03）。
     *
     * 换人登录最危险的不是界面没刷新，而是**上一个账号的本地数据继续生效**：
     * 离线队列里排着的操作会被补发到新账号名下，撤销快照能一键把别人的卡片改回来，
     * 撤销栈按钮还亮着。所以账号一变，这些都跟着换一份 / 清掉。
     */
    const switchAccount = useCallback(
        (uid: number | null) => {
            // 账号边界上要清哪几样、按什么顺序，集中在 utils/sessionBoundary.ts
            switchAccountBoundary(uid, {
                setQueueAccount: setAccountUid,
                setUndoAccount: setUndoAccountUid,
                setPrefsAccount: setPrefsAccountUid,
                clearHistory,
                resetCollapsed: () => resetCollapsedRef.current(),
            });
        },
        [clearHistory, setPrefsAccountUid]
    );

    // 统一提示函数（引用稳定，便于被 memo 的子组件复用）
    // duration 可选：成功/信息类默认短暂停留 2.2s，错误类默认 6s（便于阅读），传入则覆盖
    // action 可选：在提示条上挂一个操作按钮（删除后的「撤销」就靠它）
    // 处理错误的函数
    const handleError = useCallback(
        (errorMessage: string) => {
            // 离线队列已接住的操作：温和不报错，告诉用户会在联网后自动同步即可
            const isOfflineQueued = errorMessage.includes("离线保存") || errorMessage.includes("OfflineQueued");
            notify(errorMessage, isOfflineQueued ? "info" : "error");
            if (isOfflineQueued) return;
            // 认证失败（预期内 401：访客/爬虫、或会话过期）由 onAuthFail 独立回登录页处理，
            // 不再当作前端错误上报 —— 否则审计流水被刷屏，且上报体 name 会退化成 "NonError"。
            const isAuthError =
                errorMessage.includes("认证失败") ||
                errorMessage.includes("请先登录") ||
                errorMessage.includes("认证已过期");
            if (isAuthError) return;
            // 加载失败与保存失败分开归类，审计视图才能给出正确的中文来源
            const source = errorMessage.startsWith("加载数据失败") ? "load-error" : "save-error";
            reportError(errorMessage, { source });
        },
        [notify]
    );

    // 认证与账号治理：整段搬到 hooks/useAccountSession.ts
    // （注册 / 登录 / 登出 / 恢复密钥 / 邀请码 / 会话踢线）
    const {
        isAuthChecking, loginError, loginLoading,
        recoveryConfigured, setRecoveryConfigured, currentUser,
        setCurrentUser, invite, deleteAccountOpen,
        setDeleteAccountOpen, deleteAccountPassword, setDeleteAccountPassword,
        deleteAccountBusy, accountList, sessions,
        inactivePolicy, handleRegister, handleCreateInvite,
        fetchAccountList, handleSaveInactivePolicy, handleExemptUser,
        handleSweepInactive, fetchSessions, handleRevokeSession,
        handleRevokeOthers, handleDeleteAccount, checkAuthStatus,
        handleLogin, handleRecover, handleGenerateRecoveryKey,
        handleLogout,
    } = useAccountSession({
        api,
        notify,
        onError: handleError,
        onMenuClose: handleMenuClose,
        fetchData,
        onCloseSnackbar: handleCloseSnackbar,
        onSwitchAccount: switchAccount,
        onExitMultiSelect: exitMultiSelect,
        clearHistory,
        onResetCollapsed: () => resetCollapsedRef.current(),
        setGroups,
        setPrefsAccountUid,
        isAuthenticated,
        setIsAuthenticated: setIsAuthenticatedTracked,
        setIsAuthRequired,
        identityFromBootstrap: identityFromBootstrapRef,
        recoveryFromBootstrap: recoveryFromBootstrapRef,
    });

    // 把一次 bootstrap 拉回的数据合并进本地状态
    // ---- 云端同步：上传（防抖 + 内容没变就不发）----
    // 只负责「本机 → 服务端」这一半；合并在 useSites 的 applyRemoteData（分组）与
    // 本文件的 applyRemoteExtras（配置 / 偏好 / 链接健康）里做。
    // 四段上传逻辑都在 hooks/usePrefSync.ts 里（失效检测 / 星标标签 / 访问统计 / 折叠态），
    // 调用点在 collapsedIds 声明之后 —— 上传要用到它，而 hook 调用顺序只要每渲染一致即可。

    useEffect(() => {
        // 首屏「先画后取」已下沉到 useSites：挂载即把可用缓存画出来，并让初始
        // bootstrap 走静默，骨架屏不再被重新举起。这里只负责认证状态探活。
        // 检查认证状态（探活是异步的，挂载阶段火忘；结果经状态回调回来）
        void checkAuthStatus();
        // 当初这里顺手重置过排序状态（setSortMode(None) / setCurrentSortingGroupId(null)）。
        // 排序域搬到 useSortController 后，这两个状态本来就以 None 初始化，
        // 挂载时再设一遍是空操作；而 hook 的调用点在 handleError 之后，
        // 这里引用不到它的 setter，所以直接去掉这一段。
        // 故意只在挂载时跑一次：checkAuthStatus / applyRemoteData 每次渲染都是新函数，
        // 进 deps 会让这段每渲染重来一遍（重新读缓存、重发认证请求）。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 文档标题 / 自定义 CSS / 根节点 class / 主色与毛玻璃变量：
    // 一串纯 DOM 副作用（不改 React 树），搬到 hooks/useDocumentEffects.ts
    useDocumentEffects({ configs, darkMode, accent, glassEffects, liteMode });

    // 系统开了「减少动效」时，主动说一句清爽模式的存在。
    // 判定条件与「只说一次」的落盘都在 hooks/useReducedMotionHint.ts。
    useReducedMotionHint(liteMode, notify);

    // PWA：把浏览器给的安装机会存下来，用户点「安装到桌面」时才弹原生安装框
    const { canInstall, promptInstall } = usePwaInstall();
    const handleInstallApp = useCallback(async () => {
        const accepted = await promptInstall();
        notify(accepted ? "已装到桌面，下次从桌面图标打开就行" : "已取消安装", accepted ? "success" : "info");
    }, [promptInstall, notify]);

    // ---- 撤销 / 重做的执行层 ----
    // 按下之后发生什么、以及刷新后把落盘的「可重放」记录捞回来，都在
    // hooks/useUndoRedo.ts（栈本身在 useHistoryStack）。引用点名字保持原样。
    const { runUndo, runRedo } = useUndoRedo({
        api,
        groupsRef,
        upsertSiteLocally,
        notify,
        undoHistory,
        redoHistory,
        hydrateHistory,
        groupsReady: groups.length > 0,
    });

    // 拉取全量数据：一次 bootstrap 请求搞定（原来要 1 次分组 + 每个分组一次站点 + 1 次配置）
    // silent=true 时不显示全屏 loading、不弹错误提示，用于修改后的后台同步
    // P2-13 之后 fetchData 已是空依赖 useCallback 的**稳定引用**（useSites 里用 depsRef
    // 读最新 api / 回调），不再是「每次渲染都是新函数」。这里仍留一层 ref：下面这些
    // 长期存活的事件回调 / memo 要的是一个永远不换的入口，省得它们跟着 hook 返回值
    // 的实现细节一起变；同时避免把 fetchData 列进依赖后反复重装 online 监听、重放队列。
    const fetchDataRef = useRef(fetchData);
    useEffect(() => {
        fetchDataRef.current = fetchData;
    });

    // 离线期间入队的写入，恢复连接后自动重放；启动时就绪也主动重放一次。
    // 两条入口与注释整体搬进 hooks/useOfflineSyncEffects.ts（2026-12）；
    // 收敛入口与依赖取舍见该文件头注。
    useOfflineSyncEffects({ api, fetchDataRef, groupsRef, notify });

    // 本地状态更新（upsertSiteLocally / removeSiteLocally / removeSitesLocally）已搬进 useSites，
    // 数组怎么变这类纯计算在 utils/siteMutations.ts，那里能脱离 React 单测。
    // 关键点不变：只重建真正受影响的分组对象，其它分组保持原引用，
    // 这样被 memo 的 GroupCard / SiteCard 不会因为无关改动而重渲染。
    /** 滚到某张卡片并闪一下轮廓（重复链接提示里的「跳到那张」用） */
    const jumpToSite = useCallback((siteId?: number) => {
        if (siteId == null) return;
        requestAnimationFrame(() => {
            const el = document.querySelector<HTMLElement>(`[data-site-id="${siteId}"]`);
            if (!el) return;
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            const prevOutline = el.style.outline;
            const prevOffset = el.style.outlineOffset;
            el.style.outline = "2px solid var(--accent)";
            el.style.outlineOffset = "3px";
            window.setTimeout(() => {
                el.style.outline = prevOutline;
                el.style.outlineOffset = prevOffset;
            }, 1800);
        });
    }, []);

    // ---- 卡片的改 / 删 / 批量删 + 重复网址守卫 ----
    // 四条路径（改链接前查重、更新、单张删除、批量删除）连同各自的快照与撤销
    // 全在 hooks/useSiteActions.ts；快照与回执的纯计算在 utils/siteMutations.ts
    // （有单测）。引用点名字与抽走前一致，下面的 JSX 一行都不用改。
    const { guardDuplicate, handleSiteUpdate, handleSiteDelete, doSitesDelete } = useSiteActions({
        api,
        groupsRef,
        setDupPrompt,
        upsertSiteLocally,
        upsertSitesLocally,
        removeSiteLocally,
        removeSitesLocally,
        handleError,
        notify,
        tags,
        starred,
        forgetSites,
        setSiteTags,
        setStarredMany,
        pushHistory,
        runUndo,
        fetchData,
    });

    // ---- 卡片侧跨设备增量同步 ----
    // 其它设备删掉的卡片靠 /api/sites/changes 的墓碑感知（删除是物理删行，
    // 只看 updated_at 的轮询看不见）。老后端 / mock 没有这个端点时自动不跑。
    useSiteSync({
        api,
        enabled: typeof api.siteChanges === "function",
        removeSitesLocally,
        onNotify: notify,
    });

    // ---- 批量操作（多选模式） ----
    // 加星 / 打标签 / 删标签 / 移动 / 删除：整组搬进了 useBulkActions，
    // App 这里只负责把依赖喂进去（纯搬迁，行为不变）。
    const { bulkStar, bulkTag, deleteTagWithUndo, bulkMove, bulkDelete } = useBulkActions({
        selectedIds,
        clearSelection,
        groupsRef,
        tags,
        api,
        setGroups,
        setActiveTags,
        setStarredMany,
        addTagsToMany,
        removeTagFromAll,
        setBulkDeleteOpen,
        doSitesDelete,
        notify,
        handleError,
    });

    // 批量维护：实现放在 utils/bulkMaintenance，点「维护」时才动态加载；
    // 首屏只留这个入口，避免把探活/更新逻辑和协议字符串背进主包。
    // 防连点 + 动态 import 的整体逻辑搬进 hooks/useBulkMaintenanceRunner.ts（2026-12）。
    const runBulkMaintenance = useBulkMaintenanceRunner({
        selectedIds,
        groupsRef,
        api,
        setGroups,
        setDeadLinks,
        iconApi: configs["site.iconApi"] || "",
        notify,
        handleError,
    });

    // ---- 标签重命名 / 合并 ----
    // 改一个标签会同时动几十张卡片，所以走「整份写回 + 提示条上给一次撤销」，
    // 不做逐条修改（逐条改到一半失败就是半改名状态，没法收拾）。
    const { renameTagWithUndo, mergeTagsWithUndo } = useTagOpsActions({
        tags,
        applyTagOps,
        setActiveTags,
        notify,
    });

    // ---- AI 助手 + 语义搜索 / 标签建议域 ----
    // 整段收进 hooks/useAiDomain（阶段 1 纯提取），返回变量名与原先一致。
    const {
        ai, aiStatusText, aiConfigClient,
        siteAi, aiSuggestOpen, setAiSuggestOpen,
        openAiAssistant, setOpenAiAssistant, aiSuggestSites,
        semanticSearch, setSemanticSearch, semanticHits,
        semanticNote, semanticBusy, buildSemanticIndex,
        applyAiTagSuggestions,
    } = useAiDomain({
        api,
        searchQuery,
        groups,
        tags,
        applyTagOps,
        notify,
    });

    // ---- 分组的改 / 删（删分组会连组内卡片一起删）----
    // 分组更新、删除确认、软删与整组重建（含卡片的本机标签 / 星标）全在
    // hooks/useGroupActions.ts；偏好快照复用 utils/siteMutations.ts 的
    // snapshotSitePrefs。引用点名字与抽走前一致，下面的 JSX 一行都不用改。
    const {
        handleGroupUpdate,
        pendingGroupDelete,
        setPendingGroupDelete,
        doGroupDelete,
        handleGroupDelete,
    } = useGroupActions({
        api,
        groupsRef,
        setGroups,
        handleError,
        notify,
        tags,
        starred,
        forgetSites,
        setSiteTags,
        setStarredMany,
        pushHistory,
        runUndo,
        fetchData,
    });

    // ---- 排序 / 拖拽域 ----
    // 状态（sortMode / currentSortingGroupId / draggingSite）+ 六个事件回调 + 三个保存函数
    // 全在 useSortController 里；排列计算本身在 utils/sortable.ts（纯函数，有单测）。
    // 引用点名字与抽走前保持一致，下面的 JSX 一行都不用改。
    const {
        sortMode, currentSortingGroupId, draggingSite,
        startGroupSort, startSiteSort, cancelSort,
        handleDragEnd, nudgeGroup, handleSiteSortDragOver,
        handleSiteSortDragEnd, handleSiteDragStart, handleSiteDragCancel,
        handleSaveGroupOrder, handleSaveSiteOrder, handleSaveSiteSort,
    } = useSortController({
        api,
        groupsRef,
        setGroups,
        onError: handleError,
        onMenuClose: handleMenuClose,
    });
    // ---- 新建分组 / 新建卡片域 ----
    // 表单状态 + 九个回调全在 useSiteCreator 里；字段变更与图标跟随的计算在
    // utils/siteForm.ts（纯函数，有单测）。引用点名字保持原样，JSX 一行没改。
    const {
        openAddGroup, openAddSite, newSite,
        setNewSite, showNewSitePassword, setShowNewSitePassword,
        creatingSite, handleOpenAddGroup, handleCloseAddGroup,
        handleCreateGroup, handleOpenAddSite, handleCloseAddSite,
        handleSiteInputChange, handleFetchNewSiteIcon, handleCreateSite,
    } = useSiteCreator({
        api,
        groupsRef,
        setGroups,
        upsertSiteLocally,
        guardDuplicate,
        iconApi: configs["site.iconApi"] ?? "",
        onError: handleError,
        onNotify: notify,
        onMenuClose: handleMenuClose,
    });

    // 首运行向导：登录后库里一个分组都没有时弹一次。写一次性标记，
    // 以后把分组删空也不会再弹（否则清理数据会被当新用户）。
    // 状态与三个回调搬进 hooks/useFirstRunGuideState.ts；引用点名字保持原样
    //（showFirstRun / importFromFirstRun / addGroupFromFirstRun / dismissFirstRun）。
    const { showFirstRun, importFromFirstRun, addGroupFromFirstRun, dismissFirstRun } =
        useFirstRunGuideState({
            loading,
            isAuthenticated,
            groupCount: groups.length,
            onOpenBookmarkImport: () => setBookmarkOpen(true),
            onOpenAddGroup: handleOpenAddGroup,
        });

    // bookmarklet：/?add=<url>&name=<title> 直接进「新增网站」并预填。
    // 只在登录后处理（未登录时参数留着，登录回来再消费）；处理完清掉参数，
    // 避免刷新重复弹窗。整个 effect 搬进 hooks/useAddBookmarklet.ts（2026-12）。
    useAddBookmarklet({ isAuthenticated, groups, handleOpenAddSite });

    // 新增站点弹窗的 AI 补全（超时 + 请求号防串台）整套搬到 hooks/useNewSiteAiAssist.ts。
    // 引用点名字保持不变，下面的 JSX 一行都不用改。
    const {
        aiBusy: aiBusyNew,
        aiMessage: aiMessageNew,
        aiMessageError: aiMessageErrorNew,
        handleAiComplete: handleAiCompleteNew,
        handleCloseAddSiteWithAiReset,
    } = useNewSiteAiAssist({
        siteAi,
        newSite,
        setNewSite,
        groupNames: groups.map(g => g.name),
        allTags,
        openAddSite,
        closeAddSite: handleCloseAddSite,
    });

    // 「网站设置 / 管理员凭据」的写逻辑：整段搬到 hooks/useSiteSettings.ts
    // （临时配置编辑、凭据提交、整批保存）。独立弹窗已退场，open / close 那套不再有。
    const {
        handleSaveAuthCredentials,
        pickAccent,
        handleConfigInputChange,
        handleConfigSliderChange,
        tempGlassBlur,
        handleGlassBlurChange,
        handleSaveConfig,
    } = useSiteSettings({
        api,
        notify,
        onError: handleError,
        onLogout: handleLogout,
        configs,
        setConfigs,
        tempConfigs,
        setTempConfigs,
        setAccentPreview,
        authUsername,
        authCurrentPassword,
        authNewPassword,
        setAuthUsername,
        setAuthCurrentPassword,
        setAuthNewPassword,
        savingAuth,
        setSavingAuth,
        setOpenAccount,
        setSavingConfig,
    });

    /**
     * 「上次推到服务端的内容」缓存，usePrefSync 与 useBackupController 共用：
     * 打开同步开关时后者会立刻推一次并记下内容，前者才不会转头又原样推一遍。
     */
    const lastHealthPushRef = useRef("");
    const lastPrefPushRef = useRef("");

    // ---- 分组分享 + 记事本入口状态（阶段 1 抽到 useNotesDomain）----
    // ⚠️ 记事本 hook 与视图仍在 lazy 的 NotesOverlay 里；这里只留轻量入口状态与反查桥。
    const {
        shareGroupId, setShareGroupId, shareGroupName,
        handleShareGroup, notesOpen, setNotesOpen,
        notesFocusId, setNotesFocusId, notesCount,
        setNotesCount, notesSiteLinkApi,
    } = useNotesDomain({ api, groups, jumpToSite, fetchDataRef });

    // cron 失败留痕的「启动只提示一次」留在首屏（后台任务失败不能等用户打开设置）
    useCronErrorNotice(configs, notify);
    // 预览桥留在首屏：预览框套在 ChunkBoundary 里，块取不到时只坏这个弹窗。
    const { importPreview, requestImportPreview, closeImportPreview } = useImportPreviewBridge();


    // 搜索与筛选的派生链：整段搬到 hooks/useSiteSearch.ts
    // （关键词 → 检索索引 → 高级语法 → 语义叠加 → 星标/标签/失效 → 渲染上限 → 常用置前）
    const {
        query, advancedQuery, clearAllFilters,
        toggleActiveTag, deadCount, favoritesGroup,
        facets, matchedCount, searchTruncated,
        searchExpanded, expandAllResults, collapseAllResults,
        currentGroupSites, reduceEntryAnimation, renderedCount,
        flatResults, dropdownOpen, historyOpen,
        openResult, applyHistoryTerm, displayedGroups,
    } = useSiteSearch({
        groups,
        searchQuery,
        usePinyin,
        semanticSearch,
        semanticHits,
        starred,
        tags,
        deadLinks,
        starFilter,
        deadOnly,
        activeTags,
        groupFilter,
        setStarFilter,
        setDeadOnly,
        setActiveTags,
        setGroupFilter,
        searchFocused,
        searchHistory,
        pushSearchHistory,
        setSearchFocused,
        setActiveResult,
        setSearchQuery,
        searchInputRef,
        visits,
        favoritesEnabled,
        activeGroupId,
    });

    // 右侧「最近访问」点击：与卡片打开走同一份访问统计，再新窗口打开。
    const openRecentSite = useCallback(
        (site: Pick<Site, "id" | "name" | "url">) => {
            if (site.id) recordVisit(site.id);
            window.open(site.url, "_blank", "noopener,noreferrer");
        },
        [recordVisit]
    );

    // 分组面板渐显 / 锚点跳转 / 分组强调色 / 失效巡检：抽到 hooks/useNavSceneEffects.ts
    // （#85 继续拆：这四个都是「输入输出明确的小单元」，与渲染树无关）
    useGroupReveal(loading, sortMode, displayedGroups.length);

    // 锚点导航那一条的数据：每次渲染都 `displayedGroups.map(...)` 会产出新数组，
    // 于是挂着它的 GroupNavRail 跟着整列重渲染（分组多时这一列不便宜）。
    // 只在分组集合或各分组卡片数变化时重算。
    const navRailGroups = useMemo(
        () =>
            displayedGroups.map(g => ({
                id: g.id,
                name: g.name,
                count: g.sites.length,
            })),
        [displayedGroups]
    );

    const jumpToGroup = useGroupAnchorNav(setMobileGroupsAnchor);

    const handleGroupAccentChange = useGroupAccent(api, setConfigs, notify);

    const runLinkCheck = useLinkCheck(groups, notify, setDeadLinks, setDeadOnly);

    // 书签导入的写库过程搬到 hooks/useBookmarkImport（解析 / 差异 / 预览三处都有用例，
    // 缺的就是「确认之后到底往库里写了什么」这一层，搬出来它才能被单独测到）。
    const { importBookmarks } = useBookmarkImport({
        api,
        groups,
        iconApi: configs["site.iconApi"] ?? "",
        refresh: fetchData,
        onNotify: notify,
    });

    // ---- 一键全部折叠 / 展开 ----
    // 分组折叠：本机存储 / 跨标签页同步 / 「全部折叠」开关整套搬到
    // hooks/useCollapseController。纯读写与「是否全折叠」的判断在 utils/collapse.ts。
    // resetCollapsed 交给上面那个 ref —— 退出 / 换账号的逻辑在折叠表声明之前，
    // 直接引用会引用不到（ref 就是为这个存在的）。
    const {
        collapsedIds,
        allGroupsCollapsed,
        toggleCollapseAll,
        resetCollapsed,
    } = useCollapseController(groups);
    resetCollapsedRef.current = resetCollapsed;

    // 四份本机偏好的上传（失效检测 / 星标标签 / 访问统计 / 折叠态）统一在这里接上，
    // 具体实现见 hooks/usePrefSync.ts
    usePrefSync({
        api,
        lastHealthPushRef,
        lastPrefPushRef,
        linkHealthSync: configs[LINK_HEALTH_SYNC_CONFIG] === "true",
        prefSync,
        starred,
        tags,
        visits,
        onVisitsSynced: markVisitsSynced,
        collapsedIds,
    });

    // 新增主按钮 / 深链 / 全局键盘（阶段 1 抽到 useAppNavShortcuts）
    const { quickAddTargetName, handleQuickAdd, handleAccountActivate } = useAppNavShortcuts({
        groups,
        activeGroupId,
        handleOpenAddSite,
        handleOpenAddGroup,
        fetchSessions,
        fetchAccountList,
        searchInputRef,
        searchPanelRef,
        searchAnchor,
        searchQuery,
        setSearchQuery,
        setSearchFocused,
        flatResults,
        activeResult,
        setActiveResult,
        openResult,
        currentGroupSites,
        runUndo: () => { void runUndo(); },
        runRedo: () => { void runRedo(); },
        setOpenShortcuts,
        setCommandOpen,
    });

    // context value 记忆化：只有相关配置真正变化时才通知消费方，避免无谓重渲染
    // notesBridge 的写操作（绑定 / 新建并绑定）落库后要重取一次卡片数据，否则
    // 同一屏上「原来绑着这篇笔记的那张卡」还挂着旧标题。取数据复用上面那个
    // fetchDataRef —— 它是一个永远不换的入口（P2-13 之后 fetchData 本身也是空依赖
    // useCallback 的稳定引用，不再「每次渲染都是新函数」），放进依赖数组不会让
    // appConfigValue 每渲染一次就变；留 ref 是为了让这些长期存活的回调彻底无依赖。
    const appConfigValue = useMemo(
        () => ({
            iconApi: configs["site.iconApi"] || "",
            thumbApi: (configs["site.thumbApi"] || "").trim(),
            backgroundImage: (configs["site.backgroundImage"] || "").trim(),
            backgroundMaskOpacity: configs["site.backgroundMaskOpacity"] || "0.15",
            // 首屏只回 hasPassword；卡片复制 / 设置回填时按需取这一条的明文
            getSiteSecret: (siteId: number) => api.getSiteSecret(siteId),
            // D2 双向绑定：给深层组件（站点设置）用的记事本桥 —— 搜一下 / 跳过去。
            // 走 context 而不是 props：App → GroupCard → SiteCard → SiteSettingsModal
            // 五层透传只为两个函数不划算。
            // 六个方法的实现整段在 components/app/notesBridges.ts（2026-11 D6）。
            notesBridge: createNotesBridge({
                api,
                onOpenNote: noteId => {
                    setNotesFocusId(noteId);
                    setNotesOpen(true);
                },
                refetchSites: () => void fetchDataRef.current({ silent: true }),
            }),
        }),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- api 是模块级单例，列进来是为了 api 被整体替换时能重算 —— 删掉反而会掩盖替换
        [configs, api]
    );

    // 如果正在检查认证状态，显示加载界面
    // ⚠️ 登录页两处渲染都要包 RenderBoundary：这两条路径都是直接 return 的「整屏」，
    //    一旦崩了没有别的边界兜着（根边界会把整页换成错误页，用户连重试都点不到）。
    if (isAuthChecking) {
        return (
            <RenderBoundary label="登录页">
                <LoginScreen theme={theme} checking />
            </RenderBoundary>
        );
    }

    // 如果需要认证但未认证，显示登录界面
    if (isAuthRequired && !isAuthenticated) {
        return (
            <RenderBoundary label="登录页">
                <LoginScreen
                    theme={theme}
                    brandName={brandTitle(configs["site.title"])}
                    onLogin={(username, password, remember) => { void handleLogin(username, password, remember); }}
                    loading={loginLoading}
                    error={loginError}
                    onRecover={handleRecover}
                    recoverConfigured={recoveryConfigured}
                    onRegister={handleRegister}
                />
            </RenderBoundary>
        );
    }

    // ---- 背景图片相关（来自「网站设置」） ----
    const backgroundImageUrl = (configs["site.backgroundImage"] || "").trim();
    const hasBackgroundImage = backgroundImageUrl.length > 0;
    // 滑块值越大 → 图片越清晰 → 蒙版越淡（换算与下限都在 utils/backgroundMask 里：
    // 拉到最右也保留一层最小蒙版，保证自定义背景上的文字始终读得清）
    const backgroundMaskOpacity = backgroundMaskOpacityFromSlider(
        Number(configs["site.backgroundMaskOpacity"])
    );

    // 历史决策说明见 docs/app-design-notes.md#app-note-5
    const navCenterArgs: NavCenterDialogArgsForBundle = {
        api,
        groups,
        configs,
        isAuthenticated,
        currentUser,
        navCenterPanel,
        open: navCenterOpen,
        onClose: handleMenuClose,
        setBookmarkOpen,
        clearVisits,
        fetchData,
        notify,
        runLinkCheck: () => { void runLinkCheck(); },
        handleSaveConfig: async () => {
            await handleSaveConfig();
        },
        tempConfigs,
        setTempConfigs,
        handleConfigInputChange,
        handleConfigSliderChange,
        pickAccent,
        setAccentPreview,
        radius,
        setRadius,
        fontScale,
        setFontScale,
        tempGlassBlur,
        handleGlassBlurChange,
        glassEffects,
        setGlassEffects,
        offlineFull,
        setOfflineFull,
        iconPrivacy,
        setIconPrivacy,
        auxRailEnabled,
        setAuxRailEnabled,
        deadLinks,
        setDeadLinks,
        starred,
        setStarredMany,
        tags,
        addTagsToMany,
        forgetSites,
        visits,
        doSitesDelete,
        openRecentSite,
        liteMode,
        setLiteMode,
        savingConfig,
        pinyinSearch,
        setPinyinSearch,
        prefSync,
        webdavConfig,
        requestImportPreview,
        // 备份控制器本体在懒块里挂载（见 NavCenterDialogBundle），这里只传依赖
        backupDeps: {
            api,
            configs,
            groups,
            starred,
            tags,
            currentUser,
            notify,
            handleError,
            handleMenuClose,
            // 行为与原实现一致：只开中心，落哪一屏由 backupTab 决定（见 props builder）
            onOpenBackupPanel: () => setNavCenterOpen(true),
            fetchData,
            restoreLocalPrefs,
            setConfigs,
            setWebdavConfig,
            setPrefSync,
            lastHealthPushRef,
            lastPrefPushRef,
        },
        aiConfigClient,
        ai,
        aiStatusText,
        allSitesWithCreds,
        authUsername,
        authCurrentPassword,
        authNewPassword,
        setAuthUsername,
        setAuthCurrentPassword,
        setAuthNewPassword,
        handleSaveAuthCredentials,
        savingAuth,
        recoveryConfigured,
        handleGenerateRecoveryKey,
        invite,
        handleCreateInvite,
        sessions,
        handleRevokeSession,
        handleRevokeOthers,
        accountList,
        handleExemptUser,
        inactivePolicy,
        handleSaveInactivePolicy,
        handleSweepInactive,
        setNavCenterOpen,
        setDeleteAccountOpen,
        canInstall,
        handleInstallApp: () => { void handleInstallApp(); },
        handleLogout,
        handleAccountActivate,
    };

    return (
        <AppConfigProvider value={appConfigValue}>
         <NotifyContext.Provider value={notify}>
            <AiContext.Provider value={siteAi}>
            <ThemeProvider theme={theme}>
            <CssBaseline />

            {/* 顶部九个浮层：滚动进度条 / 维护横幅 / 分组分享 / 断网横幅 / 回到顶部 /
                读屏播报区 / 429 限流条 / 提示条 / 背景装饰层 —— 整块在
                components/app/AppOverlays.tsx（2026-11 D6）。
                ⚠️ 那边有三条踩过坑的纪律（分享对话框必须与断网横幅平级、
                限流条始终挂载、播报区先于内容存在），改顺序前先去读一遍。 */}
            <AppOverlays
                api={api}
                snackbar={snackbar}
                backgroundImageUrl={backgroundImageUrl}
                backgroundMaskOpacity={backgroundMaskOpacity}
                darkMode={darkMode}
                shareGroupId={shareGroupId}
                shareGroupName={shareGroupName}
                onCloseGroupShare={() => setShareGroupId(null)}
                showOfflineBanner={showOfflineBanner}
            />

            <Box
                className='nav-root'
                data-font-scale={fontScale}
                style={{ ["--card-radius" as string]: RADIUS_PX[radius] }}
                sx={{
                    minHeight: "100vh",
                    bgcolor: hasBackgroundImage ? "transparent" : "background.default",
                    color: "text.primary",
                    // 不写 all：根节点上挂 all，主题切换时会把整棵子树里所有能补间的属性
                    // （backdrop-filter / box-shadow / transform…）一起拉进过渡，代价很高。
                    // 这一层自己会变的只有底色与文字色。
                    transition: "background-color 0.3s ease-in-out, color 0.3s ease-in-out",
                    position: "relative",
                    zIndex: 1,
                }}
            >
                {/* 键盘 / 读屏用户的第一站：一次 Tab 就能跳过分组导航与顶栏直达网站列表。
                    平时视觉隐藏，只有被键盘聚焦时才浮到左上角。 */}
                <Box component='a' href='#main-content' className='nav-skip-link'>
                    跳到网站列表
                </Box>

                <Container
                    component='main'
                    id='main-content'
                    tabIndex={-1}
                    aria-label='网站列表'
                    // 审计 P3-6：超宽屏不再恒宽 1200，随断点放宽；2xl 用媒体查询（MUI 默认没有 2xl）
                    maxWidth={false}
                    sx={{
                        maxWidth: { xs: '100%', md: 1200, xl: 1440 },
                        // 1480 起容器不再恒宽：左右对称侧槽，中间吃剩余宽度。
                        // 侧槽 56（左栏收起）/196（左栏展开）；右侧栏固定在槽内。
                        '@media (min-width:1480px)': { maxWidth: "none", px: 0 },
                        py: 4,
                        px: { xs: 2, sm: 3, md: 4 },
                        // 手机端给底部导航条留出空间
                        pb: { xs: 11, md: 4 },
                        // 跳转链接把焦点送到这里时别画一圈突兀的框
                        "&:focus": { outline: "none" },
                    }}
                >
                    {/* 分组锚点导航：分组多了直接跳，不用一路滚 */}
                    {!loading && sortMode === SortMode.None && (
                        <GroupNavRail
                            groups={navRailGroups}
                            activeId={activeGroupId}
                            onJump={jumpToGroup}
                            allCollapsed={allGroupsCollapsed}
                            onToggleCollapseAll={toggleCollapseAll}
                        />
                    )}
                    <Box
                        className={`nav-main-row${auxRailEnabled ? "" : " nav-main-row--no-aux"}`}
                        sx={{
                            display: "flex",
                            gap: 3,
                            alignItems: "flex-start",
                            // 历史决策说明见 docs/app-design-notes.md#app-note-6
                            "@media (min-width:1480px) and (max-width:1591px)": {
                                width: "calc(100% - 257px - (100vw - 1480px) * 1.6696428)",
                                ml: "calc(162px + (100vw - 1480px) * 0.5803571)",
                                position: "relative",
                            },
                            "@media (min-width:1592px)": {
                                width: "calc(100% - 444px)",
                                mx: "auto",
                                position: "relative",
                                left: "5px",
                            },

                        }}
                    >
                        <Box
                            className='nav-main-col'
                            sx={{
                                flex: "1 1 auto",
                                minWidth: 0,
                                maxWidth: { "@media (min-width:1880px)": 1200 },
                            }}
                        >
                    <SiteListHeader
                        siteName={configs["site.name"] ?? ""}
                        headerCompact={headerCompact}
                        clock={<HeaderClock compact={headerCompact} />}
                        actions={
                            <>
                                {sortMode === SortMode.None && (
                                    <Box className='nav-header-search' sx={headerSearchSlotSx}>
                                    <HeaderSearchBox
                                        searchInputRef={searchInputRef}
                                        searchPanelRef={searchPanelRef}
                                        searchQuery={searchQuery}
                                        setSearchQuery={setSearchQuery}
                                        setActiveResult={setActiveResult}
                                        setSearchFocused={setSearchFocused}
                                        searchAnchor={searchAnchor}
                                        setSearchAnchor={setSearchAnchor}
                                        dropdownOpen={dropdownOpen}
                                        historyOpen={historyOpen}
                                        query={query}
                                        results={flatResults}
                                        activeResult={activeResult}
                                        openResult={openResult}
                                        searchHistory={searchHistory}
                                        applyHistoryTerm={applyHistoryTerm}
                                        clearSearchHistory={clearSearchHistory}
                                        headerCompact={headerCompact}
                                        semantic={{
                                            enabled: semanticSearch,
                                            onToggle: setSemanticSearch,
                                            ready: ai.ready,
                                            reason: ai.reason,
                                            busy: semanticBusy,
                                        }}
                                    />
                                    </Box>
                                )}
                                {/* 窄桌面（900~1343px）的分组入口：这一段左栏没有、底栏也没有 */}
                                {sortMode === SortMode.None && (
                                    <HeaderGroupsButton
                                        onOpen={event => {
                                            setMobileGroupsAnchor(event.currentTarget);
                                            setGroupsAnchorFromTop(true);
                                        }}
                                        open={Boolean(mobileGroupsAnchor)}
                                        count={displayedGroups.length}
                                        onExitViewport={handleExitGroupsButtonViewport}
                                    />
                                )}
                                {/* 显示控制：星标 / 当前视图（点开是密度与主题）/ 多选。
                                    紧跟搜索：这几项都属于「当下怎么看这个列表」 */}
                                {sortMode === SortMode.None && (
                                    <DisplayControls
                                        viewMode={viewMode}
                                        setViewMode={setViewMode}
                                        density={density}
                                        setDensity={setDensity}
                                        multiSelect={multiSelect}
                                        setMultiSelect={setMultiSelect}
                                        exitMultiSelect={exitMultiSelect}
                                        starFilter={starFilter}
                                        setStarFilter={setStarFilter}
                                        themeMode={themeMode}
                                        setThemeMode={setThemeMode}
                                        favoritesEnabled={favoritesEnabled}
                                        onFavoritesEnabledChange={setFavoritesEnabled}
                                        onStartGroupSort={startGroupSort}
                                    />
                                )}
                                <HeaderActionsSlot
                                    sortMode={sortMode}
                                    onOpenVault={() => setVaultOpen(true)}
                                    onSaveGroupOrder={() => { void handleSaveGroupOrder(); }}
                                    onSaveSiteSort={() => { void handleSaveSiteSort(); }}
                                    onCancelSort={cancelSort}
                                    onQuickAdd={handleQuickAdd}
                                    addTargetName={quickAddTargetName}
                                    onOpenAddGroup={handleOpenAddGroup}
            onOpenNotes={() => setNotesOpen(true)}
            notesCount={notesCount}
                                    onMenuOpen={handleMenuOpen}
                                    menuOpen={navCenterOpen}
                                />
                            </>
                        }
                    />

                    {/* 标签筛选栏：有用过的标签、或检出失效链接时才出现 */}
                    {sortMode === SortMode.None &&
                        !loading &&
                        (allTags.length > 0 || deadCount > 0 || starFilter) && (
                            <ChunkBoundary>
                                <TagBar
                                    tags={allTags}
                                    activeTags={activeTags}
                                    onToggleTag={toggleActiveTag}
                                    onClearTags={() => setActiveTags([])}
                                    starFilter={starFilter}
                                    onToggleStarFilter={() => setStarFilter(prev => !prev)}
                                    deadCount={deadCount}
                                    deadOnly={deadOnly}
                                    onToggleDeadOnly={() => setDeadOnly(prev => !prev)}
                                    onManageTags={() => setTagManagerOpen(true)}
                                />
                            </ChunkBoundary>
                        )}

                    {/* 结果计数：搜索框在上方标题栏里，这里只保留一行轻提示 */}
                    <SearchStatusLine
                        filtering={
                            sortMode === SortMode.None &&
                            Boolean(
                                query ||
                                    starFilter ||
                                    deadOnly ||
                                    activeTags.length > 0 ||
                                    groupFilter !== null
                            )
                        }
                        matchedCount={matchedCount}
                        renderedCount={renderedCount}
                        searchTruncated={searchTruncated}
                        searchExpanded={searchExpanded}
                        onExpand={expandAllResults}
                        onCollapse={collapseAllResults}
                        onClearFilters={clearAllFilters}
                        hint={sortMode === SortMode.None ? advancedHint(advancedQuery) : ""}
                        semanticEnabled={sortMode === SortMode.None && semanticSearch}
                        semanticNote={semanticNote}
                        aiReady={ai.ready}
                        embeddedCount={ai.status?.embedded ?? 0}
                        semanticBusy={semanticBusy}
                        onBuildSemanticIndex={() => void buildSemanticIndex(true)}
                    />

                    {/* 搜索分面（2026-12-20）：有搜索词且算出了分面才显示（facets 为 null
                        就是没搜索词）。只在正常浏览模式出现 —— 排序模式里没有「结果」可筛。
                        每个 chip 都落到现有筛选状态上（分组单选 / 标签交集 / 星标 / 失效），
                        计数不随这些选择变化，见 utils/searchFacets.ts 头注。 */}
                    {sortMode === SortMode.None && facets && (
                        <SearchFacets
                            facets={facets}
                            groupFilter={groupFilter}
                            onToggleGroup={id => setGroupFilter(prev => (prev === id ? null : id))}
                            activeTags={activeTags}
                            onToggleTag={toggleActiveTag}
                            starFilter={starFilter}
                            onToggleStar={() => setStarFilter(prev => !prev)}
                            deadOnly={deadOnly}
                            onToggleDead={() => setDeadOnly(prev => !prev)}
                            onClearAll={clearAllFilters}
                        />
                    )}

                    {/* 三态，顺序是 error → loading → 列表。
                        ⚠️ error 必须排在最前面：它是「真的加载失败」的唯一信号
                        （见 useSites 的 catch）。排在 loading 之后的话，重试时
                        loading 与 error 会同时为真，错误面板和加载态一起画出来。
                        以前这里是 `!loading && !error`，而 error 恒为 null ——
                        失败后 groups 为空，用户看到的是「还没有任何分组」。 */}
                    {error ? (
                        <SiteListErrorState message={error} onRetry={handleRetryLoad} />
                    ) : loading ? (
                        // 历史决策说明见 docs/app-design-notes.md#app-note-7
                        <SiteListSkeleton density={density} />
                    ) : (
                        // ⚠️ 必须常驻（不能传 when 之类的条件）：它得在**卡片渲染崩掉的那一刻**
                        // 已经在树上，才接得住异常。包在这一层而不是更外层，是因为外层还有
                        // 头部 / 搜索栏不该跟着一起消失 —— 用户的「去记事本」入口就在头部。
                        <RenderBoundary label="站点列表" onReset={async () => { await fetchData(); }}>
                            <SiteListBody
                                sortMode={sortMode}
                                sensors={sensors}
                                onGroupDragEnd={handleDragEnd}
                                groups={groups}
                                onNudgeGroup={nudgeGroup}
                                onSiteDragStart={handleSiteDragStart}
                                onSiteDragOver={handleSiteSortDragOver}
                                onSiteDragEnd={handleSiteSortDragEnd}
                                onSiteDragCancel={handleSiteDragCancel}
                                draggingSite={draggingSite}
                                darkMode={darkMode}
                                onSiteUpdate={handleSiteUpdate}
                                onSiteDelete={siteId => { void handleSiteDelete(siteId); }}
                                onSaveSiteOrder={(groupId, sites) => { void handleSaveSiteOrder(groupId, sites); }}
                                onStartSiteSort={startSiteSort}
                                onAddSite={handleOpenAddSite}
                                onGroupUpdate={group => { void handleGroupUpdate(group); }}
                                onShareGroup={handleShareGroup}
                                onGroupDelete={handleGroupDelete}
                                displayedGroups={displayedGroups}
                                density={density}
                                reduceEntryAnimation={reduceEntryAnimation}
                                currentSortingGroupId={currentSortingGroupId}
                                configs={configs}
                                onGroupAccentChange={(groupId, color) => { void handleGroupAccentChange(groupId, color); }}
                                selectMode={multiSelect}
                                selectedIds={selectedIds}
                                onToggleSelect={toggleSelect}
                                query={query}
                                activeTags={activeTags}
                                starFilter={starFilter}
                                deadOnly={deadOnly}
                                onClearSearch={clearSearchQuery}
                                onClearFilters={clearAllFilters}
                            />
                        </RenderBoundary>
                    )}
                        </Box>

                        <ChunkBoundary when={wideViewport && auxRailEnabled && !loading && !error}>
                            <NavAuxRail
                                groupCount={groups.length}
                                siteCount={siteCount}
                                deadCount={deadCount}
                                tags={allTags}
                                tagCounts={tagCounts}
                                activeTags={activeTags}
                                onToggleTag={toggleActiveTag}
                                onManageTags={() => setTagManagerOpen(true)}
                                recentSites={favoritesGroup.sites}
                                onOpenSite={openRecentSite}
                                iconApi={configs["site.iconApi"] || ""}
                                iconPrivacy={iconPrivacy}
                                notesCount={notesCount}
                                onOpenNotes={() => setNotesOpen(true)}
                                onClearRecent={clearVisits}
                            />
                        </ChunkBoundary>
                    </Box>

                    {/* 新增分组 / 新增站点：两个 lazy 弹窗各挂各的 ChunkBoundary。
                        ⚠️ 原来挤在同一个 `when={openAddGroup || openAddSite}` / 同一个 Suspense 下：
                        关掉其中一个时另一个仍被挂载，MUI Dialog 的退出过渡（~195ms）与
                        ChunkBoundary 的 320ms 延迟卸载叠在一起，会在屏幕上留下一块
                        MuiDialog-paper 的白色残影（用户实测「弹窗中部被大白块盖住」）。
                        拆开之后 `when` 各自只认自己的开关，互不留残影。
                        UNMOUNT_DELAY_MS 的语义不动。 */}
                    <ChunkBoundary when={openAddGroup}>
                        <EditGroupDialog
                            open={openAddGroup}
                            group={null}
                            mode='create'
                            onClose={handleCloseAddGroup}
                            onSave={group => { void handleCreateGroup(group.name); }}
                        />
                    </ChunkBoundary>

                    <ChunkBoundary when={openAddSite}>
                        <AddSiteDialog
                            open={openAddSite}
                            onClose={handleCloseAddSiteWithAiReset}
                            site={newSite}
                            onInputChange={handleSiteInputChange}
                            showPassword={showNewSitePassword}
                            onTogglePassword={setShowNewSitePassword}
                            creating={creatingSite}
                            onFetchIcon={handleFetchNewSiteIcon}
                            onCreate={handleCreateSite}
                            ai={siteAi}
                            aiBusy={aiBusyNew}
                            aiMessage={aiMessageNew}
                            aiMessageError={aiMessageErrorNew}
                            onAiComplete={() => { void handleAiCompleteNew(); }}
                        />
                    </ChunkBoundary>
                    {/* 「设置」统一中心（2026-10-29）：桌面顶栏按钮与移动端底栏
                        「更多」都开它。九个业务面板在它内部再分一层 lazy，所以这里
                        只在 open 时挂载 —— 关着的时候连外壳那块都不下。 */}
                    <ChunkBoundary when={navCenterOpen}>
                    <NavCenterDialogBundle args={navCenterArgs} />
                    </ChunkBoundary>

                    {/* 账号管理：改账号密码 / 恢复密钥 / 邀请码 / 登录设备 / 注销。
                        原先「账户安全」混在网站设置里、注销账号又孤零零挂在更多菜单，
                        现在都收在这里 —— 网站设置只管「站点长什么样」。
                        「注销当前账号」只给普通账号（2026-10-17 用户要求：站点所有者
                        本人不提供该入口，后端 deleteAccount 对 owner 也一律拒绝）；
                        「不活跃停用」同样对所有者不开放（后端扫描本就跳过 owner），
                        普通账号仍会被自动治理。 */}
                    <ChunkBoundary when={openAccount}>
                    <AccountDialog
                        open={openAccount}
                        onClose={() => setOpenAccount(false)}
                        sites={allSitesWithCreds}
                        auth={{
                            username: authUsername,
                            currentPassword: authCurrentPassword,
                            newPassword: authNewPassword,
                        }}
                        onAuthChange={(field, value) => {
                            if (field === "username") setAuthUsername(value);
                            else if (field === "currentPassword") setAuthCurrentPassword(value);
                            else setAuthNewPassword(value);
                        }}
                        onSaveAuth={() => void handleSaveAuthCredentials()}
                        saving={savingAuth}
                        currentUser={currentUser}
                        recoveryKeyConfigured={recoveryConfigured}
                        onGenerateRecoveryKey={handleGenerateRecoveryKey}
                        invite={invite}
                        onCreateInvite={handleCreateInvite}
                        sessions={sessions}
                        onRevokeSession={jti => void handleRevokeSession(jti)}
                        onRevokeOthers={() => void handleRevokeOthers()}
                        accounts={accountList}
                        onExemptUser={uid => void handleExemptUser(uid)}
                        inactivePolicy={inactivePolicy ?? undefined}
                        onSaveInactivePolicy={handleSaveInactivePolicy}
                        onSweepInactive={handleSweepInactive}
                        onDeleteAccount={
                            currentUser && currentUser.role !== "owner"
                                ? () => {
                                      handleMenuClose();
                                      setOpenAccount(false);
                                      setDeleteAccountOpen(true);
                                  }
                                : undefined
                        }
                    />
                    </ChunkBoundary>

                    {/* 注销账号：二次确认 + 当前密码（入口在「账号与安全」，仅普通账号）。
                        它也是 lazy chunk，同样要有边界 —— 之前漏了这层，
                        块取不到时（断网、或站点刚更新）会一路冒到根上的错误边界，
                        变成「整站挂了」，其实只是这一个弹窗没下来。 */}
                    <ChunkBoundary when={deleteAccountOpen}>
                    <DeleteAccountDialog
                        open={deleteAccountOpen}
                        username={currentUser?.username}
                        busy={deleteAccountBusy}
                        password={deleteAccountPassword}
                        onPasswordChange={setDeleteAccountPassword}
                        onConfirm={() => void handleDeleteAccount()}
                        onClose={() => {
                            if (deleteAccountBusy) return;
                            setDeleteAccountOpen(false);
                            setDeleteAccountPassword("");
                        }}
                    />
                    </ChunkBoundary>

                    {/* 统计（访问统计 / 运营看板）已收进「设置」统一中心 → NavigationCenterDialog stats 面板 */}

                    {/* 记事本：全屏独立页面（不是右侧抽屉），lazy 引入。
                        ⚠️ 懒的是 **NotesOverlay** 而不是 NotesPage ——
                        里面同时装着 useNotes 这个 hook 与视图，两者一起出首屏。
                        （以前只 lazy 了视图，hook 还留在 App 顶层，首屏照样背着它。） */}
                    {notesOpen && (
                        // 历史决策说明见 docs/app-design-notes.md#app-note-8
                        <ChunkBoundary
                            when={notesOpen}
                            loadingFallback={NOTES_LOADING_FALLBACK}
                        >
                            <NotesOverlay
                                api={api}
                                // 站点设置里点「相关笔记」时带上目标笔记 id
                                focusNoteId={notesFocusId ?? undefined}
                                // #477 笔记侧反查：状态栏显示「这篇绑在哪个站」并支持跳回卡片
                                siteLinkApi={notesSiteLinkApi}
                                onClose={() => {
                                    setNotesOpen(false);
                                    setNotesFocusId(null);
                                }}
                                onError={handleError}
                                onNotify={notify}
                                onCountChange={setNotesCount}
                                // 左下角那一行（inkstone 布局）：账号名。
                                // 设置按钮打开的是**记事本自己的**设置（外观/编辑器），
                                // 不再跳到导航站的配置弹窗 —— 两边配置毫无交集。
                                accountName={currentUser?.username}
                            />
                        </ChunkBoundary>
                    )}

                    {/* 数据备份与恢复已收进「设置」统一中心 → NavigationCenterDialog backup 面板 */}

                {/* 快捷键说明表：按 ? 打开，命令面板里也有入口；浏览器给了安装事件时底部带「安装到桌面」 */}
                <ChunkBoundary when={openShortcuts}>
                <ShortcutsDialog
                    open={openShortcuts}
                    onClose={() => setOpenShortcuts(false)}
                    canInstall={canInstall}
                    onInstallApp={() => void handleInstallApp()}
                />
                </ChunkBoundary>

                {/* 导入预览：恢复前先给用户看差异，勾选后才会真的写库。
                    覆盖导入时预览要多列一份「将删除」清单并要求显式确认 */}
                <ChunkBoundary when={importPreview !== null}>
                    <ImportPreviewDialog
                        open={importPreview !== null}
                        data={importPreview?.data ?? null}
                        current={groups}
                        overwrite={importPreview?.overwrite ?? false}
                        onCancel={() => closeImportPreview(null)}
                        onConfirm={data => closeImportPreview(data)}
                    />
                </ChunkBoundary>


                {/* 审计日志已收进「设置」统一中心 → NavigationCenterDialog audit 面板 */}

                {/* 回收站已收进「设置」统一中心 → NavigationCenterDialog recycle 面板 */}

                {/* 密码保险库：端到端加密（方案 B）。client 即 api，结构上满足 VaultTransport */}
                <VaultDialog
                    open={vaultOpen}
                    onClose={() => setVaultOpen(false)}
                    client={api}
                    onNotify={(m, s) => notify(m, s || "info")}
                />

                {/* 删除分组：二次确认 + 导出提示 */}
                <ConfirmDialog
                    open={pendingGroupDelete !== null}
                    title='删除分组'
                    danger
                    description={
                        <span>
                            将删除该分组及其下所有网站（先进入回收站，可在回收站恢复）。建议先导出备份。
                        </span>
                    }
                    // 影响面写实数：删的是哪一组、连带多少个网站，别让用户自己数
                    impact={{
                        object: "分组及组内网站",
                        count:
                            (groups.find(g => g.id === pendingGroupDelete)?.sites.length ?? 0) + 1,
                        undoable: true,
                    }}
                    confirmText='删除'
                    onClose={() => setPendingGroupDelete(null)}
                    onConfirm={() => {
                        const id = pendingGroupDelete;
                        setPendingGroupDelete(null);
                        if (id !== null) void doGroupDelete(id);
                    }}
                />

                </Container>

                {/* 手机端底部导航：搜索 / 分组 / 新增 / 更多 */}
                <FirstRunGuide
                    open={showFirstRun}
                    onImport={importFromFirstRun}
                    onAddGroup={addGroupFromFirstRun}
                    onDismiss={dismissFirstRun}
                />
                <OverlayHost
                    mobile={{
                        onSearch: () => {
                            searchInputRef.current?.focus();
                            window.scrollTo({ top: 0, behavior: "smooth" });
                        },
                        onGroups: event => {
                            setMobileGroupsAnchor(event.currentTarget);
                            setGroupsAnchorFromTop(false);
                        },
                        // 和顶栏主按钮同一个动作：默认新增网站，没分组时才去建分组
                        onAdd: handleQuickAdd,
                        // 与顶栏「设置」同一个中心，不再需要事件锚点
                        onMore: handleMenuOpen,
                        // 窄屏（<=899.98px）顶栏没有记事本入口，底栏补一项 ——
                        // 之前那一档完全打不开记事本（2026-10-16 弹窗排查 P1）
                        onNotes: () => setNotesOpen(true),
                        notesBadge: notesCount,
                        onExitViewport: handleExitMobileViewport,
                        onToggleStar: () => setStarFilter(!starFilter),
                        starActive: starFilter,
                        badge: displayedGroups.length,
                        groupsAnchor: mobileGroupsAnchor,
                        groupsPlacement: groupsAnchorFromTop ? "top" : "bottom",
                        onCloseGroups: () => setMobileGroupsAnchor(null),
                        groups: displayedGroups,
                        onJumpGroup: jumpToGroup,
                        activeGroupId: activeGroupId,
                    }}
                    commandPalette={{
                        open: commandOpen,
                        onClose: () => setCommandOpen(false),
                        api,
                        groups,
                        allTags,
                        jumpToGroup,
                        setActiveTags,
                        setDeadOnly,
                        deadCount,
                        setNotesFocusId,
                        setNotesOpen,
                        canUndo,
                        canRedo,
                        density,
                        favoritesEnabled,
                        glassEffects,
                        allGroupsCollapsed,
                        multiSelect,
                        starFilter,
                        railCollapsed,
                        recordVisit,
                        runUndo: () => { void runUndo(); },
                        runRedo: () => { void runRedo(); },
                        setViewMode,
                        setDensity,
                        toggleTheme,
                        setFavoritesEnabled,
                        setGlassEffects,
                        setOpenShortcuts,
                        handleOpenAddGroup,
                        startGroupSort,
                        setOpenAccount,
                        fetchSessions,
                        fetchAccountList,
                        setBookmarkOpen,
                        runLinkCheck,
                        toggleCollapseAll,
                        openNavCenter,
                        exitMultiSelect,
                        setMultiSelect,
                        setStarFilter,
                        setRailCollapsed,
                        clearVisits,
                    }}
                    bookmarkImport={{
                        open: bookmarkOpen,
                        onClose: () => setBookmarkOpen(false),
                        onImport: importBookmarks,
                        groups: groups,
                    }}
                    bulkBar={{
                        visible: multiSelect && sortMode === SortMode.None,
                        count: selectedIds.length,
                        groups: groups,
                        allTags: allTags,
                        onStar: bulkStar,
                        onTag: bulkTag,
                        onMove: groupId => { void bulkMove(groupId); },
                        onNormalizeUrls: () => void runBulkMaintenance("normalize"),
                        onRecheck: () => void runBulkMaintenance("recheck"),
                        onMarkAlive: () => void runBulkMaintenance("markAlive"),
                        onRefreshIcons: () => void runBulkMaintenance("icons"),
                        onDelete: () => {
                            if (selectedIds.length === 0) return;
                            setBulkDeleteOpen(true);
                        },
                        onFinish: exitMultiSelect,
                        onExit: exitMultiSelect,
                    }}
                    dupPrompt={dupPrompt}
                    onDupConfirm={() => {
                        const run = dupPrompt?.run;
                        setDupPrompt(null);
                        if (run) void run();
                    }}
                    onDupCancel={() => setDupPrompt(null)}
                    onJumpToSite={jumpToSite}
                    bulkDelete={{
                        open: bulkDeleteOpen,
                        count: selectedIds.length,
                        onConfirm: () => { void bulkDelete(); },
                        onClose: () => setBulkDeleteOpen(false),
                    }}
                    aiSuggest={{
                        open: aiSuggestOpen,
                        onClose: () => setAiSuggestOpen(false),
                        ai,
                        sites: aiSuggestSites,
                        groups: groups.map(g => g.name),
                        allTags,
                        onApply: applyAiTagSuggestions,
                    }}
                    aiAssistant={{
                        open: openAiAssistant,
                        onClose: () => setOpenAiAssistant(false),
                        // ⚠️ 引用必须稳定（上面的 useMemo），弹窗的读取 effect 依赖它
                        api: aiConfigClient,
                        ai,
                        onSaved: () => void ai.refresh(),
                        statusText: aiStatusText,
                    }}
                    tagManager={{
                        open: tagManagerOpen,
                        tags: allTags,
                        counts: tagCounts,
                        onDeleteTag: deleteTagWithUndo,
                        onRenameTag: renameTagWithUndo,
                        onMergeTags: (sources, target) => mergeTagsWithUndo(sources, target),
                        onAiSuggest: () => setAiSuggestOpen(true),
                        onClose: () => setTagManagerOpen(false),
                    }}
                />
                {/* 部署版本徽标（右下角）：记事本页是整屏覆盖，徽标会压在正文上，
                    打开时隐藏（公开分享页仍在 main.tsx 渲染）。 */}
                {!notesOpen && <BuildBadge />}
            </Box>
        </ThemeProvider>
            </AiContext.Provider>
         </NotifyContext.Provider>
        </AppConfigProvider>
    );
}

export default App;
