// src/utils/bulkMaintenance.ts
// 批量维护的**实现**：补全协议 / 重新检测 / 标为可访问。
//
// 为什么不是 hook：这些动作只在用户点开「维护」菜单时才用得到，属于典型懒块。
// App 只保留一个动态 import 的入口，避免把探活/更新逻辑背进首屏。
import type { Site } from "../API/http";
import type { GroupWithSites } from "../types";
import { normalizeUrl } from "./url";
import { markLink, markLinkAlive, probeLink } from "./linkHealth";
import { clearIconCache, iconCandidates } from "./iconCache";
import { forgetIconWarmup } from "./iconBatch";

interface BulkMaintenanceApi {
    updateSite: (id: number, patch: Partial<Site>) => Promise<Site | null>;
}

export interface BulkMaintenanceParams {
    selectedIds: number[];
    groupsRef: { current: GroupWithSites[] };
    api: BulkMaintenanceApi;
    setGroups: (updater: (prev: GroupWithSites[]) => GroupWithSites[]) => void;
    setDeadLinks: (next: Record<string, number>) => void;
    iconApi: string;
    notify: (text: string, level?: "success" | "error" | "info", ms?: number) => void;
    handleError: (message: string) => void;
}

export type BulkMaintenanceKind = "normalize" | "recheck" | "markAlive" | "icons";

function selectedSites(groups: GroupWithSites[], ids: number[]): Site[] {
    const wanted = new Set(ids);
    return groups.flatMap(group => group.sites).filter(site => site.id != null && wanted.has(site.id));
}

/** 简单并发池：避免一条命令把 50 个站点同时打出去 */
async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
    let index = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (index < items.length) {
            const item = items[index++];
            if (item !== undefined) await worker(item);
        }
    });
    await Promise.all(runners);
}

async function normalizeUrls(params: BulkMaintenanceParams): Promise<void> {
    const { selectedIds, groupsRef, api, setGroups, notify, handleError } = params;
    const sites = selectedSites(groupsRef.current, selectedIds);
    const candidates = sites.filter(site => site.url && !/^[a-z][a-z0-9+.-]*:/i.test(site.url));
    if (candidates.length === 0) {
        notify("选中的站点 URL 都已带协议，无需补全", "info");
        return;
    }
    let changed = 0;
    let failed = 0;
    for (const site of candidates) {
        const normalized = normalizeUrl(site.url || "");
        if (!normalized.ok || normalized.url === site.url) continue;
        try {
            await api.updateSite(site.id as number, { url: normalized.url });
            changed += 1;
        } catch (error) {
            failed += 1;
            handleError(`「${site.name || site.url}」补全协议失败：${(error as Error).message}`);
        }
    }
    if (changed > 0) {
        setGroups(prev =>
            prev.map(group => ({
                ...group,
                sites: group.sites.map(site => {
                    if (site.id == null || !selectedIds.includes(site.id)) return site;
                    if (!site.url || /^[a-z][a-z0-9+.-]*:/i.test(site.url)) return site;
                    const normalized = normalizeUrl(site.url);
                    return normalized.ok ? { ...site, url: normalized.url } : site;
                }),
            }))
        );
    }
    notify(
        failed > 0
            ? `已补全 ${changed} 个，${failed} 个失败（看提示）`
            : `已补全 ${changed} 个站点的 URL 协议`,
        failed > 0 ? "error" : "success"
    );
}

async function recheck(params: BulkMaintenanceParams): Promise<void> {
    const { selectedIds, groupsRef, setDeadLinks, notify } = params;
    const sites = selectedSites(groupsRef.current, selectedIds).filter(site => site.url);
    if (sites.length === 0) {
        notify("选中的站点没有可检测的 URL", "info");
        return;
    }
    let dead = 0;
    let alive = 0;
    let unknown = 0;
    await runPool(sites, 4, async site => {
        const result = await probeLink(site.url as string);
        if (result === true) {
            alive += 1;
            setDeadLinks(markLink(site.url as string, true));
        } else if (result === false) {
            dead += 1;
            setDeadLinks(markLink(site.url as string, false));
        } else {
            unknown += 1;
        }
    });
    notify(
        `检测完成：${alive} 个可访问，${dead} 个失效，${unknown} 个未知（未知不当失效）`,
        unknown > 0 ? "info" : "success",
        6000
    );
}

function markAlive(params: BulkMaintenanceParams): void {
    const { selectedIds, groupsRef, setDeadLinks, notify } = params;
    const sites = selectedSites(groupsRef.current, selectedIds).filter(site => site.url);
    if (sites.length === 0) {
        notify("选中的站点没有可标记的 URL", "info");
        return;
    }
    let next = null as ReturnType<typeof markLinkAlive> | null;
    for (const site of sites) next = markLinkAlive(site.url as string);
    if (next) setDeadLinks(next);
    notify(`已把 ${sites.length} 个站点标记为可访问（跳过后续批量检测）`, "success");
}

async function refreshIcons(params: BulkMaintenanceParams): Promise<void> {
    const { selectedIds, groupsRef, iconApi, notify } = params;
    const sites = selectedSites(groupsRef.current, selectedIds).filter(site => site.url);
    if (sites.length === 0) {
        notify("选中的站点没有可刷新图标的 URL", "info");
        return;
    }
    let count = 0;
    for (const site of sites) {
        const candidates = iconCandidates({ icon: site.icon, url: site.url }, iconApi);
        await clearIconCache(candidates);
        forgetIconWarmup(candidates);
        if (typeof window !== "undefined") {
            window.dispatchEvent(
                new CustomEvent("navihive:icon-refresh", { detail: { url: site.url } })
            );
        }
        count += 1;
    }
    notify(`已刷新 ${count} 个站点的图标缓存，正在重新加载`, "success");
}

/** 按需入口；App 通过动态 import 调用，失败由 App 统一兜底 */
export async function runBulkMaintenance(
    kind: BulkMaintenanceKind,
    params: BulkMaintenanceParams
): Promise<void> {
    if (kind === "normalize") await normalizeUrls(params);
    else if (kind === "recheck") await recheck(params);
    else if (kind === "icons") await refreshIcons(params);
    else markAlive(params);
}
