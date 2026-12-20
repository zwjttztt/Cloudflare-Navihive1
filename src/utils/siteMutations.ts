// 分组数组的纯变换：把「卡片写入 / 移除」这类只依赖 prev state 的计算从 App.tsx 里摘出来。
//
// 抽出来的理由：这些逻辑原本内联在 setGroups(prev => ...) 的回调里，是 App.tsx 里少数
// 「完全自洽、不碰任何其它状态」的部分——但写在组件里就没法单测。放到这里之后
// tests/siteMutations.test.ts 可以直接跑，组件侧只剩一行 setGroups(prev => f(prev, ...))。
//
// 引用稳定性是硬要求：没有实际变化时必须原样返回入参，否则被 memo 的 GroupCard / SiteCard
// 会因为无关改动整片重渲染（这是 App.tsx 里注释反复强调的性能前提）。
import type { Site } from "../API/http";
import type { GroupWithSites } from "../types";

/** 在分组数组里按 id 找一张卡片（跨分组遍历），找不到返回 null */
export function findSite(groups: GroupWithSites[], siteId: number): Site | null {
    for (const group of groups) {
        const hit = group.sites.find(site => site.id === siteId);
        if (hit) return hit;
    }
    return null;
}

/**
 * 把一张卡片写回分组数组：目标分组里已有就合并，没有就追加。
 *
 * 跨分组移动时额外做两件事：
 *   1. 排到目标分组末尾（沿用旧分组的 order_num 会和目标分组里的卡片撞号导致乱序）
 *   2. 从来源分组里移除
 *
 * 返回新的数组；没有命中任何分组时原样返回入参。
 */
export function upsertSite(groups: GroupWithSites[], site: Site): GroupWithSites[] {
    const targetIdx = groups.findIndex(group => group.id === site.group_id);
    const fromIdx = groups.findIndex(group => group.sites.some(item => item.id === site.id));
    // 跨分组移动：目标分组与来源分组不同
    const moved = fromIdx !== -1 && fromIdx !== targetIdx;

    let nextSite = site;
    const target = targetIdx >= 0 ? groups[targetIdx] : undefined;
    if (moved && target) {
        const maxOrder = target.sites.reduce(
            (max, item) => Math.max(max, item.order_num ?? 0),
            -1
        );
        nextSite = { ...site, order_num: maxOrder + 1 };
    }

    let changed = false;
    const next = groups.map((group, idx) => {
        if (idx === targetIdx) {
            const exists = group.sites.some(item => item.id === nextSite.id);
            const sites = exists
                ? group.sites.map(item =>
                      item.id === nextSite.id ? { ...item, ...nextSite } : item
                  )
                : [...group.sites, nextSite];
            changed = true;
            return {
                ...group,
                sites: [...sites].sort((a, b) => (a.order_num ?? 0) - (b.order_num ?? 0)),
            };
        }

        // 站点被移动到了其他分组：从原分组移除
        if (moved && idx === fromIdx) {
            changed = true;
            return { ...group, sites: group.sites.filter(item => item.id !== site.id) };
        }

        return group;
    });

    return changed ? next : groups;
}

/** 从分组数组里移除一张卡片；没找到就原样返回入参 */
export function removeSite(groups: GroupWithSites[], siteId: number): GroupWithSites[] {
    let changed = false;
    const next = groups.map(group => {
        if (!group.sites.some(item => item.id === siteId)) return group;
        changed = true;
        return { ...group, sites: group.sites.filter(item => item.id !== siteId) };
    });
    return changed ? next : groups;
}

/** 批量移除（多选删除用）：只重建真正命中的分组，一次遍历搞定 */
export function removeSites(groups: GroupWithSites[], siteIds: number[]): GroupWithSites[] {
    if (siteIds.length === 0) return groups;
    const doomed = new Set(siteIds);
    let changed = false;
    const next = groups.map(group => {
        if (!group.sites.some(item => item.id !== undefined && doomed.has(item.id))) return group;
        changed = true;
        return {
            ...group,
            sites: group.sites.filter(item => item.id === undefined || !doomed.has(item.id)),
        };
    });
    return changed ? next : groups;
}

/** 一张卡片的本机偏好：标签与星标。删卡片前留一份，撤销时挂回去 */
export interface SitePrefs {
    tags: string[];
    starred: boolean;
}

/**
 * 给一批卡片各留一份本机偏好快照（按站点 id 索引）。
 *
 * 为什么要快照：卡片一删，它的标签/星标就没有宿主了，会被一起清掉；
 * 撤销时（尤其是「按快照重建」那条路径，卡片会拿到**新 id**）必须按旧 id
 * 把这两样重新挂上，否则卡片回来了、标签却没了。
 *
 * 没有 id 的卡片（还没落库的）直接跳过 —— 它们本来就不可能有历史偏好。
 */
export function snapshotSitePrefs(
    sites: Site[],
    tags: Record<string, string[]>,
    starred: readonly number[]
): Map<number, SitePrefs> {
    const out = new Map<number, SitePrefs>();
    for (const site of sites) {
        if (site.id === undefined) continue;
        // 标签数组要复制一份：快照是「当时的记录」，跟原表共用引用的话
        // 后面有人往表里 push 一个标签，快照里也会跟着多出来
        out.set(site.id, {
            tags: [...(tags[String(site.id)] ?? [])],
            starred: starred.includes(site.id),
        });
    }
    return out;
}

