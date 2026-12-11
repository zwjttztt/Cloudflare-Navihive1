// src/API/mock/sites.ts
// 演示模式的**分组 / 站点域**（R-04 按领域拆 mock.ts）。
//
// 两个跨域工具也住在这里，因为它们的语义只跟「站点 ↔ 笔记绑定」有关：
//   · withBoundNote(notes, site)：给站点带出绑定的那篇笔记（真机是 SQL 子查询）
//   · releaseSiteBinding(notes, siteId, keepNoteId)：一站一笔记的解绑
// 主文件的 bootstrap 与笔记域的 create/update 都调这两个导出的纯函数。
import type { Group, Note, Site, SiteOrderUpdateResult, SiteBatchDeleteResult } from "../http";
import type { MockRecycleItem } from "./recycle";

/**
 * 站点侧带出「绑定的那篇笔记」（#477）—— 与真机 SITE_SELECT_WITH_NOTE 对齐。
 *
 * 真机是 SQL 相关子查询，这里就是在内存里查一遍；规则必须一致：
 * 同一个站点有多条时取「最近更新的那条」（真机 ORDER BY updated_at DESC, id DESC）。
 * 演示模式如果偷懒直接 find() 第一个，就会出现「演示里显示 A、真机上显示 B」。
 */
export function withBoundNote(notes: Note[], site: Site): Site {
    const bound = notes
        .filter(n => typeof n.site_id === "number" && n.site_id === site.id)
        .sort(
            (a, b) =>
                String(b.updated_at || "").localeCompare(String(a.updated_at || "")) ||
                (b.id || 0) - (a.id || 0)
        )[0];
    return { ...site, note_id: bound?.id ?? null, note_title: bound?.title ?? null };
}

/** 一站一笔记：把同一个站点上除 keepNoteId 之外的笔记全部解绑（keepNoteId=null 表示全解） */
export function releaseSiteBinding(notes: Note[], siteId: number, keepNoteId: number | null): void {
    for (const n of notes) {
        if (n.site_id === siteId && n.id !== keepNoteId) n.site_id = null;
    }
}

export interface SitesDeps {
    groups: Group[];
    sites: Site[];
    notes: Note[];
    bin: MockRecycleItem[];
    /** 回收站自增号：与回收站域共享同一个序列（主文件持有） */
    nextRecycleId: () => number;
}

