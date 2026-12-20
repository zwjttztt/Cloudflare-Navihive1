import React, { lazy, Suspense, useEffect, useMemo, useRef, useState, memo } from "react";
import { Site, Group } from "../API/http";
import ChunkBoundary from "./ChunkBoundary";
import SiteCard from "./SiteCard";
import { GroupWithSites } from "../types";
import { densityMetrics } from "../utils/densityMetrics";
// 「编辑分组」只有在有权限的人点开时才用得到，懒加载。
// ⚠️ App.tsx 里那个「新建分组」用的是同一个组件，那边也是 lazy —— 改回静态 import
//    会让它重新进首屏包，tests/lazyBoundary.test.ts 会红。
const EditGroupDialog = lazy(() => import("./EditGroupDialog"));
// 行窗口虚拟化只在「真有几百张卡且业务闸门允许」时才需要；动态 import 让
// useVirtualRows 的量高/滚动/焦点逻辑留在懒块里，不进首屏 index chunk
// （tests/bundleBudget.test.ts 的硬预算 272 KB 不允许它白占首屏字节）。
const VirtualSiteRows = lazy(() => import("./VirtualSiteRows"));
import {
    DndContext,
    closestCenter,
    KeyboardSensor,
    PointerSensor,
    TouchSensor,
    useSensor,
    useSensors,
    DragEndEvent,
    useDroppable,
} from "@dnd-kit/core";
import { dndAccessibility } from "./dndA11y";
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
// 引入Material UI组件
import { Paper, Typography, Button, Box, IconButton, Menu, MenuItem, Tooltip, Collapse } from "@mui/material";
import SortIcon from "@mui/icons-material/Sort";
import SaveIcon from "@mui/icons-material/Save";
import AddIcon from "@mui/icons-material/Add";
import EditIcon from "@mui/icons-material/Edit";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import EmptyArt from "./EmptyArt";
import { useUIPrefsPrefs, useUIPrefsStable } from "../context/uiPrefsStore";
import DeleteSweepIcon from "@mui/icons-material/DeleteSweep";
import {
    COLLAPSED_EVENT,
    readCollapsedGroupIds,
    writeCollapsedGroupIds,
} from "../utils/collapse";
import { moveSiteByStep } from "../utils/sortable";
import ShareIcon from "@mui/icons-material/Share";
import { enqueueMountTask } from "../utils/mountQueue";
import { shouldVirtualize } from "../utils/virtualWindow";

/** 卡片视图的列宽：普通渲染 / 单组编辑 / 跨组排序三种分支必须用同一个值，
 *  否则一点「编辑排序」列数就变了（900px 段 3→2 列、1536px 段 5→4 列），整屏卡片会跳一下。 */
const CARD_VIEW_WIDTH = {
    xs: "50%",
    sm: "33.33%",
    // ≥900 就 5 列：1084 这类 CSS 宽还在 4 列时，单卡约 235px，2.3:1 太扁；
    // 5 列约 190px，比例回到 1.8:1。描述本来就跨整行，不靠缩进换宽度。
    md: "20%",
    // 用户要求中间 5 列、左右留白再大一点：
    // ≥1200 回到 5 列；1084 也是 5 列，卡片约 200–220px。
    lg: "20%",
    xl: "20%",
} as const;

// 虚拟「最近访问」分组的 id（本地统计出来，不存在于数据库）
const RECENT_GROUP_ID = -1;

// 更新组件属性接口
interface GroupCardProps {
    group: GroupWithSites;
    index?: number; // 用于Draggable的索引，仅在分组排序模式下需要
    sortMode: "None" | "GroupSort" | "SiteSort";
    currentSortingGroupId: number | null;
    globalSiteSort?: boolean; // 是否为跨分组站点排序模式（由父级统一 DndContext 驱动）
    onUpdate: (updatedSite: Site) => void;
    onDelete: (siteId: number) => void;
    onSaveSiteOrder: (groupId: number, sites: Site[]) => void;
    onStartSiteSort: (groupId: number) => void;
    onAddSite?: (groupId: number) => void; // 新增添加卡片的可选回调函数
    onUpdateGroup?: (group: Group) => void; // 更新分组的回调函数
    /** 打开「分享分组」对话框（2026-10-11 阶段④）。可选：没传就不显示入口 */
    onShareGroup?: (groupId: number) => void;
    onDeleteGroup?: (groupId: number) => void; // 删除分组的回调函数
    searchQuery?: string; // 搜索关键词，命中片段在卡片里高亮
    accentColor?: string; // 分组强调色（留空则用全局主色）
    onAccentChange?: (groupId: number, color: string) => void;
    /** 批量多选模式：点卡片变成勾选 */
    selectMode?: boolean;
    selectedIds?: number[];
    onToggleSelect?: (siteId: number) => void;
    /** 搜索 / 筛选（关键词、星标、失效、标签）任一生效：结果至多 60 条
     *  （useSiteSearch 的 SEARCH_TOTAL_LIMIT），组内网格不值得懒，直接全量挂载。
     *  同时保证搜索结果一出来就是挂好的，锚点 / 键盘导航不会撞上占位符。 */
    filterActive?: boolean;
}

// 卡片多的分组先渲染一批，滚到底再补，避免一次铺几百张卡拖慢首屏
const PAGE_SIZE = 40;