/**
 * 批量删除的回执里挑出「真删成了」的 id。
 *
 * 判据是**有没有拿到回收站 id**：没拿到说明这一条在服务端就没删成（比如已被
 * 清掉、或者没权限），界面上必须把它留在原地 —— 摘掉一个其实还在的卡片，
 * 用户刷新后又冒出来，比删不掉更难解释。
 */
export function pickDeletedIds(items: { id: number; recycleId?: number }[]): number[] {
    return items.filter(item => item.recycleId !== undefined).map(item => item.id);
}

/**
 * 逐字段浅值比较（O(n)，不引入深比较库）。
 *
 * 只遍历 `next` 自己的键：服务端每次 bootstrap 都会重新解析出全新的对象，
 * 拿引用比会永远判「变了」，结构共享就失效了；而 `prev` 上可能有本机写入时
 * 顺带带上的额外字段（本地乐观更新合并出来的），那些不该让它一直判为不同。
 * 值只认基本类型 / null / undefined；遇到对象或数组（本数据结构里没有）按引用
 * 处理，引用不等就判变化 —— 刻意不做深比较。
 */
function shallowEqualByValue(prev: object, next: object): boolean {
    if (prev === next) return true;
    for (const key of Object.keys(next)) {
        // sites 是数组，交给 groupContentEqual 单独按张比；这里按引用比会永远判「变了」
        if (key === "sites") continue;
        const a = (prev as Record<string, unknown>)[key];
        const b = (next as Record<string, unknown>)[key];
        if (a === b) continue;
        // null 与 undefined 视为等价：服务端可能省略可选字段（note_id / updated_at …）
        if (a == null && b == null) continue;
        return false;
    }
    return true;
}

/**
 * 一个分组的内容是否完全一致：顶层字段（id / name / order_num …）按值比，
 * `sites` 按**顺序**逐张比（张数、id、order_num、标题、网址、图标、备注…）。
 * 排序变了或增删了卡片都会判 false，这正是需要换引用的情况。
 */
function groupContentEqual(prev: GroupWithSites, next: GroupWithSites): boolean {
    if (prev === next) return true;
    if (!shallowEqualByValue(prev, next)) return false;
    const aSites = prev.sites;
    const bSites = next.sites;
    if (aSites.length !== bSites.length) return false;
    for (let i = 0; i < aSites.length; i++) {
        const a = aSites[i];
        const b = bSites[i];
        // noUncheckedIndexedAccess：同长度下两者应同进同出，缺一即视为不一致
        if (a === undefined || b === undefined) return false;
        if (!shallowEqualByValue(a, b)) return false;
    }
    return true;
}

/**
 * 结构共享合并：把一次 bootstrap 构建好的分组数组与当前 state 比较。
 *
 * - 分组数量 / 顺序 / id 有变：直接用 next（该换就得换）；
 * - 内容完全相同的分组：**沿用 prev 里的旧对象引用**，让被 memo 的 GroupCard
 *   真正不重渲染（原来每次 setGroups(nextGroups) 都是全量新对象，整棵树白重渲染一遍）；
 * - 全部相同：**原样返回 prev**，连数组引用都不换。
 *
 * ⚠️ 这是掐断「挂载期 4+ 条刷新源交错落地 → 计数 9↔10 跳变 / 卡片时隐时现」
 * 的关键一环：内容没变就不产生任何新的 React 更新。调用方仍需自己保证
 * 「只接受最新的那次响应」（见 useSites 的 requestSeqRef）。
 *
 * ⚠️ 这里减少的是**重渲染次数**，不是靠重挂载重置状态：上游 `setGroups` 的全量替换
 * 本身只造成重渲染（同位置同类型复用同一实例，useRef / useState 不清空）。
 * 白块 / 灰点 / 卡片空白来自重渲染之后下游的条件分支切换与层级错位，
 * 不是「刷新把组件重新挂了一遍」。
 */
export function mergeGroupsPreservingRefs(
    prev: GroupWithSites[],
    next: GroupWithSites[]
): GroupWithSites[] {
    if (prev === next) return prev;
    if (prev.length !== next.length) return next;

    let changed = false;
    const merged: GroupWithSites[] = new Array<GroupWithSites>(next.length);
    for (let i = 0; i < next.length; i++) {
        const oldGroup = prev[i];
        const newGroup = next[i];
        // noUncheckedIndexedAccess：下标访问带 undefined；长度已对齐，理论不会缺，
        // 但缺了也不能把它当「内容相同」沿用旧引用（那样会把 undefined 留在结果里）
        if (oldGroup === undefined || newGroup === undefined) return next;
        if (oldGroup.id !== newGroup.id || !groupContentEqual(oldGroup, newGroup)) {
            merged[i] = newGroup;
            changed = true;
        } else {
            merged[i] = oldGroup;
        }
    }
    return changed ? merged : prev;
}

/**
 * 重建卡片时按快照恢复本机偏好。
 * 返回 true 表示这一步真的写了东西（调用方据此决定要不要提示）。
 */
export function describeRestoredPrefs(
    restored: Site[],
    prefs: Map<number, SitePrefs>
): { siteId: number; tags: string[]; starred: boolean }[] {
    const out: { siteId: number; tags: string[]; starred: boolean }[] = [];
    for (const site of restored) {
        if (site.id === undefined) continue;
        const pref = prefs.get(site.id);
        if (!pref) continue;
        if (pref.tags.length === 0 && !pref.starred) continue;
        out.push({ siteId: site.id, tags: pref.tags, starred: pref.starred });
    }
    return out;
}
