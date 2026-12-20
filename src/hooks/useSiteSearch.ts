// 搜索与筛选的派生链：关键词 → 检索索引 → 高级语法 → 语义叠加 → 星标/标签/失效
// → 渲染上限 → 「常用」置前。原来内联在 App 里（约 225 行纯计算），搬出来后 App
// 只剩一次调用。本次搬迁是原样搬运，行为与抽取前逐行一致。
import {
    useCallback,
    useDeferredValue,
    useEffect,
    useMemo,
    useState,
    type Dispatch,
    type SetStateAction,
} from "react";
import type { Site } from "../API/http";
import type { GroupWithSites } from "../types";
import type { TagMap } from "../utils/tagOps";
import { normalizeKey, type DeadLinks } from "../utils/linkHealth";
import type { VisitStat } from "../context/uiPrefsStore";
import {
    buildFavoritesGroup,
    deriveDisplayedGroups,
    truncateSearchGroups,
} from "../utils/siteView";
import {
    hasAdvancedSyntax,
    matchesAdvanced,
    matchesExcludes,
    parseAdvancedQuery,
} from "../utils/advancedSearch";
import { buildSearchIndex, matchesPrepared, prepareQuery, siteHaystack } from "../utils/search";
import { safeOpenSite } from "../utils/safeOpen";
import { tagMatches } from "../utils/tagTree";
import { buildSearchFacets, type SearchFacets } from "../utils/searchFacets";

export type UseSiteSearchParams = {
    groups: GroupWithSites[];
    /** 输入框里的原始关键词（未 trim、未小写） */
    searchQuery: string;
    /** 拼音词典已就绪且开关打开 */
    usePinyin: boolean;

    semanticSearch: boolean;
    semanticHits: { id: number; score: number }[];

    starred: number[];
    tags: TagMap;
    deadLinks: DeadLinks;
    starFilter: boolean;
    deadOnly: boolean;
    activeTags: string[];
    /** 搜索分面的分组筛选（单选；null = 不限）—— 只在有搜索词时存在，见下面 reset effect */
    groupFilter: number | null;
    setStarFilter: Dispatch<SetStateAction<boolean>>;
    setDeadOnly: Dispatch<SetStateAction<boolean>>;
    setActiveTags: Dispatch<SetStateAction<string[]>>;
    setGroupFilter: Dispatch<SetStateAction<number | null>>;

    /** 搜索面板的聚焦态与历史关键词（下拉面板要用） */
    searchFocused: boolean;
    searchHistory: string[];
    pushSearchHistory: (term: string) => void;
    setSearchFocused: Dispatch<SetStateAction<boolean>>;
    setActiveResult: Dispatch<SetStateAction<number>>;
    setSearchQuery: Dispatch<SetStateAction<string>>;
    searchInputRef: { current: HTMLInputElement | null };

    visits: Record<string, VisitStat>;
    favoritesEnabled: boolean;
    /** 左侧分组栏选中的分组（数字键 1~9 打开的就是它） */
    activeGroupId: number | null;
};

