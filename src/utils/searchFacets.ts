// src/utils/searchFacets.ts
// 搜索分面的纯计算（2026-12-20）：把「当前查询命中的站点集合」压成几组可点的 facet。
//
// 口径（**计数不随分面筛选变化**）：
//   · 输入只有「关键词 / 高级语法 / 语义搜索」之后的命中分组（useSiteSearch 的 semanticGroups）
//     —— 星标、标签、失效、分组 facet 自己的选择**都不参与计数**。这样 chip 上的数字在
//     用户点选时保持稳定（"这个分组里命中 3 条"不会因为先勾了星标变成 1 条），
//     点击只是继续收窄，不会出现「点着点着选项自己没了」。
//   · 分组 facet：命中的各分组 + 站点数；按站点数降序，取前 GROUP_FACET_LIMIT 个。
//   · 标签 facet：命中站点里出现过的标签 + 「点击它会命中的站点数」；
//     层级语义直接用 utils/tagTree（buildTagTree 补隐式父节点、tagMatches 前缀匹配），
//     所以「工作」这个父 chip 的计数 = 带「工作」或其任何子标签的命中站点数 ——
//     和点下去的结果严格一致（不重复造一套匹配规则）。
//   · 状态 facet：星标数 / 失效数（失效判定与列表筛选同一判据 normalizeKey(url) 查表）。
//
// 都是纯函数、没有 React 依赖 —— 单测直接喂数据，DOM 交互留给组件/App 用例。
import type { GroupWithSites } from "../types";
import type { TagMap } from "./tagOps";
import { normalizeKey, type DeadLinks } from "./linkHealth";
import { buildTagTree, flattenTagTree, normalizeTag, tagMatches } from "./tagTree";

/** 分组 facet 最多显示几个（多了挤成两行，也会把最相关的挤下去） */
export const GROUP_FACET_LIMIT = 6;
/** 标签 facet 最多显示几个 */
export const TAG_FACET_LIMIT = 8;

export interface GroupFacet {
    id: number;
    name: string;
    /** 该分组在当前查询下命中的站点数 */
    count: number;
}

export interface TagFacet {
    /** 完整路径（点击时就是把它交给 toggleActiveTag） */
    tag: string;
    /** 末段（界面显示用；层级语义同在 tagTree） */
    label: string;
    depth: number;
    /** 点下去会命中的站点数（含子标签，按 tagMatches） */
    count: number;
}

export interface SearchFacets {
    /** 当前查询命中的站点总数（各 facet 的计数分母） */
    total: number;
    groups: GroupFacet[];
    tags: TagFacet[];
    /** 命中里星标站点的数量 */
    starred: number;
    /** 命中里失效站点的数量 */
    dead: number;
}

export interface BuildSearchFacetsInput {
    /** useSiteSearch 的 semanticGroups：已应用关键词 / 高级语法 / 语义搜索，未应用 facet 筛选 */
    groups: GroupWithSites[];
    /** 站点 id → 标签名列表（UIPrefsContext 的 tags） */
    tags: TagMap;
    /** 星标站点 id 列表 */
    starred: number[];
    /** 失效表（deriveDeadLinks 的结果；键与 linkHealth 一致，要先 normalizeKey） */
    deadLinks: DeadLinks;
    groupLimit?: number;
    tagLimit?: number;
}

export function buildSearchFacets(input: BuildSearchFacetsInput): SearchFacets {
    const { groups, tags, starred, deadLinks } = input;
    const groupLimit = input.groupLimit ?? GROUP_FACET_LIMIT;
    const tagLimit = input.tagLimit ?? TAG_FACET_LIMIT;
    const starSet = new Set(starred);

    let total = 0;
    let starCount = 0;
    let deadCount = 0;
    const groupRows: GroupFacet[] = [];
    /** 命中站点里带标签的那些：只留归一化、去重后的标签列表（计数只认它们） */
    const tagged: string[][] = [];

    for (const group of groups) {
        const sites = group.sites ?? [];
        if (sites.length === 0) continue;
        total += sites.length;
        // 分组 facet 只来自真实分组（semanticGroups 不含「最近访问」那个虚拟组 ——
        // 它是 deriveDisplayedGroups 才前置进去的），所以每个 id 都能拿去筛。
        groupRows.push({ id: group.id, name: group.name, count: sites.length });
        for (const site of sites) {
            if (site.id !== undefined && starSet.has(site.id)) starCount += 1;
            if (deadLinks[normalizeKey(site.url ?? "")]) deadCount += 1;
            const own = (tags[String(site.id)] ?? [])
                .map(normalizeTag)
                .filter(Boolean);
            if (own.length > 0) tagged.push([...new Set(own)]);
        }
    }

    // 分组：数量降序；同数量保持输入顺序（分组本来的排列就是用户熟悉的那个）
    const groupFacets = groupRows
        .map((row, order) => ({ row, order }))
        .sort((a, b) => b.row.count - a.row.count || a.order - b.order)
        .slice(0, Math.max(0, groupLimit))
        .map(item => item.row);

    // 标签：先用 tagTree 把「隐式父节点」补齐成树再拍平，然后对每个候选路径按 tagMatches
    // 数命中站点（一个站点同时带「工作」和「工作/项目A」只算一次 —— 点一下它确实只出现一张卡）。
    const distinct = [...new Set(tagged.flat())];
    const tagRows: TagFacet[] = flattenTagTree(buildTagTree(distinct))
        .map(node => {
            let count = 0;
            for (const own of tagged) {
                if (own.some(t => tagMatches(t, node.path))) count += 1;
            }
            return { tag: node.path, label: node.label, depth: node.depth, count };
        })
        .filter(row => row.count > 0)
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
        .slice(0, Math.max(0, tagLimit));

    return {
        total,
        groups: groupFacets,
        tags: tagRows,
        starred: starCount,
        dead: deadCount,
    };
}
