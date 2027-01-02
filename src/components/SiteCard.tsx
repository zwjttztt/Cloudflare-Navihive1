// src/components/SiteCard.tsx
import { useState, useEffect, useRef, memo, lazy, Suspense } from "react";
import { Site } from "../API/http";
import { prefetchChunk } from "../utils/lazyPrefetch";
import { dialogChunks } from "../utils/dialogChunks";
// 卡片设置弹窗按需加载：只有点开某一张卡片时才需要它
const SiteSettingsModal = lazy(() => import("./SiteSettingsModal"));
// 右键 / 更多操作菜单按需加载：MUI Menu/Popover/Popper 不进首屏（见该文件顶部注释）
const SiteCardContextMenu = lazy(() => import("./SiteCardContextMenu"));
// 站点笔记（#477）：绑定/换绑/解除 —— 只有点卡片角上那个笔记按钮时才需要
const SiteNoteDialog = lazy(() => import("./SiteNoteDialog"));
import ChunkBoundary from "./ChunkBoundary";
import SiteCardAvatar from "./SiteCardAvatar";
import { toneForName } from "../utils/siteAvatar";
import { densityMetrics } from "../utils/densityMetrics";
import { copyToClipboard as copyText } from "../utils/clipboard";
import { SiteCardTitle, SiteCardDescription } from "./SiteCardText";
import Highlighted from "./Highlighted";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
// 引入Material UI组件
import {
    Card,
    CardContent,
    CardActionArea,
    Typography,
    Skeleton,
    Box,
    useTheme,
    alpha,
} from "@mui/material";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";
import { useAppConfig } from "../context/appConfigStore";
import { useNotify } from "../context/NotifyContext";
import { canOpenSite, safeOpenSite } from "../utils/safeOpen";
import { useUIPrefsPrefs, useUIPrefsStable } from "../context/uiPrefsStore";
import {
    isLinkWhitelisted,
    markLink,
    markLinkAlive,
    normalizeKey,
    probeLink,
    unmarkLinkAlive,
} from "../utils/linkHealth";
import { useSiteIcon } from "../hooks/useSiteIcon";
import { useSiteThumb } from "../hooks/useSiteThumb";
import SiteCardControls from "./SiteCardControls";

interface SiteCardProps {
    site: Site;
    onUpdate: (updatedSite: Site) => void;
    onDelete: (siteId: number) => void;
    isEditMode?: boolean;
    /** 浮层只展示，不能用原卡片 id 再注册一次拖放节点。 */
    isDragOverlay?: boolean;
    index?: number;
    /** 搜索关键词，命中片段会高亮 */
    highlight?: string;
    /** 批量多选模式：点卡片变成勾选，不再打开网页 */
    selectMode?: boolean;
    selected?: boolean;
    onToggleSelect?: (siteId: number) => void;
}