export function createSitesImpl({ groups, sites, notes, bin, nextRecycleId }: SitesDeps) {
    return {
        async getGroups(): Promise<Group[]> {
            // 模拟网络延迟
            await new Promise(resolve => setTimeout(resolve, 200));
            return [...groups];
        },

        async getGroup(id: number): Promise<Group | null> {
            await new Promise(resolve => setTimeout(resolve, 200));
            return groups.find(g => g.id === id) || null;
        },

        async createGroup(group: Group): Promise<Group> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const newGroup = {
                ...group,
                id: Math.max(0, ...groups.map(g => g.id || 0)) + 1,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            groups.push(newGroup);
            return newGroup;
        },

        async updateGroup(id: number, group: Partial<Group>): Promise<Group | null> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const index = groups.findIndex(g => g.id === id);
            if (index === -1) return null;

            const prev = groups[index];
            if (!prev) return null;
            const next = {
                ...prev,
                ...group,
                updated_at: new Date().toISOString(),
            };
            groups[index] = next;
            return next;
        },

        async deleteGroup(id: number): Promise<{ success: boolean; recycleId?: number }> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const index = groups.findIndex(g => g.id === id);
            if (index === -1) return { success: false };

            const group = groups[index];
            if (!group) return { success: false };
            const removedSites = sites.filter(s => s.group_id === id);
            const recycleId = nextRecycleId();
            bin.push({
                id: recycleId,
                kind: "group",
                name: `${group.name}（含 ${removedSites.length} 张卡片）`,
                deletedAt: Math.floor(Date.now() / 1000),
                group,
                sites: removedSites,
            });
            groups.splice(index, 1);
            return { success: true, recycleId };
        },

        async getSites(groupId?: number): Promise<Site[]> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const list = groupId ? sites.filter(site => site.group_id === groupId) : [...sites];
            return list.map(site => withBoundNote(notes, site));
        },

        // 实现其他方法，与NavigationClient保持一致的接口...
        async getSite(id: number): Promise<Site | null> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const site = sites.find(s => s.id === id);
            return site ? withBoundNote(notes, site) : null;
        },

        async getSiteSecret(id: number): Promise<string | null> {
            await new Promise(resolve => setTimeout(resolve, 120));
            return sites.find(s => s.id === id)?.password || null;
        },

        async createSite(site: Site): Promise<Site> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const newSite = {
                ...site,
                id: Math.max(0, ...sites.map(s => s.id || 0)) + 1,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            sites.push(newSite);
            return newSite;
        },

        async updateSite(id: number, site: Partial<Site>): Promise<Site | null> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const index = sites.findIndex(s => s.id === id);
            if (index === -1) return null;

            const prev = sites[index];
            if (!prev) return null;
            const next = {
                ...prev,
                ...site,
                updated_at: new Date().toISOString(),
            };
            sites[index] = next;
            return next;
        },

        async deleteSites(ids: number[]): Promise<SiteBatchDeleteResult> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const items: Array<{ id: number; recycleId?: number }> = [];
            const failed: number[] = [];
            for (const id of ids) {
                const index = sites.findIndex(s => s.id === id);
                if (index === -1) {
                    failed.push(id);
                    continue;
                }
                const site = sites[index];
                if (!site) {
                    failed.push(id);
                    continue;
                }
                const recycleId = nextRecycleId();
                bin.push({
                    id: recycleId,
                    kind: "site",
                    name: site.name,
                    deletedAt: Math.floor(Date.now() / 1000),
                    site,
                });
                sites.splice(index, 1);
                items.push({ id, recycleId });
            }
            return { items, failed };
        },

        async deleteSite(id: number): Promise<{ success: boolean; recycleId?: number }> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const index = sites.findIndex(s => s.id === id);
            if (index === -1) return { success: false };

            const site = sites[index];
            if (!site) return { success: false };
            const recycleId = nextRecycleId();
            bin.push({
                id: recycleId,
                kind: "site",
                name: site.name,
                deletedAt: Math.floor(Date.now() / 1000),
                site,
            });
            sites.splice(index, 1);
            return { success: true, recycleId };
        },

        /**
         * 演示模式的增量同步：演示数据全在本机内存里，没有「其它设备」这回事，
         * 所以恒回「没有删除」—— 提供这个方法只是为了形状对齐（App 靠
         * `typeof api.siteChanges === "function"` 决定要不要开轮询）。
         */
        async siteChanges(since?: string): Promise<{ deleted: number[]; since: string }> {
            void since;
            return { deleted: [], since: new Date().toISOString() };
        },

        async updateGroupOrder(groupOrders: { id: number; order_num: number }[]): Promise<boolean> {
            await new Promise(resolve => setTimeout(resolve, 200));
            for (const order of groupOrders) {
                const index = groups.findIndex(g => g.id === order.id);
                const group = index === -1 ? undefined : groups[index];
                if (group) {
                    group.order_num = order.order_num;
                }
            }
            return true;
        },

        async updateSiteOrder(
            siteOrders: { id: number; order_num: number; group_id?: number }[]
        ): Promise<SiteOrderUpdateResult> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const updated: number[] = [];
            const failed: number[] = [];
            for (const order of siteOrders) {
                const index = sites.findIndex(s => s.id === order.id);
                if (index === -1) {
                    failed.push(order.id);
                    continue;
                }
                const s = sites[index];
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
        },
    };
}

/** 分组/站点域的对外签名（声明合并回 MockNavigationClient 用） */
export type SitesApi = ReturnType<typeof createSitesImpl>;