// dnd-kit 的 sensor options 必须是**模块级常量**：内联字面量每次渲染都新建一份，
// options 变 → sensors 变 → 下游 memo 组件的 props 浅比较永远失败，整列表重渲染。
// ⚠️ 这份与 App.tsx 的数值**不同**（触摸延迟 250ms / 容差 5px，卡片更小更易误触，
// 所以更保守），是两套独立策略 —— 别为了「去重」硬合成一份。
const GROUP_POINTER_SENSOR_OPTS = { activationConstraint: { distance: 5 } };
const GROUP_TOUCH_SENSOR_OPTS = { activationConstraint: { delay: 250, tolerance: 5 } };
const GROUP_KEYBOARD_SENSOR_OPTS = { coordinateGetter: sortableKeyboardCoordinates };

const GroupCard: React.FC<GroupCardProps> = ({
    group,
    sortMode,
    currentSortingGroupId,
    globalSiteSort = false,
    onUpdate,
    onDelete,
    onSaveSiteOrder,
    onStartSiteSort,
    onAddSite,
    onUpdateGroup,
    onDeleteGroup,
    onShareGroup,
    searchQuery = "",
    accentColor = "",
    onAccentChange,
    selectMode = false,
    selectedIds,
    onToggleSelect,
    filterActive = false,
}) => {
    // 分组本身不显示访问次数：订阅稳定那份 + 星标那份就够了，
    // 每次点卡片都不必把整组重渲染一遍
    const { viewMode, density, clearVisits } = useUIPrefsStable();
    const { isStarred } = useUIPrefsPrefs();
    const selectedSet = useMemo(() => new Set(selectedIds ?? []), [selectedIds]);

    /** 一键清空「最近访问」：清掉本机访问统计，分组随之消失（不弹提示，肉眼可见） */
    const handleClearRecent = () => {
        clearVisits();
    };
    // 三档的数值统一来自 utils/densityMetrics.ts（加第四档时只改那张表）
    const metrics = densityMetrics(density);

    // 分组懒挂载：视口外的分组先不创建卡片（只留占位高度），
    // content-visibility 只省了布局与绘制，React 元素和 DOM 节点照样是全量建的，
    // 几百张卡片时那部分开销才是大头。排序模式必须全量渲染，否则拖拽落点会算错。
    const [sitesMounted, setSitesMounted] = useState(
        sortMode !== "None" || filterActive || group.sites.length === 0
    );
    const panelRef = useRef<HTMLDivElement | null>(null);
    // 条数用 ref 读：下面的懒挂载 effect 不依赖它，9→10 这种数据抖动不会重建
    // IntersectionObserver（重建 = 重新 observe、把 mount task 重新排进分帧队列，
    // 进而让 sitesMounted 三元切分支 —— 那才会**真卸载 / 真挂载** SiteCard，图标 state
    // 随之丢掉、退回 Skeleton 灰点，是卡片忽隐忽现的来源）。
    // ⚠️ 这是下游「条件分支切换造成的真卸载」，不是上游 App 全量替换 groups 带来的重挂载：
    // 后者只造成重渲染（同位置同类型复用同一实例），useRef / useState 不会被清空。
    const sitesCountRef = useRef(group.sites.length);
    sitesCountRef.current = group.sites.length;
    useEffect(() => {
        // 三种情况不懒、直接全量挂：
        //   1. 排序模式 —— DndContext / SortableContext 需要完整树，拖拽落点才算得准；
        //   2. 搜索 / 筛选生效 —— 结果至多 60 条，懒挂载没有收益，还可能让
        //      锚点跳转 / 键盘焦点导航撞上占位符；
        //   3. 空分组 —— 挂的只是几节点的引导空状态，直接挂还能避免
        //      120px 占位换成 250px 真身时把下面整列内容顶得跳一下。
        if (sortMode !== "None" || filterActive || sitesCountRef.current === 0) {
            setSitesMounted(true);
            return;
        }
        const el = panelRef.current;
        if (!el || typeof IntersectionObserver === "undefined") {
            setSitesMounted(true);
            return;
        }
        const io = new IntersectionObserver(
            entries => {
                if (entries.some(entry => entry.isIntersecting)) {
                    io.disconnect(); // 一旦挂上就不卸载，避免来回滚动反复重建
                    // 走队列分帧挂载：快速滚动时同帧进圈的分组逐个挂
                    enqueueMountTask(() => setSitesMounted(true));
                }
            },
            { rootMargin: "600px 0px" }
        );
        io.observe(el);
        return () => io.disconnect();
        // 依赖里刻意不放 group.sites.length：只认分组身份与模式，数据刷新不重建观察者。
    }, [group.id, sortMode, filterActive]);

    // 条数变成 0（筛选 / 删除后本组清空）时直接补挂空状态。
    // 单独一个 effect，不重建上面的 IntersectionObserver；setSitesMounted(true) 幂等，
    // 一旦为 true 就再也不会因为后续刷新回退成 false。
    useEffect(() => {
        if (group.sites.length === 0) setSitesMounted(true);
    }, [group.sites.length]);

    // 「占位 → 真身」那一次切换跳过 Collapse 的高度过渡：占位高度只是粗估，
    // 叠上 250ms 动画会把下面整列内容顶得跳一下。之后用户手动收起 / 展开仍走 250ms。
    const [skipEntryTransition, setSkipEntryTransition] = useState(false);
    const mountedSeenRef = useRef(sitesMounted);
    useEffect(() => {
        if (mountedSeenRef.current === sitesMounted) return;
        mountedSeenRef.current = sitesMounted;
        setSkipEntryTransition(true);
        const timer = window.setTimeout(() => setSkipEntryTransition(false), 0);
        return () => window.clearTimeout(timer);
    }, [sitesMounted]);

    // 未挂载时的占位高度：按「一行约 3 张、每张约 150px」粗估，
    // 与 content-visibility 的 contain-intrinsic-size 思路一致，滚动条不会大幅跳动。
    // ⚠️ 只在「首次挂载 / 换分组 / 换视图 / 换密度」时算一次并记住 —— 原来每次
    // group.sites.length 变化都重算，9→10 直接改变高度，配合 Collapse 的过渡就是
    // 用户实测的「网页多次抖动」。Math.max(120, …) 的下限保留。
    const placeholderRef = useRef<{ key: string; height: number } | null>(null);
    const placeholderKey = `${group.id}|${viewMode}|${density}`;
    if (placeholderRef.current === null || placeholderRef.current.key !== placeholderKey) {
        const count = group.sites.length || 1;
        const perRow = viewMode === "list" ? 1 : 3;
        const cardH = viewMode === "list" ? 64 : metrics.groupCardHeight;
        placeholderRef.current = {
            key: placeholderKey,
            height: Math.max(120, Math.ceil(count / perRow) * cardH),
        };
    }
    const placeholderHeight = placeholderRef.current.height;
    // 列表视图下卡片挨得更紧，分组内间距同步收一档
    const gridGap = viewMode === "list" ? (metrics.gridGap === -1 ? 0 : -0.25) : metrics.gridGap;
    // 添加本地状态来管理站点排序
    const [sites, setSites] = useState<Site[]>(group.sites);
    // 添加编辑弹窗的状态
    const [editDialogOpen, setEditDialogOpen] = useState(false);
    const [toolsAnchor, setToolsAnchor] = useState<HTMLElement | null>(null);
    // 分组是否收起（记录在 localStorage）
    const [collapsed, setCollapsed] = useState(() =>
        readCollapsedGroupIds().includes(String(group.id))
    );

    // 父级站点数据变化时同步本地列表（免刷新即时更新后，进入排序模式要拿到最新数据）
    useEffect(() => {
        setSites(group.sites);
    }, [group.sites]);

    // 「最近访问」是本地统计出来的虚拟分组（id < 0），不给它增删改的入口，
    // 否则会往不存在的 group_id 里塞卡片
    const isVirtualGroup = typeof group.id === "number" && group.id < 0;
    /** 是否可以显示添加卡片 / 排序 / 编辑分组这些管理入口 */
    const canManageGroup = !isVirtualGroup;

    // 加了星标的卡片排到分组最前面（排序模式 / 拖拽中 / 虚拟分组保持原顺序，免得手一抖顺序就乱）
    const orderedSites = useMemo(() => {
        if (sortMode !== "None" || globalSiteSort || isVirtualGroup) return group.sites;
        const stars = group.sites.filter(site => isStarred(site.id));
        if (stars.length === 0) return group.sites;
        const rest = group.sites.filter(site => !isStarred(site.id));
        return [...stars, ...rest];
    }, [sortMode, globalSiteSort, isVirtualGroup, group.sites, isStarred]);

    // 分组本身变化时同步一次收起状态；同时监听「全部折叠/展开」广播与跨标签页改动
    useEffect(() => {
        const sync = () =>
            setCollapsed(readCollapsedGroupIds().includes(String(group.id)));
        sync();
        window.addEventListener(COLLAPSED_EVENT, sync);
        window.addEventListener("storage", sync);
        return () => {
            window.removeEventListener(COLLAPSED_EVENT, sync);
            window.removeEventListener("storage", sync);
        };
    }, [group.id]);

    // 懒加载：分组切换或版式变化时回到第一批
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    const sentinelRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        setVisibleCount(PAGE_SIZE);
    }, [group.id, viewMode, density]);

    const toggleCollapsed = () => {
        const key = String(group.id);
        const ids = new Set(readCollapsedGroupIds());
        if (ids.has(key)) {
            ids.delete(key);
        } else {
            ids.add(key);
        }
        writeCollapsedGroupIds([...ids]);
        setCollapsed(ids.has(key));
    };

    // 排序模式与搜索时都强制展开：卡片被收起就没法拖拽 / 看不到搜到的结果
    const isCollapsed = collapsed && sortMode === "None" && !searchQuery.trim();

    // 普通模式下先渲染前 40 个，剩下的等滚动到哨兵再补
    const hasMoreSites = group.sites.length > visibleCount && sortMode === "None";

    // 哨兵进入视口就再补一批
    useEffect(() => {
        if (!hasMoreSites || isCollapsed) return;
        const el = sentinelRef.current;
        if (!el || typeof IntersectionObserver === "undefined") return;

        const io = new IntersectionObserver(
            entries => {
                if (entries.some(e => e.isIntersecting)) {
                    // 追加也走同一个队列：40 张一批的渲染同样别和别的任务挤在同一帧
                    enqueueMountTask(() => setVisibleCount(c => c + PAGE_SIZE));
                }
            },
            { rootMargin: "240px" }
        );
        io.observe(el);
        return () => io.disconnect();
        // ⚠️ sitesMounted 必须进依赖：懒挂载还是占位时哨兵根本不在 DOM 里（el 为 null，
        // 上一次 effect 直接 return）；等 setSitesMounted(true) 把列表挂出来时其余三个
        // 依赖都没变 —— 不给 sitesMounted 的话 observer 永远不会建，41+ 张卡的分组会
        // 永远停在第一批 40 张（2026-12-20 写虚拟化用例时撞出来的原有依赖缺口）。
    }, [hasMoreSites, isCollapsed, visibleCount, sitesMounted]);

    // 分组作为跨组拖拽的放置容器
    const { setNodeRef: setGroupDropRef, isOver: isGroupOver } = useDroppable({
        id: `group-${group.id}`,
        data: { type: "group" },
    });

    // 配置传感器，支持鼠标、触摸和键盘操作。
    // options 用模块级常量（GROUP_*）——内联字面量会让 sensors 引用每次渲染都变，
    // 拖垮下游 memo 列表的 props 浅比较。
    const sensors = useSensors(
        useSensor(PointerSensor, GROUP_POINTER_SENSOR_OPTS),
        useSensor(TouchSensor, GROUP_TOUCH_SENSOR_OPTS),
        useSensor(KeyboardSensor, GROUP_KEYBOARD_SENSOR_OPTS)
    );

    // 站点拖拽结束处理函数
    const handleSiteDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;

        if (!over) return;

        if (active.id !== over.id) {
            // 查找拖拽的站点索引
            const oldIndex = sites.findIndex(site => `site-${site.id}` === active.id);
            const newIndex = sites.findIndex(site => `site-${site.id}` === over.id);

            if (oldIndex !== -1 && newIndex !== -1) {
                // 更新本地站点顺序
                const newSites = arrayMove(sites, oldIndex, newIndex);
                setSites(newSites);
            }
        }
    };

    // 卡片「前移 / 后移一位」：与拖拽共用同一份本地顺序，保存时一起提交
    const nudgeSite = (index: number, delta: number) => {
        setSites(prev => moveSiteByStep(prev, index, delta));
    };

    // 编辑分组处理函数
    const handleEditClick = () => {
        setEditDialogOpen(true);
    };

    // 更新分组处理函数
    const handleUpdateGroup = (updatedGroup: Group) => {
        if (onUpdateGroup) {
            onUpdateGroup(updatedGroup);
            setEditDialogOpen(false);
        }
    };

    // 删除分组处理函数
    const handleDeleteGroup = (groupId: number) => {
        if (onDeleteGroup) {
            onDeleteGroup(groupId);
            setEditDialogOpen(false);
        }
    };

    // 判断是否为当前正在编辑的分组
    const isCurrentEditingGroup = sortMode === "SiteSort" && currentSortingGroupId === group.id;

    // 卡片外层容器宽度：列表一行一个，图标墙排得更密，紧凑密度只收内边距
    const cardBoxSx = {
        width:
            viewMode === "list"
                ? "100%"
                : viewMode === "wall"
                  ? { xs: "33.33%", sm: "25%", md: "16.66%", lg: "12.5%", xl: "10%" }
                  : CARD_VIEW_WIDTH,
        padding: metrics.cellPadding, // 内部间距，更均匀的分布
        boxSizing: "border-box" as const, // 确保padding不影响宽度计算
    };

    // 行窗口虚拟化的**轻量闸门**（2026-12-20）：只在普通浏览形态 + 条数达到
    // shouldVirtualize 阈值时才动态加载 VirtualSiteRows；其余模式一律老路径全量渲染 ——
    //   · 分组排序 / 站点排序 / 跨组拖拽：DndContext 要按全量卡片算落点；
    //   · 搜索 / 筛选生效（filterActive）：结果至多 60 条（useSiteSearch 上限），不必虚拟；
    //   · 多选（selectMode）：全选本组 / 已选计数按组内真实卡片算，窗口外未挂载会让
    //     「全选」看起来少选、已选项不可见；
    //   · 正在编辑分组 / 「最近访问」虚拟分组 / 还没过懒挂载：都不该走行窗口。
    const virtualGate =
        sortMode === "None" &&
        !globalSiteSort &&
        !isCurrentEditingGroup &&
        !filterActive &&
        !selectMode &&
        searchQuery.trim() === "" &&
        group.id !== RECENT_GROUP_ID &&
        sitesMounted &&
        shouldVirtualize(orderedSites.length);

    // 渲染站点卡片区域
    const renderSites = () => {
        // 跨分组排序模式：由父级统一 DndContext 驱动，所有分组的卡片都可拖拽
        // （「最近访问」是本地统计的虚拟分组，永远排除在外：既不能移入也不能移出）
        if (globalSiteSort && !isVirtualGroup) {
            return (
                <Box ref={setGroupDropRef} sx={{ width: "100%" }}>
                    <SortableContext
                        items={group.sites.map(site => `site-${site.id}`)}
                        strategy={horizontalListSortingStrategy}
                    >
                        <Box
                            sx={{
                                display: "flex",
                                flexWrap: "wrap",
                                margin: -1, // 抵消内部padding，确保边缘对齐
                                minHeight: 72,
                                borderRadius: 3,
                                border: "1.5px dashed",
                                borderColor: isGroupOver ? "primary.main" : "transparent",
                                bgcolor: isGroupOver ? "action.hover" : "transparent",
                                // 不写 all：拖拽放置区只有一个 hover 态，
                                // 真正会变的就这三项（all 会把 box-shadow 之外的一大堆属性一起补间）。
                                transition:
                                    "background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease",
                                // 拖拽经过时给出明确的放置提示
                                boxShadow: isGroupOver
                                    ? "0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent)"
                                    : "none",
                            }}
                        >
                            {group.sites.map((site, idx) => (
                                <Box
                                    key={site.id}
                                    sx={{
                                        // 列宽必须和普通模式保持一致（GroupCard 顶部的 cardItemSx）：
                                        // 否则一点「编辑排序」列数就变（3→2 列 / 5→4 列），卡片会整体跳一下
                                        width: CARD_VIEW_WIDTH,
                                        padding: metrics.cellPadding, // 内部间距，更均匀的分布
                                        boxSizing: "border-box", // 确保padding不影响宽度计算
                                    }}
                                >
                                    <SiteCard
                                        site={site}
                                        onUpdate={onUpdate}
                                        onDelete={onDelete}
                                        isEditMode={true}
                                        index={idx}
                                    />
                                </Box>
                            ))}
                            {group.sites.length === 0 && (
                                <Box
                                    sx={{
                                        width: '100%',
                                        display: 'flex',
                                        justifyContent: 'center',
                                        alignItems: 'center',
                                        minHeight: 72
                                    }}>
                                    <Typography variant='body2' sx={{
                                        color: 'text.secondary'
                                    }}>
                                        空分组，可将其他分组的卡片拖到这里
                                    </Typography>
                                </Box>
                            )}
                        </Box>
                    </SortableContext>
                </Box>
            );
        }

        // 使用本地状态中的站点数据（普通模式下顺带把星标卡片提上来）
        const sitesToRender = isCurrentEditingGroup ? sites : orderedSites;

        // 如果当前不是正在编辑的分组且处于站点排序模式，不显示站点
        if (!isCurrentEditingGroup && sortMode === "SiteSort") {
            return null;
        }

        // 如果是编辑模式，使用DndContext包装
        if (isCurrentEditingGroup) {
            // 读屏播报用的「id → 中文名」映射：除了站点，也把本分组投放区加进去，
            // 拖到分组末尾时播报「移动到 <分组名> 的位置」而不是冷冰冰的 group-xxx。
            const dndItems = [
                { id: `group-${group.id}`, label: group.name },
                ...sitesToRender.map(site => ({ id: `site-${site.id}`, label: site.name })),
            ];
            return (
                <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={handleSiteDragEnd}
                    accessibility={dndAccessibility(dndItems)}
                >
                    <SortableContext
                        items={sitesToRender.map(site => `site-${site.id}`)}
                        strategy={horizontalListSortingStrategy}
                    >
                        <Box sx={{ width: "100%" }}>
                            <Box
                                sx={{
                                    display: "flex",
                                    flexWrap: "wrap",
                                    margin: -1, // 抵消内部padding，确保边缘对齐
                                }}
                            >
                                {sitesToRender.map((site, idx) => (
                                    <Box
                                        key={site.id}
                                        sx={{
                                            width: CARD_VIEW_WIDTH,
                                            padding: metrics.cellPadding, // 内部间距，更均匀的分布
                                            boxSizing: "border-box", // 确保padding不影响宽度计算
                                        }}
                                    >
                                        <SiteCard
                                            site={site}
                                            onUpdate={onUpdate}
                                            onDelete={onDelete}
                                            isEditMode={true}
                                            index={idx}
                                        />
                                        {/* 拖拽之外的一条路：点箭头前后挪一位。
                                            读屏、键盘、触屏长按误触都靠它兜住 */}
                                        <Box
                                            sx={{
                                                display: "flex",
                                                justifyContent: "center",
                                                gap: 0.5,
                                                mt: 0.5,
                                            }}
                                        >
                                            <IconButton
                                                size='small'
                                                className='nav-site-move-prev'
                                                aria-label={`把「${site.name}」前移一位`}
                                                disabled={idx === 0}
                                                onClick={() => nudgeSite(idx, -1)}
                                            >
                                                <ArrowBackIcon fontSize='small' />
                                            </IconButton>
                                            <IconButton
                                                size='small'
                                                className='nav-site-move-next'
                                                aria-label={`把「${site.name}」后移一位`}
                                                disabled={idx === sitesToRender.length - 1}
                                                onClick={() => nudgeSite(idx, 1)}
                                            >
                                                <ArrowForwardIcon fontSize='small' />
                                            </IconButton>
                                        </Box>
                                    </Box>
                                ))}
                            </Box>
                        </Box>
                    </SortableContext>
                </DndContext>
            );
        }

        // 普通模式下的渲染
        // 普通模式下整组没有卡片：给一个引导性的空状态，而不是留一片空白
        if (sitesToRender.length === 0) {
            return (
                <Box
                    sx={{
                        py: 4,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 1,
                        borderRadius: "18px",
                        border: "1.5px dashed",
                        borderColor: "divider",
                        color: "text.secondary",
                    }}
                >
                    <EmptyArt variant={searchQuery ? "search" : "group"} size={104} />
                    <Typography variant='body2'>
                        {searchQuery ? "本组没有匹配的网站" : "这个分组还没有卡片"}
                    </Typography>
                    <Typography variant='caption' sx={{
                        color: 'text.secondary'
                    }}>
                        {searchQuery
                            ? "试试换个关键词，或清空搜索框"
                            : canManageGroup
                              ? "放入第一个网站，这个分组就有内容了"
                              : "这个分组暂未放入网站"}
                    </Typography>
                    {/* 空分组直接给个入口，不用先去右上角找按钮 */}
                    {!searchQuery && canManageGroup && onAddSite && (
                        <Button
                            size='small'
                            variant='outlined'
                            startIcon={<AddIcon />}
                            onClick={() => onAddSite(group.id!)}
                            sx={{ mt: 0.5 }}
                            className='nav-empty-add-site'
                        >
                            添加卡片
                        </Button>
                    )}
                </Box>
            );
        }

        // 「最近访问」虚拟分组：由 App 按 7 天内点击次数倒序取好前 10 个，
        // 这里保持原顺序平铺，不再分「今天 / 昨天 / 更早」小节
        if (group.id === RECENT_GROUP_ID) {
            return (
                <Box
                    sx={{
                        display: viewMode === "list" ? "block" : "flex",
                        flexWrap: "wrap",
                        margin: gridGap,
                    }}
                >
                    {sitesToRender.map(site => (
                        <Box key={site.id} sx={cardBoxSx}>
                            <SiteCard
                                site={site}
                                onUpdate={onUpdate}
                                onDelete={onDelete}
                                isEditMode={false}
                                highlight={searchQuery}
                                selectMode={selectMode}
                                selected={selectedSet.has(site.id as number)}
                                onToggleSelect={onToggleSelect}
                            />
                        </Box>
                    ))}
                </Box>
            );
        }

        // 命中闸门：动态加载行窗口组件。Suspense fallback 只画**当前小批**（PAGE_SIZE 张），
        // 绝不闪出 200+ 张全量卡；chunk 到位后无缝换成可见行 + overscan + 上下占位。
        if (virtualGate) {
            const renderSite = (site: Site, idx: number) => (
                <SiteCard
                    site={site}
                    onUpdate={onUpdate}
                    onDelete={onDelete}
                    isEditMode={false}
                    index={idx}
                    highlight={searchQuery}
                    selectMode={selectMode}
                    selected={selectedSet.has(site.id as number)}
                    onToggleSelect={onToggleSelect}
                />
            );
            return (
                <Suspense
                    fallback={
                        <Box
                            sx={{
                                display: viewMode === "list" ? "block" : "flex",
                                flexWrap: "wrap",
                                margin: gridGap,
                            }}
                        >
                            {sitesToRender.slice(0, PAGE_SIZE).map((site, idx) => (
                                <Box key={site.id ?? idx} sx={cardBoxSx}>
                                    {renderSite(site, idx)}
                                </Box>
                            ))}
                        </Box>
                    }
                >
                    <VirtualSiteRows
                        sites={sitesToRender}
                        viewMode={viewMode}
                        density={density}
                        resetKey={`${group.id}|${viewMode}|${density}`}
                        gridGap={gridGap}
                        cellWidth={cardBoxSx.width}
                        renderSite={renderSite}
                    />
                </Suspense>
            );
        }

        // 卡片特别多的分组：只渲染当前这一批，剩的等滚动到哨兵再补
        const visibleSites = sitesToRender.slice(0, visibleCount);
        const hasMore = sitesToRender.length > visibleCount;

        return (
            <Box
                sx={{
                    display: viewMode === "list" ? "block" : "flex",
                    flexWrap: "wrap",
                    margin: gridGap, // 抵消内部padding，确保边缘对齐
                }}
            >
                {visibleSites.map((site, idx) => (
                    <Box key={site.id} sx={cardBoxSx}>
                        <SiteCard
                            site={site}
                            onUpdate={onUpdate}
                            onDelete={onDelete}
                            isEditMode={false}
                            index={idx}
                            highlight={searchQuery}
                            selectMode={selectMode}
                            selected={selectedSet.has(site.id as number)}
                            onToggleSelect={onToggleSelect}
                        />
                    </Box>
                ))}
                {hasMore && (
                    <Box
                        ref={sentinelRef}
                        sx={{
                            width: "100%",
                            py: 1.5,
                            textAlign: "center",
                            color: "text.secondary",
                            fontSize: 12,
                        }}
                    >
                        继续滚动加载剩余 {sitesToRender.length - visibleCount} 个…
                    </Box>
                )}
            </Box>
        );
    };

    // 保存站点排序
    const handleSaveSiteOrder = () => {
        onSaveSiteOrder(group.id!, sites);
    };

    // 正常模式或站点排序模式下渲染完整的分组卡片
    return (
        <Paper
            ref={panelRef}
            elevation={0}
            id={`group-anchor-${group.id}`}
            data-group-anchor={group.id}
            className='nav-group-panel'
            data-sort-mode={sortMode}
            style={{ ["--group-accent" as string]: accentColor || undefined }}
            sx={{
                borderRadius: "var(--radius-lg)",
                p: { xs: 2, sm: 3 },
                // 与卡片同源的毛玻璃，只是更淡一层，形成「面板 → 卡片」的层次
                background: "var(--surface-panel)",
                backdropFilter: "blur(var(--blur-md)) saturate(1.3)",
                WebkitBackdropFilter: "blur(var(--blur-md)) saturate(1.3)",
                border: "1px solid var(--border-subtle)",
                boxShadow: "var(--shadow-2)",
                // ⚠️ 不写 all：原来 `all 0.3s` + hover 的 scale(1.005) 会把整块面板
                // （连同 backdrop-filter / border-color / box-shadow）一起拉进补间，
                // 数据刷新时分组框闪一下蓝色高亮、整列轻微缩放就是它 —— 用户实测的抖动。
                // 现在只补间真正会变的两项，时长压到 0.16s，且不再有任何 transform。
                // backdrop-filter 继续单独钉成 0s：这个属性一旦参与补间，浏览器就得
                // 逐帧重新采样面板背后的像素，圆角边界采样补不齐会透出一圈暗边。
                transition:
                    "box-shadow 0.16s ease, border-color 0.16s ease, backdrop-filter 0s, -webkit-backdrop-filter 0s",
                // 触屏设备没有真正的 hover，别让点击后的粘滞 :hover 把蓝框钉在面板上
                "@media (hover: hover)": {
                    "&:hover": {
                        boxShadow: "var(--shadow-3)",
                        borderColor: (theme) => theme.palette.primary.main,
                    },
                },
            }}
        >
            <Box
                className='nav-sticky'
                sx={{
                    display: 'flex',
                    flexDirection: { xs: 'column', sm: 'row' },
                    justifyContent: 'space-between',
                    alignItems: { xs: 'flex-start', sm: 'center' },
                    mb: isCollapsed ? 0 : 2.5,
                    gap: 1,
                    py: 1,
                    px: 1,
                    mx: -1,

                    // 5% 分组强调色做底：卡片滑过时既能糊掉背后，又能看出「这是哪一组」；
                    // 透明度压得很低，避免九个分组变成九块彩色补丁。
                    bgcolor: "color-mix(in srgb, var(--group-accent) 4%, transparent)",
                    border: "1px solid color-mix(in srgb, var(--group-accent) 9%, transparent)",
                    borderRadius: "var(--radius-md, 10px)",

                    backdropFilter: "blur(var(--blur-sm))",
                    WebkitBackdropFilter: "blur(var(--blur-sm))"
                }}>
                <Box
                    sx={{
                        display: "flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 0.5,
                        // ⚠️ 必须能收缩：超长分组名（连续无空格字符）在 flex 行里默认
                        // min-width:auto 拒绝收缩，会把整条头部连同右侧「编辑/分享」
                        // 工具条一起撑出视口 —— 用户就再也点不到「编辑分组」了
                        // （2026-10-18 用户报告「整个分组不能编辑」）。
                        minWidth: 0,
                        flex: "1 1 auto",
                    }}
                >
                    {/* 分组强调色条：没单独设色时按分组 id 自动给一个稳定色 */}
                    <Box
                        className='nav-group-accent-bar'
                        sx={{
                            // 只是一条细线标记，不铺整块背景：宽度由 token 统一控制
                            width: "var(--group-accent-width)",
                            height: 20,
                            borderRadius: "var(--radius-xs)",
                            bgcolor: "var(--group-accent)",
                            flexShrink: 0,
                        }}
                    />
                    <Tooltip title={isCollapsed ? "展开分组" : "收起分组"}>
                        <IconButton
                            size='small'
                            onClick={toggleCollapsed}
                            aria-label={isCollapsed ? "展开分组" : "收起分组"}
                            aria-expanded={!isCollapsed}
                            // 6 + 20 + 6 = 32px，small 默认的 5px 内边距只有 30
                            sx={{ ml: -0.5, p: 0.75 }}
                        >
                            {isCollapsed ? (
                                <ExpandMoreIcon fontSize='small' />
                            ) : (
                                <ExpandLessIcon fontSize='small' />
                            )}
                        </IconButton>
                    </Tooltip>
                    <Typography
                        variant='h5'
                        component='h2'
                        sx={{
                            fontWeight: '600',
                            color: 'text.primary',
                            mb: { xs: 1, sm: 0 },
                            // 超长 / 连续无空格的分组名在标题处断行，不横向撑破头部
                            wordBreak: 'break-all',
                            overflowWrap: 'anywhere',
                            minWidth: 0,
                        }}>
                        {group.name}
                        {/* L3：虚拟分组与真实分组平级混排，但它不能增删改 ——
                            给一个「智能视图」角标说清楚为什么没有管理入口。 */}
                        {isVirtualGroup ? (
                            <Typography
                                component='span'
                                variant='caption'
                                sx={{
                                    ml: 0.75,
                                    px: 0.6,
                                    py: 0.1,
                                    borderRadius: 'var(--radius-xs, 6px)',
                                    border: '1px solid var(--neutral-hairline)',
                                    color: 'text.secondary',
                                    fontSize: 11,
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                智能视图
                            </Typography>
                        ) : null}
                    </Typography>
                    <Box
                        component='span'
                        sx={{
                            ml: 0.75,
                            mb: { xs: 1, sm: 0 },
                            px: 0.85,
                            py: 0.15,
                            borderRadius: "999px",
                            border: "1px solid color-mix(in srgb, var(--group-accent) 16%, transparent)",
                            bgcolor: "color-mix(in srgb, var(--group-accent) 9%, transparent)",
                            color: "text.secondary",
                            fontSize: 11.5,
                            fontWeight: 500,
                            lineHeight: 1.5,
                            whiteSpace: "nowrap",
                        }}
                    >
                        {group.sites.length} 个站点
                    </Box>
                </Box>

                {globalSiteSort && (
                    <Typography
                        variant='caption'
                        sx={{
                            color: 'text.secondary',
                            display: { xs: 'none', sm: 'inline' },
                            alignSelf: 'center'
                        }}>
                        可拖拽卡片到其他分组
                    </Typography>
                )}

                {/* 分组工具条：平时是安静的导航，编辑 / 多选 / 排序态才常显 */}
                <Box
                    role='group'
                    aria-label={`${group.name} 分组操作`}
                    className={
                        sortMode === "None" && !selectMode
                            ? "nav-group-tools"
                            : "nav-group-tools nav-group-tools-active"
                    }
                    sx={{ 
                        display: 'flex', 
                        flexDirection: { xs: 'row', sm: 'row' }, 
                        gap: 1,
                        width: { xs: '100%', sm: 'auto' },
                        flexWrap: 'wrap',
                        justifyContent: { xs: 'flex-start', sm: 'flex-end' }
                    }}
                >
                    {/* 「最近访问」是本地统计出来的名单，只给一个一键清空 */}
                    {sortMode === "None" && group.id === RECENT_GROUP_ID ? (
                        <Button
                            variant='outlined'
                            color='primary'
                            size='small'
                            startIcon={<DeleteSweepIcon />}
                            onClick={handleClearRecent}
                            sx={{
                                minWidth: "auto",
                                fontSize: { xs: "0.75rem", sm: "0.875rem" },
                            }}
                        >
                            清空
                        </Button>
                    ) : isCurrentEditingGroup ? (
                        <>
                            {/* 编辑态把「新增」一并摆出来：改顺序时最常见的下一步就是补卡片 */}
                            {onAddSite && (
                                <Button
                                    variant='outlined'
                                    color='primary'
                                    size='small'
                                    className='nav-add-site-btn'
                                    startIcon={<AddIcon />}
                                    onClick={() => onAddSite(group.id!)}
                                    sx={{ 
                                        minWidth: 'auto',
                                        fontSize: { xs: '0.75rem', sm: '0.875rem' }
                                    }}
                                >
                                    添加卡片
                                </Button>
                            )}
                            <Button
                                variant='contained'
                                color='primary'
                                size='small'
                                startIcon={<SaveIcon />}
                                onClick={handleSaveSiteOrder}
                                sx={{ 
                                    minWidth: 'auto',
                                    fontSize: { xs: '0.75rem', sm: '0.875rem' }
                                }}
                            >
                                保存顺序
                            </Button>
                        </>
                    ) : selectMode && canManageGroup ? (
                        <Button
                            variant='outlined'
                            color='primary'
                            size='small'
                            className='nav-select-group-btn'
                            onClick={() => {
                                const ids = orderedSites
                                    .map(site => site.id)
                                    .filter((id): id is number => typeof id === "number");
                                const allSelected =
                                    ids.length > 0 && ids.every(id => selectedSet.has(id));
                                ids.forEach(id => {
                                    if (allSelected === selectedSet.has(id)) {
                                        onToggleSelect?.(id);
                                    }
                                });
                            }}
                            sx={{
                                minWidth: "auto",
                                fontSize: { xs: "0.75rem", sm: "0.875rem" },
                            }}
                        >
                            {orderedSites.length > 0 &&
                            orderedSites.every(site => selectedSet.has(site.id as number))
                                ? "取消本组"
                                : "全选本组"}
                        </Button>
                    ) : (
                        sortMode === "None" && canManageGroup && !selectMode && (
                            <>
                                {onAddSite && (
                                    <Button
                                        variant='text'
                                        color='primary'
                                        size='small'
                                        onClick={() => onAddSite(group.id!)}
                                        startIcon={<AddIcon />}
                                        sx={{ 
                                            minWidth: 'auto',
                                            fontSize: { xs: '0.75rem', sm: '0.875rem' },
                                            // 分组头有 4% 强调色淡底，primary.main 只有 4.38:1；
                                            // 用项目里那枚「淡底上的强调文字」token。
                                            color: "var(--accent-on-wash)",
                                        }}
                                    >
                                        添加卡片
                                    </Button>
                                )}
                                <IconButton
                                    className='nav-group-more'
                                    color='primary'
                                    size='small'
                                    aria-label='更多分组操作'
                                    aria-haspopup='menu'
                                    aria-expanded={Boolean(toolsAnchor)}
                                    onClick={event => setToolsAnchor(event.currentTarget)}
                                    sx={{ alignSelf: 'center' }}
                                >
                                    <MoreHorizIcon fontSize='small' />
                                </IconButton>
                                <Menu
                                    anchorEl={toolsAnchor}
                                    open={Boolean(toolsAnchor)}
                                    onClose={() => setToolsAnchor(null)}
                                    slotProps={{ list: { "aria-label": `${group.name} 更多操作`, dense: true } }}
                                >
                                    <MenuItem
                                        onClick={() => {
                                            setToolsAnchor(null);
                                            onStartSiteSort(group.id!);
                                        }}
                                    >
                                        <SortIcon fontSize='small' sx={{ mr: 1 }} />
                                        排序
                                    </MenuItem>
                                    {onUpdateGroup && onDeleteGroup && (
                                        <MenuItem
                                            onClick={() => {
                                                setToolsAnchor(null);
                                                handleEditClick();
                                            }}
                                        >
                                            <EditIcon fontSize='small' sx={{ mr: 1 }} />
                                            编辑分组
                                        </MenuItem>
                                    )}
                                    {onShareGroup && (
                                        <MenuItem
                                            data-group-share-entry='1'
                                            onClick={() => {
                                                setToolsAnchor(null);
                                                onShareGroup(group.id!);
                                            }}
                                        >
                                            <ShareIcon fontSize='small' sx={{ mr: 1 }} />
                                            分享分组
                                        </MenuItem>
                                    )}
                                </Menu>
                            </>
                        )
                    )}
                </Box>
            </Box>

            {/* 站点卡片区域（收起时隐藏） */}
            <Collapse
                in={!isCollapsed}
                timeout={skipEntryTransition ? 0 : 250}
                unmountOnExit={false}
            >
                {sitesMounted ? (
                    renderSites()
                ) : (
                    <Box
                        data-placeholder-height={placeholderHeight}
                        sx={{ height: placeholderHeight }}
                    />
                )}
            </Collapse>

            {/* 编辑分组弹窗
                ⚠️ 2026-10-13：这里原来是 `<Suspense>` 无条件包着，而 React.lazy 只要
                被**渲染**就会立刻去下载那个块 —— open=false 也照下不误。首页有 N 个分组
                就白下 N 次（实测首屏为此多发一个 3.9 KB 的请求）。
                改 `ChunkBoundary when={editDialogOpen}`：只有真点开才挂载、才下载，
                关闭后延迟 320ms 卸载（MUI 退出过渡约 195ms，别把动画掐掉）。 */}
            {onUpdateGroup && onDeleteGroup && canManageGroup && (
                <ChunkBoundary when={editDialogOpen}>
                    <EditGroupDialog
                        open={editDialogOpen}
                        group={group}
                        onClose={() => setEditDialogOpen(false)}
                        onSave={handleUpdateGroup}
                        onDelete={handleDeleteGroup}
                        color={accentColor}
                        onColorChange={
                            onAccentChange
                                ? next => onAccentChange(group.id!, next)
                                : undefined
                        }
                    />
                </ChunkBoundary>
            )}
        </Paper>
    );
};

// 用 memo 包一层：父级 App 的无关状态变化（Snackbar、主题、对话框等）不再触发所有分组重渲染。
// 生效前提是父级传入的回调都用 useCallback 保持了稳定引用。
export default memo(GroupCard);