// 使用memo包装组件以减少不必要的重渲染
const SiteCard = memo(function SiteCard({
    site,
    onUpdate,
    onDelete,
    isEditMode = false,
    isDragOverlay = false,
    index = 0,
    highlight = "",
    selectMode = false,
    selected = false,
    onToggleSelect,
}: SiteCardProps) {
    const theme = useTheme();
    const { thumbApi, iconApi, notesBridge, getSiteSecret } = useAppConfig();
    const notify = useNotify();
    // 卡片不显示访问次数，所以只订阅「设置 + 写操作」和「星标 / 标签 / 死链」两份，
    // 不订阅访问统计 —— 以前每点一次卡片，几百张卡片都会因为那份状态变化重渲染一遍
    const { viewMode, density, recordVisit, setDeadLinks, toggleStar, iconPrivacy } =
        useUIPrefsStable();
    const { isStarred, tags, deadLinks } = useUIPrefsPrefs();
    // 星标与标签都存本机（UIPrefs），和访问记录、折叠状态一样不进数据库
    const starred = isStarred(site.id);
    const siteTags = tags[String(site.id)] ?? [];
    const [showSettings, setShowSettings] = useState(false);
    // 站点笔记弹窗（#477）：已绑定则点开是「打开那篇笔记」，未绑定则点开是选择器
    const [showNoteDialog, setShowNoteDialog] = useState(false);
    // 右键菜单的锚点位置（null 表示未打开）
    const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);

    // 一次性入场标记：组件实例第一次渲染时带 .nav-card-first-in（播 navCardIn），
    // 同实例后续因数据刷新重渲染就摘掉它 —— CSS 里 animation 从有到无，卡片**立刻
    // 回到最终态**，绝不会重播 backwards 那段 opacity:0 的透明帧（按列递增的
    // animationDelay 会让未轮到的列留下正好一个网格列宽的空白 = 截图里的窄竖条）。
    // effect 只改 ref、不触发重渲染，所以首屏首次进入的入场动画能完整播完。
    const entryPhaseRef = useRef<"first" | "settled">("first");
    const isFirstEntry = entryPhaseRef.current === "first";
    useEffect(() => {
        entryPhaseRef.current = "settled";
    }, []);

    // 版式与密度：编辑模式始终用标准卡片，避免拖拽时尺寸乱跳
    const isList = viewMode === "list" && !isEditMode;
    const isWall = viewMode === "wall" && !isEditMode;
    // 三档的数值统一来自 utils/densityMetrics.ts（加第四档时只改那张表）
    const metrics = densityMetrics(density);

    // 图标候选源：自带图标 → 图标 API → 根目录 favicon → 公共图标服务，
    // 哪个先加载成功用哪个，失败的会记进本地缓存，下次直接跳过。
    // 状态机整个搬到了 hooks/useSiteIcon.ts（含「主源全挂才补兜底源」与 blob 借还），
    // 这里只拿结果 —— 它只读 site.icon / site.url，写成 [site] 的话改个备注
    // 也会把图标候选重算一遍。
    // 隐私模式：一个候选都不给，卡片直接用首字母块。
    // 取图标这件事本身就在告诉对方（以及公共图标服务）「有人在访问这个域名」，
    // 开了这个开关就彻底不发 —— 包括兜底源和缩略图。
    const {
        currentIcon,
        iconError,
        imageLoaded,
        iconObjectUrl,
        iconWaiting,
        handleIconError,
        handleImageLoad,
    } = useSiteIcon({
        icon: site.icon,
        url: site.url,
        iconApi,
        privacy: iconPrivacy,
    });

    // 缩略图：仅在「网站设置」里配了模板时才启用，避免默认请求第三方服务。
    // 超时兜底（截图服务既不成功也不失败时别让骨架屏一直挂着）在 hooks/useSiteThumb.ts
    const { useThumb, thumbUrl, thumbLoaded, onLoad: onThumbLoad, onError: onThumbError } =
        useSiteThumb({
            thumbApi,
            siteUrl: site.url,
            enabled: !isList && !isWall,
            privacy: iconPrivacy,
        });

    // 使用dnd-kit的useSortable hook
    const sortable = useSortable({
        id: isDragOverlay ? `site-overlay-${site.id || index}` : `site-${site.id || index}`,
        disabled: !isEditMode || isDragOverlay,
    });
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = sortable;

    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 9999 : "auto",
        opacity: isDragging ? 0.8 : 1,
        position: "relative" as const,
    };

    // 如果没有图标，使用首字母作为图标
    const fallbackIcon = site.name.charAt(0).toUpperCase();
    const tone = toneForName(site.name);
    const isDark = theme.palette.mode === "dark";

    // 处理设置按钮点击
    const handleSettingsClick = (e: React.MouseEvent) => {
        e.stopPropagation(); // 阻止卡片点击事件
        e.preventDefault(); // 防止默认行为
        setShowSettings(true);
    };

    // 悬停/聚焦卡片设置按钮就预取设置弹窗块（2026-10-17 首开延迟排查）：
    // 首次点击不再现场等块下载。与上面的 lazy() 指向同一模块，不会重复下载。
    const prefetchSiteSettings = () => prefetchChunk("siteSettings", () => import("./SiteSettingsModal"));

    // 处理关闭设置
    const handleCloseSettings = () => {
        setShowSettings(false);
        // 这两个标志都只对「下一次打开」有效：不清的话，下次点「编辑」会被强制进放大窗，
        // 而且还会带着 notesOnly 变成「只剩备注窗」
        setOpenNotesAtMount(false);
        setNotesOnly(false);
    };

    // 处理卡片点击：卡片本体是真实的 <a target="_blank">，
    // 左键交给浏览器原生打开（中键则自动后台打开），这里只记录访问次数
    const handleCardClick = () => {
        // 多选模式下点卡片是「勾选」，不会被当成打开网页
        if (selectMode) return;
        if (!isEditMode && site.url) {
            recordVisit(site.id);
        }
    };

    // 多选模式：点卡片任意位置切换勾选（在事件冒泡到默认导航前拦下来）
    const handleShellClick = (e: React.MouseEvent) => {
        if (!selectMode || isEditMode) return;
        e.preventDefault();
        if (site.id != null) onToggleSelect?.(site.id);
    };

    // 鼠标中键点击 = 后台打开新标签页（浏览器原生行为，当前页不会被切走）
    const handleAuxClick = (e: React.MouseEvent) => {
        if (isEditMode || selectMode) return;
        if (e.button !== 1 || !site.url) return;
        recordVisit(site.id);
    };

    // 中键按下时屏蔽默认行为（Windows Chrome 的自动滚动），但不影响打开链接
    const handleMouseDown = (e: React.MouseEvent) => {
        if (isEditMode || e.button !== 1) return;
        e.preventDefault();
    };

    // 悬停快捷操作：复制类操作统一走顶部提示反馈
    const handleQuickCopy = async (
        e: React.MouseEvent,
        label: string,
        value?: string,
        siteId?: number
    ) => {
        e.stopPropagation(); // 不要把点击冒泡给 CardActionArea，否则会顺带打开网页
        e.preventDefault();
        let text = value;
        // 密码不在首屏里：只有用户真的点「复制密码」时才取一次
        if (!text && label === "密码" && siteId && getSiteSecret) {
            try {
                text = (await getSiteSecret(siteId)) || "";
            } catch {
                notify("密码读取失败，请打开设置查看", "error");
                return;
            }
        }
        if (!text) {
            notify(`没有可复制的${label}`, "info");
            return;
        }
        const ok = await copyText(text);
        notify(ok ? `${label}已复制` : `复制失败，请手动复制`, ok ? "success" : "error");
    };

    // 右键菜单
    const handleContextMenu = (e: React.MouseEvent) => {
        if (isEditMode) return;
        e.preventDefault();
        setMenuPos({ left: e.clientX, top: e.clientY });
    };

    // 右键菜单展开时预取「编辑」的目标块（卡片设置弹窗）：
    // 用户看菜单的那几秒里，点「编辑」不用再现场等块（2026-10-17 首开延迟排查）
    useEffect(() => {
        if (menuPos !== null) prefetchSiteSettings();
    }, [menuPos]);

    const closeMenu = () => setMenuPos(null);

    const handleMenuOpen = () => {
        closeMenu();
        recordVisit(site.id);
        safeOpenSite(site.url);
    };

    const handleMenuEdit = () => {
        closeMenu();
        // 显式回到完整设置：万一上一次的 notesOnly 还没清干净，这里是最后一道保险
        setNotesOnly(false);
        setShowSettings(true);
    };

    // 右键「编辑备注」：直奔放大窗。
    // 用户既然点了备注，就不该先看到一整屏设置再自己找备注框。
    // 用一个「下次打开时」的标志而不是直接把 settings 打开 —— 设置弹窗是由
    // showSettings 条件渲染的，标志得由父级在打开那一刻传给 modal（见下面的
    // initiallyExpandNotes），因为 modal 内部的初始 state 只在挂载时读一次。
    const [openNotesAtMount, setOpenNotesAtMount] = useState(false);
    // 右键那条路**不要网站设置主窗**（notesOnly）：用户点的是「编辑备注」，
    // 先糊一整屏设置再让他自己找备注框，等于把三步做成五步。
    const [notesOnly, setNotesOnly] = useState(false);

    const handleMenuNotes = () => {
        closeMenu();
        setOpenNotesAtMount(true);
        setNotesOnly(true);
        setShowSettings(true);
    };

    const handleMenuDelete = () => {
        closeMenu();
        if (site.id != null) {
            onDelete(site.id);
        }
    };

    // 只在真的存了账号/密码时才显示对应按钮
    const hasUsername = Boolean(site.username);
    const hasPassword = Boolean(site.hasPassword || site.password);

    // 图标：加载失败或没有地址时，退化成按名称哈希配色的首字母块
    // 图标那一块整套搬到了 components/SiteCardAvatar.tsx（两个分支形状完全不同，
    // 内联在这里时「取不到图标会长什么样」很难一眼看清）
    const renderAvatar = (mr: number | string = 1.5, size = 36) => (
        <SiteCardAvatar
            icon={currentIcon}
            iconError={iconError}
            imageLoaded={imageLoaded}
            iconObjectUrl={iconObjectUrl}
            iconWaiting={iconWaiting}
            onIconError={handleIconError}
            onImageLoad={handleImageLoad}
            siteName={site.name}
            fallbackChar={fallbackIcon}
            tone={tone}
            isDark={isDark}
            mr={mr}
            size={size}
        />
    );

    // 失效标记（打开时间与点击次数不再展示，避免卡片右侧信息过载）
    // ⚠️ 失效 / 探测成功两张表都按归一化 URL 存键，查表必须用同一个键 ——
    // 否则「带尾斜杠 / 带锚点」的链接永远查不到已有记录。
    const isDead = Boolean(site.url && deadLinks[normalizeKey(site.url)]);
    // 用户是否标过「其实能访问」：标过的站批量检测直接跳过，菜单里给一条撤销入口
    const isWhitelisted = isLinkWhitelisted(site.url ?? "");

    const renderTitle = () => (
        <SiteCardTitle
            name={site.name}
            highlight={highlight}
            dead={isDead}
            compactTitle={isWall}
            notes={site.notes}
        />
    );

    // 描述
    const renderDescription = () => (
        <SiteCardDescription
            description={site.description}
            highlight={highlight}
            compact={metrics.compactDescription}
        />
    );

    // 键盘可达：卡片聚焦后回车/空格打开链接（方向键由 App 统一处理）
    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (isEditMode) return;
        // 菜单键（或 Shift+F10）在光标元素的右下角打开右键菜单，
        // 让只用键盘的人也能拿到原来只有鼠标右键才有的那些操作
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMenuPos({ left: rect.left + 12, top: rect.bottom - 8 });
            return;
        }
        // 多选模式下回车/空格同样是「勾选」
        if (selectMode) {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (site.id != null) onToggleSelect?.(site.id);
            }
            return;
        }
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault(); // 焦点在卡片外壳上，不会触发 <a> 的原生导航，这里手动打开
            if (!site.url) return;
            recordVisit(site.id);
            safeOpenSite(site.url);
        }
    };

    // 这张卡片被判成失效链接时，右键菜单里给一条纠偏入口：
    // 标记后写入白名单，之后的批量检测会直接跳过它
    const handleMarkAlive = () => {
        closeMenu();
        if (!site.url) return;
        setDeadLinks(markLinkAlive(site.url));
        notify(`已把「${site.name || site.url}」标记为可访问`, "success");
    };

    // 反向纠偏：之前标过「可访问」的链接，重新纳入批量检测并立刻探一次。
    // 只在这条链接**在白名单里**时才出现 —— 平时菜单里不该多一条看了也没用的项。
    const handleRecheck = async () => {
        closeMenu();
        if (!site.url) return;
        // 先移出白名单并清掉两张时间戳表：不清的话会被「白名单豁免 / fresh 窗口」
        // 直接跳过，点了等于没点。
        setDeadLinks(unmarkLinkAlive(site.url));
        const alive = await probeLink(site.url);
        // 用 markLink（不是 markLinkAlive）：前者只记探测结果，后者会重新加回白名单 ——
        // 刚移出来又加回去，等于白撤销一次。探测结果照老规则走：
        // 第一次失败只记「疑似」，窗口内再失败一次才贴失效。
        if (alive !== null) setDeadLinks(markLink(site.url, alive));
        const label = site.name || site.url;
        if (alive === null) {
            notify(`「${label}」重新检测：暂时无法确认（网络、访问限制或超时），未判为失效`, "info");
        } else if (alive) {
            notify(`「${label}」重新检测：可以访问`, "success");
        } else {
            notify(`「${label}」重新检测：这次没连上，再检测一次仍失败才会标失效`, "info");
        }
    };

    // 站点笔记入口（#477）：右上角第三个浮层控件，排在星标左边（right = 8 + 28 + 6 + 28 + 6）。
    //   - 已绑定：强调色，点一下**先弹预览**（正文只读），弹窗里点「编辑」才跳进记事本。
    //   - 未绑定：点一下打开选择器。
    // 两种状态都是「悬停 / 键盘聚焦才浮出」—— 用户明确要求不要常显（2026-10-23）：
    // 原来「已绑定就常显」被当成「鼠标移开了按钮还不消失」报了回来。
    // 与设置、星标一样只在卡片/图标墙两种版式出现：列表视图那一行窄到放不下第三个
    // 浮层控件（浮出来的快捷条就占着右侧了）。
    const boundNoteId = site.note_id ?? null;
    const boundNoteTitle = site.note_title || "";
    const prefetchSiteNote = () => {
        prefetchChunk("siteNote", dialogChunks.siteNote);
        // ⚠️ 同时预取**记事本整块**（330 KB + 编辑器 / markdown 依赖）。
        // 不预取的话，用户读完预览点「编辑」才开始下载那一串，体感就是
        // 「点了没反应、几秒后才跳」（2026-10-23 用户实测）。悬停这一刻
        // 已经是明确的意图信号，而且 prefetchChunk 幂等，多调几次不重复下。
        prefetchChunk("notesOverlay", dialogChunks.notesOverlay);
    };
    const handleNoteClick = (e: React.MouseEvent) => {
        e.stopPropagation(); // 不要冒泡到 CardActionArea，否则会顺带打开网页
        e.preventDefault();
        if (!notesBridge) return;
        // 已绑定时**不再**直接跳进记事本：先弹预览，让用户在导航页上看一眼正文
        // （2026-10-23 用户要求）。跳转发生在预览弹窗的「编辑」按钮上。
        setShowNoteDialog(true);
    };

    // 卡片上的标签：只做展示（不抢点击），多了折叠成 +N
    const renderTagChips = () => {
        if (isEditMode || isWall || siteTags.length === 0) return null;
        const shown = siteTags.slice(0, isList ? 1 : 2);
        const rest = siteTags.length - shown.length;
        return (
            <Box
                className='nav-card-tags'
                sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mt: 0.75 }}
            >
                {shown.map(tag => (
                    <Box key={tag} className='nav-tag-chip'>
                        {tag}
                    </Box>
                ))}
                {rest > 0 && <Box className='nav-tag-chip'>+{rest}</Box>}
            </Box>
        );
    };

    // 卡片本体做成真实的 <a>：左键普通新标签，中键由浏览器原生后台打开（不切走当前页）
    // 兜底：库里的链接理论上都在保存/导入时规范化过了，但历史数据或手动改库可能混进奇怪的值，
    // 出 href 前再确认一次是 http(s)，否则干脆不给链接（宁可不能点，也不能点一下执行脚本）
    // ⚠️ 这里**不能**再写 tabIndex: -1。
    //
    // 以前外层 div 挂着 tabIndex={0} 当作键盘停靠点，为了不出现「每张卡 Tab 两次」，
    // 就把里面这个真链接的 tabIndex 压成 -1 —— 代价是 Tab 停在一个**没有 role、
    // 读屏什么都不念**的 div 上，键盘用户听到的是一声空白，得再按一次才知道是哪张卡。
    //
    // 现在掉过来：这里是真的 <a href>，天生可聚焦、读屏会念出站点名，键盘停靠点交给它；
    // 外层降到 -1（见下面 cardContent），只在方向键导航时被程序聚焦。
    const linkProps = site.url && canOpenSite(site.url)
        ? {
              component: "a" as const,
              href: site.url,
              target: "_blank",
              // noreferrer 顺手也加上：外链不该带上本站地址
              rel: "noopener noreferrer",
          }
        : {};

    // 缩略图区块（加载失败时整块不渲染，回到只有图标的紧凑版式）
    const renderThumbnail = () => {
        if (!useThumb) return null;

        return (
            <Box
                sx={{
                    position: "relative",
                    height: 104,
                    flexShrink: 0,
                    bgcolor: "action.hover",
                    overflow: "hidden",
                }}
            >
                {!thumbLoaded && (
                    <Skeleton
                        variant='rectangular'
                        height={104}
                        sx={{ position: "absolute", inset: 0 }}
                    />
                )}
                <Box
                    component='img'
                    src={thumbUrl}
                    alt={`${site.name} 预览图`}
                    loading='lazy'
                    decoding='async'
                    onLoad={onThumbLoad}
                    onError={onThumbError}
                    sx={{
                        width: "100%",
                        height: 104,
                        objectFit: "cover",
                        display: thumbLoaded ? "block" : "none",
                        transition: "transform .35s ease",
                    }}
                />
            </Box>
        );
    };

    // 毛玻璃 + 悬停微交互的外壳样式，各版式共用
    const cardSx = {
        height: "100%",
        display: "flex",
        flexDirection: "column" as const,
        borderRadius: "var(--card-radius)",
        overflow: "hidden",
        position: "relative" as const,
        border: "1px solid var(--glass-border)",
        background: "var(--glass-bg)",
        backdropFilter: "blur(var(--glass-blur)) saturate(1.4)",
        WebkitBackdropFilter: "blur(var(--glass-blur)) saturate(1.4)",
        boxShadow: "var(--glass-shadow)",
        transition:
            "transform .22s cubic-bezier(.22,.61,.36,1), box-shadow .22s ease, background .22s ease, border-color .22s ease",
        "&:hover": isEditMode
            ? {}
            : {
                  boxShadow: "var(--glass-shadow-hover)",
                  background: "var(--glass-bg-hover)",
                  borderColor: alpha(theme.palette.primary.main, 0.35),
                  "& .nav-card-icon": {
                      transform: "scale(1.08)",
                  },
                  "& .nav-card-title": {
                      color: "primary.main",
                  },
              },
    };

    // 卡片内容
    const cardContent = (
        <Box
            className={`nav-card-in${isFirstEntry ? " nav-card-first-in" : ""}`}
            data-nav-card={isEditMode ? undefined : "true"}
            data-dragging={isDragging ? "true" : "false"}
            data-site-id={site.id}
            data-hover-lift={isEditMode || selectMode ? undefined : ""}
            data-select-mode={selectMode ? "true" : "false"}
            data-selected={selected ? "true" : "false"}
            // 原来的 tabIndex={0} 是键盘用户的唯一停靠点，但它没有任何 role，
            // 读屏停在上面什么都不念。停靠点改由里面那个真 <a>（会念出站点名）承担，
            // 这里降到 -1：不进 Tab 序列，但 `utils/cardFocus.ts` 的方向键导航
            // 是靠 `[data-nav-card]` 上的 .focus() 走位的，-1 才能继续被程序聚焦
            // （整个拿掉会让方向键在卡片网格里彻底失效）。
            tabIndex={isEditMode ? undefined : -1}
            // 键盘事件从里面那个 <a> 冒泡上来照样接得到（ContextMenu / 多选勾选）；
            // 焦点环由 index.css 的 `.nav-card-in:has(:focus-visible)` 画在外壳上。
            onKeyDown={handleKeyDown}
            onClick={handleShellClick}
            onAuxClick={handleAuxClick}
            onMouseDown={handleMouseDown}
            onContextMenu={handleContextMenu}
            sx={{
                height: "100%",
                position: "relative",
                borderRadius: "var(--card-radius)",
            }}
            style={{
                // 只有首次挂载那一批才按列错落入场；数据刷新后延迟归零，
                // 配合摘掉的 .nav-card-first-in 让卡片立刻完整可见。
                animationDelay: isFirstEntry ? `${Math.min(index, 12) * 35}ms` : "0ms",
                ["--nav-hover-lift" as string]: isList ? "translateX(3px)" : "translateY(-6px)",
            }}
        >
            <div className="nav-card-lift">
            <Card sx={cardSx}>
                {isEditMode ? (
                    <Box
                        sx={{
                            height: "100%",
                            p: { xs: 1.5, sm: 2 },
                            cursor: "grab",
                            // 审计 P3-7：触摸端拖排序时别让页面滚动抢走手势（只限编辑态卡片）
                            touchAction: "none",
                            display: "flex",
                            flexDirection: "column",
                        }}
                    >
                        <Box
                            sx={{
                                position: 'absolute',
                                top: 8,
                                right: 8
                            }}>
                            <DragIndicatorIcon fontSize='small' color='primary' />
                        </Box>
                        {/* 图标和名称 */}
                        <Box
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                mb: 1
                            }}>
                            {renderAvatar()}
                            {renderTitle()}
                        </Box>

                        {/* 描述 */}
                        {renderDescription()}
                    </Box>
                ) : isList ? (
                    // 紧凑列表：一行一个站点，一屏能看几十个
                    <Box
                        {...linkProps}
                        onClick={handleCardClick}
                        sx={{
                            height: "100%",
                            display: "flex",
                            alignItems: "center",
                            gap: 1.5,
                            px: 1.5,
                            py: metrics.listPaddingY,
                            cursor: "pointer",
                            textDecoration: "none",
                            color: "inherit",
                        }}
                    >
                        {renderAvatar(0, metrics.listAvatar)}
                        <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                            {renderTitle()}
                            {renderTagChips()}
                            {metrics.showListDescription && (
                                <Typography
                                    variant='caption'
                                    noWrap
                                    sx={{
                                        color: 'text.secondary',
                                        display: "block"
                                    }}>
                                    <Highlighted
                                        text={site.description || site.url || ""}
                                        query={highlight}
                                    />
                                </Typography>
                            )}
                        </Box>
                    </Box>
                ) : isWall ? (
                    // 图标墙：只留图标 + 名字，密度最高
                    <CardActionArea
                        {...linkProps}
                        onClick={handleCardClick}
                        sx={{ height: "100%", textDecoration: "none", color: "inherit" }}
                    >
                        <Box
                            sx={{
                                p: metrics.wallPadding,
                                display: "flex",
                                flexDirection: "column",
                                alignItems: "center",
                                gap: 0.75,
                            }}
                        >
                            {renderAvatar(0, metrics.wallAvatar)}
                            <Typography
                                variant='caption'
                                noWrap
                                sx={{ maxWidth: "100%", fontSize: metrics.wallFontSize }}
                            >
                                <Highlighted text={site.name} query={highlight} />
                            </Typography>
                        </Box>
                    </CardActionArea>
                ) : (
                    <CardActionArea
                        {...linkProps}
                        onClick={handleCardClick}
                        sx={{
                            height: "100%",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "stretch",
                            justifyContent: "flex-start",
                            textDecoration: "none",
                            color: "inherit",
                        }}
                    >
                        {renderThumbnail()}
                        <CardContent
                            sx={{
                                position: "relative",
                                flexGrow: 1,
                                display: "flex",
                                flexDirection: "column",
                                p: metrics.cardContentPadding,
                                "&:last-child": { pb: metrics.cardContentPadding },
                            }}
                        >
                            {/* 图标和名称 */}
                            <Box
                                sx={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    mb: metrics.cardTitleGap
                                }}>
                                {renderAvatar()}
                                {renderTitle()}
                            </Box>

                            {/* 描述 */}
                            {renderDescription()}
                            {/* 标签 */}
                            {renderTagChips()}
                        </CardContent>
                    </CardActionArea>
                )}
            </Card>

            {/* 卡片角钮、多选标记与快捷复制条（放在链接外面，避免 a 里嵌交互元素） */}
            <SiteCardControls
                isEditMode={isEditMode}
                isList={isList}
                isWall={isWall}
                selectMode={selectMode}
                selected={selected}
                starred={starred}
                hasUsername={hasUsername}
                hasPassword={hasPassword}
                username={site.username}
                password={site.password}
                siteId={site.id}
                notesBridge={Boolean(notesBridge)}
                boundNoteId={boundNoteId}
                boundNoteTitle={boundNoteTitle}
                onMoreClick={e => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setMenuPos({ left: rect.left, top: rect.bottom + 4 });
                }}
                onSettingsClick={handleSettingsClick}
                onPrefetchSettings={prefetchSiteSettings}
                onToggleStar={() => toggleStar(site.id)}
                onNoteClick={handleNoteClick}
                onPrefetchNote={prefetchSiteNote}
                onQuickCopy={(e, label, value, id) => {
                    void handleQuickCopy(e, label, value, id);
                }}
            />
            </div>
        </Box>
    );


    if (isEditMode) {
        return (
            <>
                <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
                    {cardContent}
                </div>

                {showSettings && (
                    <Suspense fallback={null}>
                    <SiteSettingsModal
                        site={site}
                        onUpdate={onUpdate}
                        onDelete={onDelete}
                        onClose={handleCloseSettings}
                        initiallyExpandNotes={openNotesAtMount}
                        notesOnly={notesOnly}
                    />
                    </Suspense>
                )}
            </>
        );
    }

    return (
        <>
            {cardContent}

            {/* 右键 / 更多操作菜单：抽成懒组件且只在打开时挂载 ——
                MUI 的 Menu/Popover/Popper 一大家子不该进首屏关键路径
                （见 SiteCardContextMenu 顶部注释与 docs/site-audit-2026-10-15.md） */}
            {menuPos !== null && (
                <Suspense fallback={null}>
                    <SiteCardContextMenu
                        open
                        position={menuPos}
                        siteName={site.name}
                        url={site.url}
                        username={site.username}
                        hasPassword={hasPassword}
                        starred={starred}
                        isDead={isDead}
                        isWhitelisted={isWhitelisted}
                        onClose={closeMenu}
                        onOpen={handleMenuOpen}
                        onToggleStar={() => toggleStar(site.id)}
                        // 菜单不拿明文：点「复制密码」时把 siteId 带进去，由
                        // handleQuickCopy 走 getSiteSecret 现取（手机上这个菜单
                        // 是「更多操作」弹出来的，此前因为传的是空 password 而
                        // 整项消失，见 2026-12-22 用户反馈）。
                        onQuickCopy={(event, label, value) => { void handleQuickCopy(event, label, value, site.id); }}
                        onMarkAlive={handleMarkAlive}
                        onRecheck={() => { void handleRecheck(); }}
                        onNotes={handleMenuNotes}
                        onEdit={handleMenuEdit}
                        onDelete={handleMenuDelete}
                    />
                </Suspense>
            )}

            {showSettings && (
                <Suspense fallback={null}>
                <SiteSettingsModal
                    site={site}
                    onUpdate={onUpdate}
                    onDelete={onDelete}
                    onClose={handleCloseSettings}
                    initiallyExpandNotes={openNotesAtMount}
                        notesOnly={notesOnly}
                />
                </Suspense>
            )}

            {/* 站点笔记（#477）：走 ChunkBoundary 而不是裸 Suspense(fallback=null) ——
                块没取到（断网 / 首次点开）时要给一句能重试的提示，而不是「点了没反应」
                或者把整站换成「页面出了点问题」。when 让它在关着的时候不下载 */}
            <ChunkBoundary when={showNoteDialog}>
                {notesBridge && (
                    <SiteNoteDialog site={site} onClose={() => setShowNoteDialog(false)} />
                )}
            </ChunkBoundary>
        </>
    );
});

export default SiteCard;
