import { reportError } from "./utils/errorReporter";
import { prefetchOnIdle } from "./utils/lazyPrefetch";
import { installRum } from "./utils/rum";
import { dialogChunks } from "./utils/dialogChunks";
import {
    useState,
    useEffect,
    useMemo,
    useRef,
    useCallback,
    lazy,
    type SetStateAction,
} from "react";
import { NavigationClient } from "./API/client";
import { MockNavigationClient } from "./API/mock";
import { UNAUTHORIZED_EVENT } from "./API/transport";
import type { BootstrapData, Site } from "./API/http";
import { GroupWithSites } from "./types";
import { AppConfigProvider } from "./context/AppConfigContext";
import { NotifyContext } from "./context/NotifyContext";
import { setClipChipNotice } from "./utils/clipChipNotice";
import { useUIPrefs, RADIUS_PX } from "./context/uiPrefsStore";
import GroupNavRail from "./components/GroupNavRail";
// 弹窗/面板类组件按需加载：首屏用不到它们，拆出去能让主包小一大截
// （命令面板与书签导入已随 OverlayHost 一起搬走；命令条目的类型跟着
//  useAppCommands 走，App 这边连类型都不必留）
// 顶部那一排浮层（滚动进度条 / 维护横幅 / 分组分享 / 断网横幅 / 回到顶部 /
// 读屏播报区 / 限流倒计时 / 提示条 / 背景装饰层）整块搬到了
// components/app/AppOverlays.tsx（2026-11 D6）。
// 它们全是 fixed / absolute、脱离文档流、与页面骨架没有布局关系，所以能整块搬；
// 搬的时候一个节点都没动。九个组件的懒加载声明也跟着挂载点走了，别在这里找。
import AppOverlays from "./components/app/AppOverlays";
import { useOfflineBannerVisible } from "./hooks/useOfflineBannerVisible";
import type { CommandItem } from "./components/CommandPalette";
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
import type { BulkMaintenanceKind } from "./utils/bulkMaintenance";
import { useTagOpsActions } from "./hooks/useTagOpsActions";
import { useAiAssistant, useSiteAiMeta } from "./hooks/useAiAssistant";
import { AiContext } from "./context/AiContext";
import { useAppDialogs } from "./hooks/useAppDialogs";
import { useThemeController } from "./hooks/useThemeController";
import { useOverlayScrollLock } from "./hooks/useOverlayScrollLock";
import { useSortController } from "./hooks/useSortController";
import { useSiteCreator } from "./hooks/useSiteCreator";
import { useBookmarkImport } from "./hooks/useBookmarkImport";
import { iconCandidates } from "./utils/iconCache";
import { queueIconWarmup } from "./utils/iconBatch";
import { useSemanticSearch } from "./hooks/useSemanticSearch";
import { useSiteActions } from "./hooks/useSiteActions";
import { useGroupActions } from "./hooks/useGroupActions";
import { useUndoRedo } from "./hooks/useUndoRedo";
import { useCronErrorNotice } from "./hooks/useCronErrorNotice";
import { useImportPreviewBridge } from "./hooks/useImportPreviewBridge";
import { useAppCommands } from "./hooks/useAppCommands";
import { usePrefSync } from "./hooks/usePrefSync";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useViewportUi } from "./hooks/useViewportUi";
import {
    useGroupAccent,
    useGroupAnchorNav,
    useGroupReveal,
    useLinkCheck,
} from "./hooks/useNavSceneEffects";
import {
    wrapMutations,
    installOnlineListener,
    flushOfflineQueue,
    pendingCount,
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
// 「设置」的统一中心（2026-10-29）：一个弹窗装下原来那一列菜单动作，
// 桌面顶栏按钮与移动端底栏「更多」打开的都是它。九个面板在它内部再分一层 lazy，
// 只有被选中那一个才会真的下载（tests/navigationCenterLazyGuard.test.ts 盯着）。
//
// ⚠️ 统计 / 备份 / 回收站 / 审计这四个**不再有一级挂载点**（T02 已搬进中心的面板），
//    所以这里也不再为它们声明 lazy —— 它们的块由中心内部的面板层按需引入，
//    dialogChunks 里那几条预取入口指向的还是同一批模块。
// 中心的 prop 组装器（navCenterDialogProps.ts）与中心外壳（NavigationCenterDialog）
// 都收进 NavCenterDialogBundle 一块懒加载（外壳的 lazy 声明随之搬进 Bundle）：
// 组装器若从 App 静态引入，约 2.9 KB 会把首屏 gzip 余量压破 3% 棘轮（2026-11-01 实测）。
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
import { createNotesBridge, createNotesSiteLinkApi } from "./components/app/notesBridges";
// bootstrap 里「分组」之外的落地（配置 / 链接健康 / 星标标签合并）：整块在 components/app
import { applyBootstrapExtras } from "./components/app/applyBootstrapExtras";
import HeaderClock from "./components/HeaderClock";
import SiteListHeader from "./components/SiteListHeader";
import { loadPinyinMatcher } from "./utils/pinyin";
import {
    switchAccountBoundary,
} from "./utils/sessionBoundary";
import {
    domCardEnv,
    focusCardByDirection as focusCardByDirectionImpl,
    NAV_CARD_SELECTOR,
} from "./utils/cardFocus";
import { setSiteIndex } from "./utils/siteIndex";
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
// 加载态直接用 components/Spinner（自带样式，首屏已有），不再单独 lazy 一个骨架屏组件：
// 那张「假卡片骨架」2026-11-06 按用户反馈退场；2026-12-20 用户明确要求恢复**列表加载骨架**
// （components/SiteListSkeleton，静态 import 进首屏 —— loading 正是首屏可能撞上的状态，懒块
// 会在最该出现时多一次往返）。它只替换下面的列表 loading 分支：index.html 的启动圆环与
// LoginScreen 的认证检查态仍用 <Spinner />。
// 断网提示 / 维护横幅 / 提示条 / 限流条的懒加载与常驻决定，都跟着挂载点搬到了
// components/app/AppOverlays.tsx（每条为什么 lazy、为什么常驻，注释一起搬过去了）。
// ⚠️ 维护横幅那条「别改回 lazy」的结论仍然有效，只是现在写在那边。
// 登录页是 lazy chunk（见 components/LoginScreen.tsx）：它不进首屏包，但登录页本身
// 是首屏 —— 所以配合下面的「预热」，让它的 chunk 与认证检查那次请求并行下载：
// 等 chunk 到位时正好渲染，用户感觉不到多等一次。
// （备份面板已收进「设置」中心，不再在此声明一级 lazy；它的块由中心内部面板层按需引入）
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
// 整页级转圈：全站只有一个实现（40px 内联 SVG 环，规格是 index.html 文档头那条
// `.bs-spinner` —— 全站唯一一处定义，React 侧靠同一个类名复用它）。
// 是 SVG 描边环、不是 CSS border 环：border 环不被 Chrome 算作内容绘制，会让首屏
// FCP 失去锚点（32.4.0 CI 红过一次，理由记在 index.html 的注释里）。
// 2026-11-06 之前这里用的是 MUI 的
// <CircularProgress>（SVG 弧线），跟启动占位那个环是两种观感 ——
// 用户的原话是「两个转圈不一样统一一下」，别再把 CircularProgress 用回整页加载态。
// ⚠️ 2026-12-20 起 App 自己**不再直接用 <Spinner />**：列表 loading 分支换回
// 布局同构骨架 <SiteListSkeleton />（见该文件头注）。整页级转圈的仅存调用点是
// LoginScreen（认证检查态 + 懒块兜底），tests/spinnerUnified.test.ts 按这个钉住。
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

    // 真实用户性能采集：挂一次，页面隐藏时发一次；失败静默。
    useEffect(() => installRum(), []);

    // D2 双向绑定：把站点列表喂给模块级索引，记事本那边 `[[站名]]` 才认得出来。
    // 只存 id / name / url 三个字段的最小快照 —— 索引只用于「名字/网址匹配」，
    // 存整个 Site 对象会让这份模块级引用拖住整棵 groups 树不释放。
    useEffect(() => {
        const flat = groups.flatMap(g =>
            (g.sites ?? []).map(s => ({ id: s.id, name: s.name || "", url: s.url || "" }))
        );
        setSiteIndex(flat);
    }, [groups]);


    // 新增认证状态（这两个开关留在 App：useSites 的鉴权失败回调比账号 hook 更早用到它们的 setter）
    const [isAuthRequired, setIsAuthRequired] = useState(false);
    const [isAuthenticated, setIsAuthenticated] = useState(false);

    // 首运行向导：登录后库里一个分组都没有时弹一次。写一次性标记，
    // 以后把分组删空也不会再弹（否则清理数据会被当新用户）。
    const FIRST_RUN_KEY = "navihive:firstRunDone";
    const [showFirstRun, setShowFirstRun] = useState(false);
    useEffect(() => {
        if (loading || !isAuthenticated || groups.length > 0) return;
        try {
            if (localStorage.getItem(FIRST_RUN_KEY) === "1") return;
        } catch {
            /* 隐私模式下 localStorage 可能不可写：仍然弹，关闭时再尝试写 */
        }
        setShowFirstRun(true);
    }, [loading, isAuthenticated, groups.length]);
    const dismissFirstRun = () => {
        setShowFirstRun(false);
        try {
            localStorage.setItem(FIRST_RUN_KEY, "1");
        } catch {
            /* 写不进去就下次再弹，不影响本次关闭 */
        }
    };
    const importFromFirstRun = () => {
        dismissFirstRun();
        setBookmarkOpen(true);
    };
    const addGroupFromFirstRun = () => {
        dismissFirstRun();
        handleOpenAddGroup();
    };
    // 懒弹窗块的空闲预取（2026-10-17 首开延迟排查）：首屏渲染完、浏览器空闲时，
    // 按「常用优先」把「设置」菜单、卡片菜单与各弹窗的块逐个备齐 ——
    // 用户第一次点击任何按键都不用再现场等块下载（详见 utils/lazyPrefetch.ts 头注）。
    // 只在登录后跑：访客视图用不到管理弹窗，白下载。
    useEffect(() => {
        if (!isAuthenticated) return;
        prefetchOnIdle([
            ["navigationCenter", dialogChunks.navigationCenter],
            ["siteCardContextMenu", dialogChunks.siteCardContextMenu],
            ["addSite", dialogChunks.addSite],
            ["siteSettings", dialogChunks.siteSettings],
            ["settings", dialogChunks.settings],
            ["stats", dialogChunks.stats],
            ["backup", dialogChunks.backup],
            ["recycle", dialogChunks.recycle],
            ["shortcuts", dialogChunks.shortcuts],
            ["editGroup", dialogChunks.editGroup],
            ["account", dialogChunks.account],
            ["audit", dialogChunks.audit],
            ["aiAssistant", dialogChunks.aiAssistant],
            ["tagManager", dialogChunks.tagManager],
            ["groupShare", dialogChunks.groupShare],
            ["bookmarkImport", dialogChunks.bookmarkImport],
            ["importPreview", dialogChunks.importPreview],
            ["commandPalette", dialogChunks.commandPalette],
            // 第二轮排查补进的小件：首次触发（删除确认 / 首个 toast / 多选 / AI 建议 /
            // 注销账号 / 标签栏）原本要现场等 1 个 RTT，登录后错峰备齐即 0 请求。
            ["confirm", dialogChunks.confirm],
            ["snackbar", dialogChunks.snackbar],
            ["bulk", dialogChunks.bulk],
            ["aiSuggest", dialogChunks.aiSuggest],
            ["deleteAccount", dialogChunks.deleteAccount],
            ["tagBar", dialogChunks.tagBar],
            // 记事本整块最贵（357KB + 编辑器 + markdown），刻意排最尾：
            // 只在前面那些常用小件都备齐、且浏览器确实闲下来之后才取，不跟首屏抢带宽；
            // 桌面 hover 笔记按钮已能提前取，这里兜底「开了页面没碰过按钮」的路径。
            ["notesOverlay", dialogChunks.notesOverlay],
        ]);
    }, [isAuthenticated]);

    // 「这一轮会话里到底有没有登录过」。
    // 鉴权失败时（bootstrap 401）要调 logout 把服务端会话吊销 —— 但从未登录过的访客
    // 打开页面同样是 401，这时候去 logout 只会给我们自己再制造一条 401：
    // 浏览器控制台上三条红色报错里有两条就是这么来的，看起来像崩了，其实只是没登录。
    const hadSessionRef = useRef(false);

    // bootstrap?full=1 有没有顺带把「我是谁」「恢复密钥配没配」带回来。
    // 带回来了，启动就少两次请求（见下面 applyRemoteExtras 与 useAccountSession）。
    // 放在 App 是因为写它们的是 applyRemoteExtras（useSites 那一侧），
    // 读它们的是 useAccountSession —— 两边得看同一个引用。
    const identityFromBootstrapRef = useRef(false);
    const recoveryFromBootstrapRef = useRef(false);
    const setIsAuthenticatedTracked = (value: SetStateAction<boolean>) => {
        // 没法从 updater 里判断登录态，但函数式更新必然发生在「当前已登录」的前提下
        if (value !== false) hadSessionRef.current = true;
        setIsAuthenticated(value);
    };

    // 「界面已经停在登录页了吗」的同步镜像。
    // 给 401 的处置函数当幂等判据用：并发 401 会连发多个事件，而那个函数是用
    // 空依赖注册的监听器，闭包里读不到最新的 isAuthRequired —— 只能读 ref。
    const authRequiredRef = useRef(false);
    useEffect(() => {
        authRequiredRef.current = isAuthRequired;
    }, [isAuthRequired]);

    /**
     * 认证失败的**唯一**处置口：bootstrap 加载失败（useSites 的 onAuthFail）与
     * 任意接口的 401 广播（见下面的监听器）都走这里。
     *
     * 为什么要有它（2026-10-28）：原来「回登录页」只挂在 bootstrap 这一条链路上，
     * 令牌过期之后点任何按钮都只弹同一句 toast，界面永远停在原地，用户以为卡死了。
     * 现在 client 在任何 401 上都会广播 navihive:unauthorized，由这里统一收口。
     *
     * 幂等：已经在登录页就什么都不做 —— 否则并发 401 会重复 setState，
     * 还会重复发 logout（那条请求带着已失效的令牌，必然又是一条 401）。
     */
    function handleAuthFailure() {
        if (authRequiredRef.current) return;
        authRequiredRef.current = true;
        // 只有登录过的人才需要吊销会话；没登录过的那次 401 本来就是正常答复
        // 登出是网络请求，认证已失败的收尾流程不等它（内部自带失败兜底）
        if (hadSessionRef.current) void api.logout();
        setIsAuthRequired(true);
        setIsAuthenticatedTracked(false);
    }

    // 401 的统一触发点：client 是纯传输层，不该知道「登录页」是什么，只广播事件。
    // 挂一次就够 —— handleAuthFailure 读的都是 ref，不需要因为状态变化重新注册。
    useEffect(() => {
        window.addEventListener(UNAUTHORIZED_EVENT, handleAuthFailure);
        return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleAuthFailure);
        // 只在挂载时注册：handleAuthFailure 每次渲染都是新函数，进 deps 会反复摘挂监听器
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);


    // 配置域：设置弹窗 / 管理员凭据 / WebDAV 备份配置的整套状态，
    // 搬到了 hooks/useConfigController（写逻辑在 useSiteSettings）。
    // 解构出来的变量名与抽取前完全一致，下面几百行引用无需改动。
    // ⚠️ accent 之所以留在这一簇里，是因为 useThemeController 紧接着就要读它 ——
    //    主题 hook 的调用点比 useSiteSettings 靠前得多，挪走就引用不到了。
    const {
        configs,
        setConfigs,
        tempConfigs,
        setTempConfigs,
        openAccount,
        setOpenAccount,
        savingAuth,
        setSavingAuth,
        savingConfig,
        setSavingConfig,
        setAccentPreview,
        accent,
        webdavConfig,
        setWebdavConfig,
        authUsername,
        setAuthUsername,
        authCurrentPassword,
        setAuthCurrentPassword,
        authNewPassword,
        setAuthNewPassword,
        applyConfigs,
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
        viewMode,
        setViewMode,
        density,
        setDensity,
    favoritesEnabled,
    setFavoritesEnabled,
    glassEffects,
    setGlassEffects,
    liteMode,
    setLiteMode,
    offlineFull,
    setOfflineFull,
    iconPrivacy,
    setIconPrivacy,
    auxRailEnabled,
    setAuxRailEnabled,
    visits,
    recordVisit,
        clearVisits,
        radius,
        setRadius,
        fontScale,
        setFontScale,
        deadLinks,
        setDeadLinks,
        searchHistory,
        pushSearchHistory,
        clearSearchHistory,
        starred,
        setStarredMany,
        tags,
        setSiteTags,
        addTagsToMany,
        removeTagFromAll,
        applyTagOps,
        forgetSites,
        allTags,
        tagCounts,
        railCollapsed,
        setRailCollapsed,
        pinyinSearch,
        setPinyinSearch,
        restoreLocalPrefs,
        prefSync,
        setPrefSync,
        mergeRemotePrefs,
        mergeRemoteVisits,
        markVisitsSynced,
        setPrefsAccountUid,
    } = useUIPrefs();


    // 拼音搜索：开关打开后才按需加载词典（约 28KB 的独立 chunk），加载完刷新一次筛选
    const [pinyinReady, setPinyinReady] = useState(false);
    useEffect(() => {
        if (!pinyinSearch) {
            setPinyinReady(false);
            return;
        }
        let cancelled = false;
        // 词典是 28KB 的独立 chunk，首开还要建索引。等一帧再加载，让开关先画出来——
        // 否则「点下去到看见开关动」之间会夹着这段工作，观感就是点了卡一下。
        // （不能改成打开设置弹窗就预加载：那会让从没开过拼音的人也白白下载这个 chunk。）
        const timer = window.setTimeout(() => {
            void loadPinyinMatcher().then(() => {
                if (!cancelled) setPinyinReady(true);
            });
        }, 0);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [pinyinSearch]);
    const usePinyin = pinyinSearch && pinyinReady;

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
        commandOpen,
        openShortcuts,
        bookmarkOpen,
        tagManagerOpen,
        dupPrompt,
        setCommandOpen,
        setOpenShortcuts,
        setBookmarkOpen,
        setTagManagerOpen,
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
        navCenterOpen,
        setNavCenterOpen,
        activeGroupId,
        headerCompact,
        mobileGroupsAnchor,
        setMobileGroupsAnchor,
        groupsAnchorFromTop,
        setGroupsAnchorFromTop,
        handleMenuOpen,
        handleMenuClose,
        handleExitMobileViewport,
        handleExitGroupsButtonViewport,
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
        isAuthChecking,
        loginError,
        loginLoading,
        recoveryConfigured,
        setRecoveryConfigured,
        currentUser,
        setCurrentUser,
        invite,
        deleteAccountOpen,
        setDeleteAccountOpen,
        deleteAccountPassword,
        setDeleteAccountPassword,
        deleteAccountBusy,
        accountList,
        sessions,
        inactivePolicy,
        handleRegister,
        handleCreateInvite,
        fetchAccountList,
        handleSaveInactivePolicy,
        handleExemptUser,
        handleSweepInactive,
        fetchSessions,
        handleRevokeSession,
        handleRevokeOthers,
        handleDeleteAccount,
        checkAuthStatus,
        handleLogin,
        handleRecover,
        handleGenerateRecoveryKey,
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
    //
    // 只在「系统要求减动效 + 自己还没开清爽模式 + 从没提醒过」时说一次：
    // 这块-reactive CSS 已经帮他们把动画降下来了，但毛玻璃、头像模糊这些合成开销
    // 还得靠清爽模式才能省掉 —— 而那个开关埋在设置深处，不提一句多数人永远不会发现。
    useEffect(() => {
        try {
            if (typeof window.matchMedia !== "function") return;
            if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
            if (liteMode) return;
            if (localStorage.getItem("navihive:hintedLiteMode") === "1") return;
            localStorage.setItem("navihive:hintedLiteMode", "1");
            notify("检测到系统偏好「减少动效」，可在设置里开启清爽模式省电", "info", 8000);
        } catch {
            // 隐私模式下 localStorage 写不进去，提示没出现也不影响使用
        }
    }, [liteMode, notify]);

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

    // 离线期间入队的写入，恢复连接后自动重放；重放完顺手后台刷新一次本地数据。
    // 收敛入口：本次会话只要已经落地过一份 bootstrap（groupsRef 非空），重放只是把
    // 本地乐观写入补到服务端，再刷一次纯属多余 —— 上游去重后虽然连 groups 引用都不换，
    // 但 onRemoteExtras 仍会重算配置 / 偏好，整树白重渲染一遍。挂载期那几条刷新源
    // 交错落地正是抖动的来源，这里能少一条是一条。真需要刷时仍走 fetchData 的
    // 请求序号 + in-flight 闸门，不会各发各的请求。
    useEffect(() => {
        installOnlineListener(api as unknown as MutationApi, (done) => {
            notify(`已恢复连接，自动同步了 ${done} 项离线改动`, "success");
            if (groupsRef.current.length > 0) return;
            void fetchDataRef.current({ silent: true });
        });
    }, [notify]);

    // 启动时就绪：若联网且仍有上次离线排队的改动（典型场景：离线时排队 → 关标签页 →
    // 联网后重新打开），此刻浏览器已处于 online、不会再触发 online 事件，这里主动重放一次
    useEffect(() => {
        if (typeof navigator === "undefined" || !navigator.onLine) return;
        if (pendingCount() === 0) return;
        // 启动重放是尽力而为：失败不打断首屏（保持原有火忘语义，显式 void 标注）
        void flushOfflineQueue(api as unknown as MutationApi).then(done => {
            if (done > 0) {
                notify(`已自动同步 ${done} 项离线改动`, "success");
                if (groupsRef.current.length > 0) return;
                void fetchDataRef.current({ silent: true });
            }
        });
    }, [notify]);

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
    const bulkMaintenanceRef = useRef(false);
    const runBulkMaintenance = useCallback(
        async (kind: BulkMaintenanceKind) => {
            if (bulkMaintenanceRef.current || selectedIds.length === 0) return;
            bulkMaintenanceRef.current = true;
            try {
                const { runBulkMaintenance: run } = await import("./utils/bulkMaintenance");
                await run(kind, {
                    selectedIds,
                    groupsRef,
                    api,
                    setGroups,
                    setDeadLinks,
                    iconApi: configs["site.iconApi"] || "",
                    notify,
                    handleError,
                });
            } catch (error) {
                handleError("批量维护失败：" + (error as Error).message);
            } finally {
                bulkMaintenanceRef.current = false;
            }
        },
        [selectedIds, groupsRef, setGroups, setDeadLinks, configs, notify, handleError]
    );

    // ---- 标签重命名 / 合并 ----
    // 改一个标签会同时动几十张卡片，所以走「整份写回 + 提示条上给一次撤销」，
    // 不做逐条修改（逐条改到一半失败就是半改名状态，没法收拾）。
    const { renameTagWithUndo, mergeTagsWithUndo } = useTagOpsActions({
        tags,
        applyTagOps,
        setActiveTags,
        notify,
    });

    // ---- AI 助手 ----
    // 默认关、配置不全时 ready 为 false，界面上所有 AI 入口都只是置灰并在旁边写清原因。
    const ai = useAiAssistant({ api });
    const aiStatusText = useMemo(() => {
        const st = ai.status;
        if (!st) return "";
        if (!st.enabled) return "未启用";
        if (st.problem) return st.problem;
        const provider = st.provider === "workers-ai" ? "Workers AI" : "OpenAI 兼容接口";
        return `已就绪（${provider} · ${st.textModel}）· 已建语义索引 ${st.embedded} 条`;
    }, [ai.status]);

    // ⚠️ 必须 memo：AI 弹窗的「打开时读一次配置」effect 把 api 放进依赖数组，
    // 每次渲染新建对象的话，**任何一次 App 重渲染都会让它重跑一遍**——
    // 表现为顶部加载条反复闪 + /api/configs 被打爆（实测背景页面滚动 3.5 秒
    // 发了 157 次）。弹窗开着时把滚动条拖到两头，滚动链穿透到背景页面
    // （MuiDialog 默认 disableScrollLock:true，见 useThemeController），
    // 背景一滚 App 就重渲染，于是用户看到「滑到顶部或底部会出现加载条」。
    const aiConfigClient = useMemo(
        () => ({
            // 只给读写配置这两个方法：AI 弹窗不该摸到别的 API
            getConfigs: () => api.getConfigs(),
            // 加密键按需单条取（服务端不再随 getConfigs 批量下发密钥明文）
            getConfig: (key: string) => api.getConfig(key),
            setConfigs: (configs: Record<string, string>) => api.setConfigs(configs),
        }),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- api 是模块级单例，列进来是为了 api 被整体替换时能重算 —— 删掉反而会掩盖替换
        [api]
    );

    // 语义搜索用原始输入（不小写、不拆词）：模型见到的是用户真正打的那句话
    const aiQuery = searchQuery.trim();

    // 往下传给卡片的那份：只含「能不能补全」三个字段，引用稳定
    const siteAi = useSiteAiMeta(ai);

    const [aiSuggestOpen, setAiSuggestOpen] = useState(false);
    // ---- AI 语义搜索 / 标签建议域 ----
    // 开关、命中、提示、忙碌四个状态 + 两个 effect（关掉清空 / 防抖重搜）
    // + 两个回调（建索引 / 应用标签建议）全在 useSemanticSearch 里；
    // 合并标签的纯计算在 utils/tagOps.ts 的 applyTagSuggestions（有单测）。
    // 返回值沿用原来的变量名与回调名，下面的 JSX 一行都不用改。
    const {
        openAiAssistant,
        setOpenAiAssistant,
        aiSuggestSites,
        semanticSearch,
        setSemanticSearch,
        semanticHits,
        semanticNote,
        semanticBusy,
        buildSemanticIndex,
        applyAiTagSuggestions,
    } = useSemanticSearch({
        ai,
        query: aiQuery,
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
        sortMode,
        currentSortingGroupId,
        draggingSite,
        startGroupSort,
        startSiteSort,
        cancelSort,
        handleDragEnd,
        nudgeGroup,
        handleSiteSortDragOver,
        handleSiteSortDragEnd,
        handleSiteDragStart,
        handleSiteDragCancel,
        handleSaveGroupOrder,
        handleSaveSiteOrder,
        handleSaveSiteSort,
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
        openAddGroup,
        openAddSite,
        newSite,
        setNewSite,
        showNewSitePassword,
        setShowNewSitePassword,
        creatingSite,
        handleOpenAddGroup,
        handleCloseAddGroup,
        handleCreateGroup,
        handleOpenAddSite,
        handleCloseAddSite,
        handleSiteInputChange,
        handleFetchNewSiteIcon,
        handleCreateSite,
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

    // bookmarklet：/?add=<url>&name=<title> 直接进「新增网站」并预填。
    // 只在登录后处理（未登录时参数留着，登录回来再消费）；处理完清掉参数，
    // 避免刷新重复弹窗。
    useEffect(() => {
        if (!isAuthenticated) return;
        const params = new URLSearchParams(window.location.search);
        const add = params.get("add");
        if (!add) return;
        let parsed: URL;
        try {
            parsed = new URL(add);
        } catch {
            return;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
        const title = params.get("name") || "";
        // 必须落到一个具体分组：没有分组时先不弹新增（用户需要先建组）。
        const targetGroup = groups[0]?.id;
        if (typeof targetGroup !== "number") return;
        handleOpenAddSite(targetGroup, { url: parsed.toString(), ...(title ? { name: title } : {}) });
        params.delete("add");
        params.delete("name");
        const next = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
        window.history.replaceState(null, "", next);
    }, [isAuthenticated, groups, handleOpenAddSite]);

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

    // ---- 分组分享（2026-10-11 阶段④）----
    const [shareGroupId, setShareGroupId] = useState<number | null>(null);
    const shareGroupName = useMemo(
        () => groups.find(g => g.id === shareGroupId)?.name ?? "",
        [groups, shareGroupId]
    );
    const handleShareGroup = useCallback((groupId: number) => {
        setShareGroupId(groupId);
    }, []);

    // ---------- 记事本 ----------
    //
    // ⚠️⚠️ 这里**刻意不调 useNotes**（2026-10-06 改的）：hooks 不能异步调用，
    // 只要 App 顶层调了它，整个 hook（连带 notes / recycle 的数据层与全部文案）
    // 就都进了首屏包 —— 哪怕面板还没打开过。
    // 现在改成：hook 与视图一起塞在 lazy 的 NotesOverlay 里，
    // 打开记事本才下载那个 chunk；App 这边只留一个「条数」数字给顶栏菜单显示。
    const [notesOpen, setNotesOpen] = useState(false);
    /**
     * 打开记事本时要直接跳过去的那条笔记（D2：站点设置里点「相关笔记」）。
     * 空 = 照常打开（选中上次那条）。
     */
    const [notesFocusId, setNotesFocusId] = useState<number | null>(null);
    /** 顶栏菜单上那个「记事本（N）」的 N。进面板时由 NotesOverlay 回报。 */
    const [notesCount, setNotesCount] = useState(0);
    /** 命令面板里的笔记条目：只在面板打开时拉一次，不拖首屏 */
    const [paletteNotes, setPaletteNotes] = useState<Array<{ id: number; title: string }>>([]);
    /** 命令面板的分组/标签/失效命令：打开面板时才从懒块加载 */
    const [paletteJumps, setPaletteJumps] = useState<CommandItem[]>([]);

    // 记事本打开期间给 <html> 打标记，交给 index.css 把背景主页面整块停绘。
    //
    // 为什么需要：NotesOverlay 只是 `{notesOpen && ...}` 叠加的一层 fixed div，
    // 不是 Portal / MUI Modal —— 底下的 .nav-root 全程留在 DOM 里，
    // content-visibility:auto 的 420px 占位、navCardIn 的透明 backwards 帧、
    // 以及 scrollbar-gutter 那道缝里漏出来的主界面都照常跑（笔记界面下半部的
    // 方形白块 + 三根窄竖条就是这么来的）。
    //
    // ⚠️ 根因边界：上游 setGroups / applyConfigs 的全量替换**只造成重渲染，不是重挂载**
    // （NotesOverlay 的 ChunkBoundary 与 ThemeProvider 都复用同一实例，ref/state 不清空）。
    // 这里停绘针对的是「始终在 DOM 里的背景层」，不是靠重挂载把谁的状态刷掉；
    // 全量替换本身只造成重渲染，白块 / 灰点 / 卡片空白是它下游的条件分支切换与层级错位。
    //
    // 用 visibility:hidden 而不是 display:none：后者会丢滚动位置、让分组的
    // IntersectionObserver 复位，关掉笔记后主页面必须从原处接着显示。
    // 只改这一个属性，useOverlayScrollLock 管的 html overflow / padding / gutter
    // 完全不碰，关闭时属性一摘，visibility 与滚动位置一起复原。
    useEffect(() => {
        const root = document.documentElement;
        if (notesOpen) {
            root.setAttribute("data-notes-open", "");
        } else {
            root.removeAttribute("data-notes-open");
        }
        return () => root.removeAttribute("data-notes-open");
    }, [notesOpen]);

    /**
     * 记事本里「这篇笔记属于哪个站点」的反查（#477 双向绑定的笔记那一侧）。
     *
     * 四个字段的实现整段在 components/app/notesBridges.ts（2026-11 D6）：
     * 站名直接查内存里的分组树、不发请求，跳转复用 jumpToSite 这些取舍都写在那儿。
     * 这里只负责「引用什么时候重算」—— 依赖与搬家前完全一致。
     */
    const notesSiteLinkApi = useMemo(
        () =>
            createNotesSiteLinkApi({
                groups,
                closeNotes: () => setNotesOpen(false),
                jumpToSite,
                refetchSites: () => void fetchDataRef.current({ silent: true }),
            }),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- api 是模块级单例，列进来是为了 api 被整体替换时能重算 —— 删掉反而会掩盖替换
        [groups, jumpToSite, api]
    );

    // cron 失败留痕的「启动只提示一次」留在首屏（后台任务失败不能等用户打开设置）
    useCronErrorNotice(configs, notify);
    // 预览桥留在首屏：预览框套在 ChunkBoundary 里，块取不到时只坏这个弹窗。
    const { importPreview, requestImportPreview, closeImportPreview } = useImportPreviewBridge();


    // 搜索与筛选的派生链：整段搬到 hooks/useSiteSearch.ts
    // （关键词 → 检索索引 → 高级语法 → 语义叠加 → 星标/标签/失效 → 渲染上限 → 常用置前）
    const {
        query,
        advancedQuery,
        clearAllFilters,
        toggleActiveTag,
        deadCount,
        favoritesGroup,
        facets,
        matchedCount,
        searchTruncated,
        searchExpanded,
        expandAllResults,
        collapseAllResults,
        currentGroupSites,
        reduceEntryAnimation,
        renderedCount,
        flatResults,
        dropdownOpen,
        historyOpen,
        openResult,
        applyHistoryTerm,
        displayedGroups,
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

    // 命令面板打开时才拉最近笔记；站点命令已在 useAppCommands 里。
    // 关掉不清理：再次打开直接用缓存，避免每次 Ctrl+K 都发一次请求。
    useEffect(() => {
        if (!commandOpen) return;
        let cancelled = false;
        void api
            .listNotes({ summary: true, limit: 50 })
            .then(rows => {
                if (cancelled) return;
                setPaletteNotes(
                    rows
                        .filter(
                            (note): note is typeof note & { id: number } =>
                                typeof note.id === "number"
                        )
                        .map(note => ({ id: note.id, title: note.title || "无标题笔记" }))
                );
            })
            .catch(() => {
                if (!cancelled) setPaletteNotes([]);
            });
        return () => {
            cancelled = true;
        };
    }, [commandOpen]);

    // 分组/标签/失效命令只在面板打开时加载；首屏不为这组字符串买单。
    useEffect(() => {
        if (!commandOpen) return;
        let cancelled = false;
        void import("./utils/jumpCommands").then(({ buildJumpCommands }) => {
            if (cancelled) return;
            setPaletteJumps(
                buildJumpCommands({
                    groups,
                    allTags,
                    jumpToGroup,
                    setActiveTags,
                    setDeadOnly,
                    deadCount,
                })
            );
        });
        return () => {
            cancelled = true;
        };
    }, [commandOpen, groups, allTags, jumpToGroup, setActiveTags, setDeadOnly, deadCount]);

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

    // 命令面板：站点跳转 + 常用操作，键盘党不用摸鼠标。
    // 条目本身搬到 hooks/useAppCommands.ts —— App 只把动作传进去，
    // 「哪条命令叫什么、按下去跑什么」由那边统一维护。
    const commands = useAppCommands({
        groups,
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
    });

    const commandsWithNotes = useMemo<CommandItem[]>(
        () => [
            // 跳转命令（分组/标签/失效）与笔记都放前面：默认 9 行、最多 18 行，
            // 站点+动作很容易把它们挤出首屏；按标题搜时 rankCommands 会重排。
            ...paletteJumps,
            ...paletteNotes.map(note => ({
                id: `note-${note.id}`,
                label: note.title,
                hint: "笔记",
                section: "笔记",
                keywords: "note 笔记",
                run: () => {
                    setCommandOpen(false);
                    setNotesFocusId(note.id);
                    setNotesOpen(true);
                },
            })),
            ...commands,
        ],
        [commands, paletteJumps, paletteNotes, setCommandOpen]
    );

    // 顶栏 / 底栏的「新增」主按钮：默认开「新增网站」。
    // 落到哪个分组按「当前正在看的那个」算 —— 以前固定挂到第一个分组，
    // 用户滚到第三个分组点新增，卡片却出现在列表最上面，等于白找一趟。
    // 没有正在看的分组（刚打开、或者左栏没启用）就退回第一个；
    // 一个分组都还没有时，退回到「新增分组」——不然点了没反应。
    const handleQuickAdd = useCallback(() => {
        const current =
            activeGroupId === null
                ? undefined
                : groups.find(g => g.id === activeGroupId && g.id !== undefined);
        const target = current ?? groups.find(g => g.id !== undefined);
        if (target) {
            handleOpenAddSite(target.id as number);
            return;
        }
        handleOpenAddGroup();
    }, [groups, activeGroupId, handleOpenAddSite, handleOpenAddGroup]);

    // 中心「账号与安全」屏激活时拉会话 / 账号清单。
    // 原来这些是在打开独立弹窗时拉的；迁入中心后中心接管了「打开」语义，
    // 所以把这次拉取钩子挂在这里，避免这一屏进去看到空数据。
    const handleAccountActivate = useCallback(() => {
        void fetchSessions();
        void fetchAccountList();
    }, [fetchSessions, fetchAccountList]);

    /**
     * 站外「一键收藏」深链（浏览器扩展用）：`?add-site=<base64url>` 直接开新增弹窗并填好。
     *
     * 为什么等 groups 到了才动手：分组列表是异步拉的，参数一进来就开弹窗的话，
     * 落点分组只能瞎猜一个。所以这里把 groups 放进依赖，分组没到就什么都不做
     * （参数也留着），分组一到位就兑现 —— 兑现完立刻抹掉参数，刷新不会再来一次。
     *
     * 落在哪个分组与「新增」主按钮同规则：当前正在看的那个，没有就第一个。
     */
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const wantsAdd = params.has("add-site");
        const wantsShare = params.get("share-target") === "1";
        if (!wantsAdd && !wantsShare) return; // 普通首访不加载深链解析器
        const current =
            activeGroupId === null
                ? undefined
                : groups.find(g => g.id === activeGroupId && g.id !== undefined);
        const target = current ?? groups.find(g => g.id !== undefined);
        if (!target) return; // 分组还没加载出来：参数留着，等下一次
        let cancelled = false;
        void Promise.all([
            wantsAdd ? import("./utils/addSiteDeepLink") : Promise.resolve(null),
            wantsShare ? import("./utils/shareTarget") : Promise.resolve(null),
        ]).then(([deep, share]) => {
            if (cancelled) return;
            const prefill = deep?.readAddSitePrefill(location.search) ?? null;
            if (prefill) {
                handleOpenAddSite(target.id as number, prefill);
                deep?.clearAddSiteParam();
                return;
            }
            const shared = share?.readShareTargetPrefill(location.search) ?? null;
            if (shared) {
                handleOpenAddSite(target.id as number, shared);
                share?.clearShareTargetParams();
            }
        });
        return () => {
            cancelled = true;
        };
    }, [groups, activeGroupId, handleOpenAddSite]);

    // 「新增」按钮上的目标分组名：让用户点之前就知道卡片会落到哪
    const quickAddTargetName = useMemo(() => {
        const current =
            activeGroupId === null
                ? undefined
                : groups.find(g => g.id === activeGroupId && g.id !== undefined);
        const target = current ?? groups.find(g => g.id !== undefined);
        return target?.name ?? "";
    }, [groups, activeGroupId]);

    // 方向键在卡片之间移动焦点（按几何位置找同行/同列的邻居）
    const focusCardByDirection = (dir: "left" | "right" | "up" | "down") => {
        const env = domCardEnv();
        // V4 之后 Tab 停在卡片里那个真 <a> 上（外壳 div 的 data-nav-card 降到
        // tabIndex={-1}，只留给方向键的程序聚焦），activeElement 因此**不带**
        // data-nav-card 了 —— 不往回找一层的话，`focusCardByDirection` 会把它当成
        // 「当前没有卡片被聚焦」，一按方向键焦点就甩回第一张卡。
        const active = env.active as HTMLElement | null;
        const card = active?.closest?.(NAV_CARD_SELECTOR) as HTMLElement | null;
        return focusCardByDirectionImpl(dir, { cards: env.cards, active: card ?? env.active });
    };

    // 全局键盘（「/」聚焦搜索框 / Ctrl+Z 撤销 / 1~9 打开第 N 条 / 「?」说明表 / 方向键导航）
    // 与「点面板外收起」整套搬到 hooks/useGlobalShortcuts —— 那 100 多行里有 6 条守卫
    // （正在输入时不拦、有弹窗 / 菜单开着时不拦、搜索态下 1~9 优先开结果……），
    // 原先一条用例都没有；搬出来之后能用 jsdom 派真键盘事件把它们钉住
    // （见 tests/globalShortcuts.dom.test.tsx）。
    useGlobalShortcuts({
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
        focusCardByDirection,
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

    // 渲染登录页面
    // 预热登录页：本地没有可用令牌时，这次启动大概率要走到登录页。
    // 趁认证检查那次请求还在飞就把 chunk 拉下来，两边并行，登录页就不多等一次。
    // 有令牌（已登录 / 记住我）时完全不拉 —— 不能让常用路径为一个用不上的组件付流量。
    useEffect(() => {
        if (!api.isLoggedIn()) void import("./components/LoginForm");
        // 只在挂载时判断一次：这是「本次启动要不要预热」的问题，不是跟着状态变的
    }, []);

    // 图标批量取：首屏十几个 <img> 各发一次 /api/icon，在这条链路上就是十几次
    // 1~3 秒的固定往返（实测 10 字节的接口 TTFB 3.85 秒）。这里改成**一次**请求
    // 把它们都取回来；卡片会等这一批而不是自己先发（见 utils/iconBatch 与 useSiteIcon），
    // 否则同一批图标要下两遍，请求数一点没少。
    // 只在数据真的换代时才补一批（putIconBlob 会跳过本地已有的，所以重复调用不花钱）；
    // 隐私模式下一条都不发 —— 那个开关的意思就是「别让第三方知道有人在访问」。
    useEffect(() => {
        if (iconPrivacy) return;
        const iconApi = configs["site.iconApi"] || "";
        const candidates: string[] = [];
        for (const group of groups) {
            for (const site of group.sites) {
                for (const c of iconCandidates({ icon: site.icon, url: site.url }, iconApi)) {
                    candidates.push(c);
                }
            }
        }
        // 走 queueIconWarmup 而不是「立刻发一批」：它把这一帧里所有卡片登记的候选
        // 合成**一个**请求（详见 utils/iconBatch）。卡片自己也会登记，这里登记的是
        // 同样的地址、会互相跳过，所以不会多出一个请求；
        // 而「数据先到、卡片还没渲染」那种时序下，是这里先发、卡片等着 —— 反正只发一次。
        queueIconWarmup(candidates);
    }, [groups, iconPrivacy, configs]);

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

    // ---- 「设置」统一中心的入参（2026-11 D6）----
    // 80 个字段全是本组件里的名字。原先这坨字面量内联在
    //   <NavCenterDialogBundle args={{ … }} />
    // 里面，把那段 JSX 的结构（ChunkBoundary 套 Bundle）整个埋掉了 —— 现在在 return
    // 之前一次组装好，JSX 里只留 args={navCenterArgs}。
    //
    // 显式标注 NavCenterDialogArgs：少一个字段 / 多一个字段 / 拼错一个名字，都在这里
    // 报错，而不是等到用户点开中心（那会儿已经在懒块里了）才发现。
    //
    // ⚠️ 刻意是**普通 const**，不许换成 useMemo、也不许提到模块级：
    //    它现在是每次渲染新建的对象，引用恒变。加上记忆化会改变 NavCenterDialogBundle
    //    的渲染时机（内部若有 React.memo，或依赖引用相等的 effect，就是行为变更）。
    // 普通函数，不用 useCallback：它位于登录页早返回之后，加 Hook 会改变 Hook 顺序。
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
                            // 左右对称：主行宽度 = 100% - 2×侧槽；margin auto 让它居中。
                            // 右侧栏在行内，右侧留白 = 56 + gap 24 + 栏 208；左侧同样 56 槽。
                            // 1480–1591：提前按视口连续预留左栏展开后的空间。
                            // 1592 左栏才真正展开，但主行届时已经缩到位，避免 1591→1592 跳 200+px。
                            // 公式把 100% - 200px 线性过渡到 100% - 441.8px（1592 的 444px 只差 2.2px）。
                            "@media (min-width:1480px) and (max-width:1591px)": {
                                width: "calc(100% - 200px - (100vw - 1480px) * 2.1785714)",
                                mx: "auto",
                                position: "relative",
                                left: "5px",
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
                        // 列表加载态：**布局同构骨架**（2026-12-20 按用户明确要求恢复）。
                        // 2026-11-06 曾因「假卡片 → 转圈 → 骨架 → 真卡片」多次形态跳变把
                        // 骨架一律拿掉、这里只留转圈；现在只把这**一段**换回来 ——
                        // 占位画的是与真实列表同构的分组标题 + 卡片网格（列宽断点同
                        // GroupCard），数据到位是「同构占位 → 真卡片」的一次替换。
                        // index.html 的启动占位（静态圆环）与 LoginScreen 的认证检查态
                        // （不是列表）仍是 <Spinner />，那两处不动。
                        // ⚠️ 别再改成 MUI <Skeleton> 或另起一个「假卡片」组件：骨架自身
                        //    role=status + aria-label 给读屏一句话，内部占位 aria-hidden；
                        //    常驻会让人误以为一直在加载，所以只在 loading 期间挂载。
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
                        // 记事本整页级懒块：弱网真会等几秒，挂骨架当加载信号
                        // （ChunkBoundary 的 loadingFallback，默认仍是 null）。
                        // 原本内层那个 <Suspense fallback={null}> 是冗余的 ——
                        // ChunkBoundary 自带 Suspense，删掉让骨架直接由它兜住。
                        //
                        // ⚠️ 外层 `{notesOpen && ...}` 必须保留：NotesOverlay 是全屏普通 div，
                        // 没有 MUI 退出过渡，点关闭就该立刻消失；若改成常驻 ChunkBoundary
                        // 只靠 when 控制，UNMOUNT_DELAY_MS=320 会让笔记层在关闭后多留 320ms。
                        // `when={notesOpen}` 只显式声明挂载条件（state.mounted 初始即 true），
                        // **不用于清空任何状态**：这条链上没有「靠重挂载 / 换 key 顺手甩掉隐藏状态」
                        // 这种修法，useRef / useState 的生命周期不受 App 重渲染影响。
                        // loadingFallback 用模块级常量，App 重渲染时不再换 fallback 引用。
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
                    client={api as unknown as import("./utils/vaultSession").VaultTransport}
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
                        commands: commandsWithNotes,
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