export function useSiteSearch({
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
}: UseSiteSearchParams) {
    // 按关键词筛选：命中「网站名称 / 网站链接 / 网站描述」的卡片会被保留，分组名命中则整组保留。
    // 用 useDeferredValue 把过滤推迟到空闲帧：输入框始终跟手，卡片多的时候也不会边打边卡。
    const query = useDeferredValue(searchQuery.trim().toLowerCase());

    // 检索索引：站点侧与分组侧的归一化文本只在**数据变了**时算一次。
    // 以前是每次按键对每个站点跑三趟正则，几千张卡片时输入会开始发涩。
    const searchIndex = useMemo(() => buildSearchIndex(groups), [groups]);
    // 高级语法（tag: / group: / url: / is: / -关键词）：先从输入里剥出来，
    // 剩下的自由词才交给普通检索。不写语法的人完全不受影响。
    const advancedQuery = useMemo(() => parseAdvancedQuery(query), [query]);
    // 查询侧同理：一个关键词只归一化一次，全站点复用
    const preparedQuery = useMemo(
        () => prepareQuery(advancedQuery.text),
        [advancedQuery.text]
    );

    const filteredGroups = useMemo(() => {
        if (!preparedQuery.text && !hasAdvancedSyntax(query)) return groups;

        return groups
            .map(group => {
                const groupHaystack =
                    group.id !== undefined ? searchIndex.groups.get(group.id) ?? "" : "";
                if (matchesPrepared(groupHaystack, group.name, preparedQuery, usePinyin)) {
                    return group;
                }
                const sites = group.sites.filter(site => {
                    // 索引里没有（刚离线新建、还没回填 id）就现算一次，别把它当成不命中
                    const entry = site.id !== undefined ? searchIndex.sites.get(site.id) : undefined;
                    if (
                        preparedQuery.text &&
                        !matchesPrepared(
                            entry?.haystack ?? siteHaystack(site),
                            entry?.name ?? site.name ?? "",
                            preparedQuery,
                            usePinyin
                        )
                    ) {
                        return false;
                    }
                    // 语法条件：tag: / group: / url: / is:
                    const own = tags[String(site.id)] ?? [];
                    if (
                        !matchesAdvanced(site, group.name, advancedQuery, {
                            tags: own,
                            starred: starred.includes(site.id as number),
                            // ⚠️ 键必须与 linkHealth 写入时一致：那边用 normalizeKey 归一化过
                            // （去 #hash / host 小写 / 去掉根路径的尾斜杠），这里拿原始 url
                            // 查表会永远查不到，「is:dead」「只看失效」全部失效。
                            dead: Boolean(deadLinks[normalizeKey(site.url ?? "")]),
                        })
                    ) {
                        return false;
                    }
                    // -排除词
                    return !matchesExcludes(site, group.name, advancedQuery.excludes);
                });
                return { ...group, sites };
            })
            .filter(group => group.sites.length > 0);
    }, [
        groups,
        query,
        preparedQuery,
        usePinyin,
        searchIndex,
        advancedQuery,
        tags,
        starred,
        deadLinks,
    ]);

    /**
     * 语义搜索的结果叠加。
     * 只在「开关开着且真的有命中」时生效：命中列表为空就原样保留关键词结果 ——
     * AI 没帮上忙不该变成「什么都看不到」。
     *
     * ⚠️ 2026-12-18 真实浏览器回归抓到：以前这里是叠在 `filteredGroups`（关键词过滤后的结果）
     * 之上的 —— 于是用户搜「看图的工具」时关键词一条都没命中，`filteredGroups` 是空数组，
     * 语义命中（明明有 7 条）也被乘成了空，界面一直提示「没有找到匹配的网站」，
     * 和「按意思搜也能找到没写这几个字的站点」的产品承诺彻底相反。
     * 语义命中必须从**全部站点**里挑（高级语法 group:/tag:/url:/is: 与 -排除词仍照常生效）。
     */
    const semanticGroups = useMemo(() => {
        if (!semanticSearch || semanticHits.length === 0) return filteredGroups;
        const order = new Map(semanticHits.map((hit, idx) => [String(hit.id), idx]));
        const hasAdvanced = hasAdvancedSyntax(query);
        return groups
            .map(group => {
                const sites = (group.sites ?? [])
                    .filter(site => {
                        if (!order.has(String(site.id))) return false;
                        const own = tags[String(site.id)] ?? [];
                        if (
                            hasAdvanced &&
                            !matchesAdvanced(site, group.name, advancedQuery, {
                                tags: own,
                                starred: starred.includes(site.id as number),
                                dead: Boolean(deadLinks[normalizeKey(site.url ?? "")]),
                            })
                        ) {
                            return false;
                        }
                        return !matchesExcludes(site, group.name, advancedQuery.excludes);
                    })
                    .slice()
                    .sort(
                        (a, b) =>
                            (order.get(String(a.id)) ?? 0) - (order.get(String(b.id)) ?? 0)
                    );
                return { ...group, sites };
            })
            .filter(group => group.sites.length > 0);
    }, [
        semanticSearch,
        semanticHits,
        filteredGroups,
        groups,
        query,
        advancedQuery,
        tags,
        starred,
        deadLinks,
    ]);

    // 星标 / 标签筛选：在搜索结果之上再叠一层。
    // 标签取交集（同时带「工具」「AI」两个标签才命中），星标是独立的开关。
    const matchFilters = useCallback(
        (site: Site) => {
            if (starFilter && !starred.includes(site.id as number)) return false;
            // 「只看失效」：只留检测出问题的那些链接
            // 同上：查表键必须归一化，否则「只看失效」筛选不出任何东西
            if (deadOnly && !deadLinks[normalizeKey(site.url ?? "")]) return false;
            if (activeTags.length === 0) return true;
            const own = tags[String(site.id)] ?? [];
            // B4 标签层级（2026-10-22）：选中项之间仍是「且」，但**每个选中项内部**
            // 走层级匹配 —— 选「工作」= 命中「工作」及「工作/xxx」全部子标签，
            // 否则用户得把每个子标签都点一遍。老标签没有 / ，行为与原来完全一致。
            return activeTags.every(sel => own.some(t => tagMatches(t, sel)));
        },
        [starFilter, starred, deadOnly, deadLinks, activeTags, tags]
    );

    const visibleGroups = useMemo(() => {
        // 从语义结果出发：语义命中已经收窄过一轮；分组 facet（搜索时才有）与
        // 星标 / 标签 / 失效依次叠在它上面。
        // 分组 facet 与高级语法 `group:` 互不替代：`group:` 在 semanticGroups 里已经生效，
        // 这里只是再 AND 一层 —— 两者指向同一组时照常命中，指向不同组时为空（用户同时
        // 下了两条互斥的指令，如实给空结果，不偷偷丢掉其中一条）。
        const scoped =
            groupFilter === null
                ? semanticGroups
                : semanticGroups.filter(group => group.id === groupFilter);
        if (!starFilter && !deadOnly && activeTags.length === 0) return scoped;
        return scoped
            .map(group => ({ ...group, sites: group.sites.filter(matchFilters) }))
            .filter(group => group.sites.length > 0);
    }, [semanticGroups, starFilter, deadOnly, activeTags, matchFilters, groupFilter]);

    // 分组 facet 只在搜索时可见（App 的 SearchFacets 只在 query 非空时渲染）；搜索一清空
    // 就必须把这个「看不见的过滤」撤掉，否则列表会永远少一个分组而界面上没有任何筛选项可点。
    useEffect(() => {
        if (!query && groupFilter !== null) setGroupFilter(null);
    }, [query, groupFilter, setGroupFilter]);

    // 一次性清掉星标 / 失效 / 标签 / 分组四档筛选（空状态里的「清除筛选」与分面栏「清除分面」用）
    // 都是 useState 的 setter，引用天生稳定 —— 列进依赖只是让 lint 说得清：
    // 「这个闭包读到的东西都在依赖里」，而不是靠「反正 setState 不会变」这种心照不宣。
    const clearAllFilters = useCallback(() => {
        setStarFilter(false);
        setDeadOnly(false);
        setActiveTags([]);
        setGroupFilter(null);
    }, [setStarFilter, setDeadOnly, setActiveTags, setGroupFilter]);

    // 点标签：多选取交集，再点一次取消
    const toggleActiveTag = useCallback(
        (tag: string) => {
            setActiveTags(prev =>
                prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag]
            );
        },
        [setActiveTags]
    );

    // 检出失效的链接条数：决定是否显示「只看失效」入口。
    // ⚠️ 必须按「当前站点里被标失效的数量」计，而不是 deadLinks 的键数——
    // 探测结果里可能留着已删除 / 已改址站点的陈旧条目，按键数计会出现
    // 「只看失效 1」点进去却筛出 0 的自相矛盾（2026-10-18 用户报告）。
    // 这里与 visibleGroups 的筛选完全同一判据（normalizeKey(url) 查表），两边永远自洽。
    const deadCount = useMemo(() => {
        if (Object.keys(deadLinks).length === 0) return 0;
        let n = 0;
        for (const group of groups) {
            for (const site of group.sites) {
                if (deadLinks[normalizeKey(site.url ?? "")]) n += 1;
            }
        }
        return n;
    }, [groups, deadLinks]);

    // 筛选生效时页面里还剩多少张卡片（搜索结果计数要用）
    const matchedCount = useMemo(
        () => visibleGroups.reduce((sum, group) => sum + group.sites.length, 0),
        [visibleGroups]
    );

    // 命中太多时先只渲染一部分：几百张卡片一次性铺开会卡住输入（实测一次过滤 ~116ms），
    // 计数照常按真实命中数显示，只是不把它们全部挂到 DOM 上。
    //
    // 「先卡先后 meets 两个上限」：
    //   - 每组最多 24 条：不让搜索结果里出现某个大分组铺满整页
    //   - 全局最多 60 条：这才是真正的 DOM 上限。以前只对每组各截 24，
    //     五个分组各命中 24 条就是 120 张卡，全局上限形同虚设。
    const SEARCH_PER_GROUP_LIMIT = 24;
    const SEARCH_TOTAL_LIMIT = 60;
    const searchTruncated = query ? matchedCount > SEARCH_TOTAL_LIMIT : false;

    // 「显示全部」是**跟着关键词走**的：记的是展开时的那个 query，
    // 换个关键词自动回到收起态（否则上一轮的展开会莫名其妙带进新搜索）。
    // 它比起 useEffect 重置的好处是不会多一轮渲染，也不存在依赖写漏。
    const [expandedQuery, setExpandedQuery] = useState<string | null>(null);
    const searchExpanded = query !== "" && expandedQuery === query;
    const expandAllResults = useCallback(() => setExpandedQuery(query), [query]);
    const collapseAllResults = useCallback(() => setExpandedQuery(null), []);

    const renderGroups = useMemo(
        () =>
            truncateSearchGroups(
                visibleGroups,
                SEARCH_TOTAL_LIMIT,
                SEARCH_PER_GROUP_LIMIT,
                !searchTruncated || searchExpanded
            ),
        [visibleGroups, searchTruncated, searchExpanded]
    );
    // 「当前分组」：左侧栏选中的那个；没选中就取第一个可见分组。
    // 数字键 1~9 打开的就是这个分组里的第 N 张卡片。
    const currentGroupSites = useMemo(() => {
        if (renderGroups.length === 0) return [] as Site[];
        const picked =
            activeGroupId != null ? renderGroups.find(g => g.id === activeGroupId) : undefined;
        // length === 0 已在上面返回；这里再收窄一次，别用 `!`
        const group = picked ?? renderGroups[0];
        return group ? group.sites : ([] as Site[]);
    }, [renderGroups, activeGroupId]);

    // 卡片很多时整体关掉入场动画：几百张同时跑 transform 动画，
    // 合成开销比动画本身还贵，视觉上也看不出「依次浮现」了
    const ENTRY_ANIMATION_LIMIT = 60;
    const reduceEntryAnimation = matchedCount > ENTRY_ANIMATION_LIMIT;

    const renderedCount = useMemo(
        () => (searchTruncated ? renderGroups.reduce((sum, g) => sum + g.sites.length, 0) : matchedCount),
        [searchTruncated, renderGroups, matchedCount]
    );

    // 下拉面板的扁平结果：跨分组取前 8 条，够用又不至于太长
    const flatResults = useMemo(() => {
        if (!query) return [];
        const items: { site: Site; groupName: string }[] = [];
        for (const group of visibleGroups) {
            for (const site of group.sites) {
                items.push({ site, groupName: group.name });
                if (items.length >= 8) break;
            }
            if (items.length >= 8) break;
        }
        return items;
    }, [visibleGroups, query]);

    const dropdownOpen = query.length > 0 && searchFocused && flatResults.length > 0;
    // 没有输入但曾经搜过：把历史关键词亮出来，点一下就能接着搜
    const historyOpen = searchFocused && query.length === 0 && searchHistory.length > 0;

    // 打开下拉面板里的某一项（用户主动选择，直接前台打开）
    const openResult = (site: Site) => {
        setSearchFocused(false);
        // 从搜索面板打开的，把这次关键词记进搜索历史
        if (searchQuery.trim()) pushSearchHistory(searchQuery);
        if (site.url) {
            safeOpenSite(site.url);
        }
    };

    // 点历史关键词：回填到搜索框并保持聚焦，方便直接回车打开
    const applyHistoryTerm = (term: string) => {
        setSearchQuery(term);
        setActiveResult(0);
        setSearchFocused(true);
        searchInputRef.current?.focus();
    };

    // 「最近访问」虚拟分组：7 天内点开过、且点开次数最多的前 10 个网站
    // （纯派生逻辑抽到 utils/siteView.ts，便于单测，不再和 App 绑死）
    const favoritesGroup = useMemo(
        () => buildFavoritesGroup(groups, visits),
        [groups, visits]
    );

    // 「最近访问」虚拟分组也要服分组 facet：它混着各组的站点，不夹这一层就会在
    // 「只看某分组」时把别的分组的常用站点又前置出来（点下去没反应）。
    const favoriteFilter = useCallback(
        (site: Site) =>
            (groupFilter === null || site.group_id === groupFilter) && matchFilters(site),
        [groupFilter, matchFilters]
    );

    // 真正渲染的分组列表：常用置前（排序模式与关闭时不插）
    const displayedGroups = useMemo(
        () =>
            deriveDisplayedGroups(
                renderGroups,
                favoritesEnabled,
                favoritesGroup,
                query,
                favoriteFilter,
                usePinyin
            ),
        [renderGroups, favoritesEnabled, favoritesGroup, query, favoriteFilter, usePinyin]
    );

    /**
     * 搜索分面（2026-12-20）：从 semanticGroups —— 已应用关键词 / 高级语法 / 语义搜索、
     * **未**叠加星标 / 标签 / 失效 / 分组 facet 的命中集合 —— 计数。所以 chip 上的数字
     * 在点选分面时保持稳定，点击只是继续收窄；口径与理由见 utils/searchFacets.ts。
     * 没有搜索词时没有分面（App 也不渲染分面栏）。
     */
    const facets: SearchFacets | null = useMemo(
        () =>
            query
                ? buildSearchFacets({ groups: semanticGroups, tags, starred, deadLinks })
                : null,
        [query, semanticGroups, tags, starred, deadLinks]
    );
    return {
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
    };
}
