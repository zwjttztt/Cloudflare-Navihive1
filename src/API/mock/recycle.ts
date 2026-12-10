// src/API/mock/recycle.ts
// 演示模式的**回收站域**（R-04 按领域拆 mock.ts 的第一块）。
//
// 为什么用「工厂 + 依赖注入」而不是直接 import mock.ts 的模块级数组：
//   mock.ts 里的 mockGroups / mockSites / mockRecycleBin 是模块级可变状态，
//   如果这里直接 import，就会形成 mock.ts ↔ recycle.ts 的**值**循环
//   （mock.ts 要 import 本文件的实现来混入原型，本文件又要 import 它的状态）。
//   改成 createRecycleImpl({ groups, sites, bin }) 后，本文件对 mock.ts 零依赖，
//   状态引用由调用方在装配时传入；数组本身是同一份对象，改动照旧互相可见。
//
// 方法体里没有 `this`：回收站只动这三份状态，不回调其它域，所以不需要绑定。
import type { Group, Site, RecycleBatchRestoreResult } from "../http";

/** 回收站条目：删掉的分组/站点先搬到这儿，还原时按原数据塞回去 */
export interface MockRecycleItem {
    id: number;
    kind: "site" | "group" | "note";
    name: string;
    deletedAt: number;
    group?: Group;
    sites?: Site[];
    site?: Site;
}

export interface RecycleDeps {
    /** 分组状态（还原分组时 push 回去） */
    groups: Group[];
    /** 站点状态（还原分组/站点时 push 回去） */
    sites: Site[];
    /** 回收站本体（读取 / splice） */
    bin: MockRecycleItem[];
}

export function createRecycleImpl({ groups, sites, bin }: RecycleDeps) {
    return {
        // ============ 回收站（与真实实现一致：软删除后可还原 / 彻底删除 / 清空） ============
        async getRecycleBin(scope?: "nav" | "note"): Promise<{
            success: boolean;
            items: Array<{ id: number; kind: "site" | "group" | "note"; name: string; deletedAt: number }>;
        }> {
            await new Promise(resolve => setTimeout(resolve, 100));
            const items = bin
                .filter(r =>
                    scope === "nav" ? r.kind !== "note" : scope === "note" ? r.kind === "note" : true
                )
                .map(r => ({ id: r.id, kind: r.kind, name: r.name, deletedAt: r.deletedAt }));
            return { success: true, items };
        },

        async restoreRecycleItem(id: number): Promise<{ success: boolean }> {
            await new Promise(resolve => setTimeout(resolve, 100));
            const index = bin.findIndex(r => r.id === id);
            if (index === -1) return { success: false };

            const item = bin[index];
            if (!item) return { success: false };
            if (item.kind === "group" && item.group) {
                groups.push(item.group);
                (item.sites || []).forEach(site => sites.push(site));
            } else if (item.site) {
                sites.push(item.site);
            }
            bin.splice(index, 1);
            return { success: true };
        },

        async restoreRecycleItems(ids: number[]): Promise<RecycleBatchRestoreResult> {
            await new Promise(resolve => setTimeout(resolve, 100));
            const restored: Site[] = [];
            const failed: number[] = [];
            for (const id of ids) {
                const index = bin.findIndex(r => r.id === id);
                if (index === -1) {
                    failed.push(id);
                    continue;
                }
                const item = bin[index];
                if (!item) {
                    failed.push(id);
                    continue;
                }
                if (item.kind === "group" && item.group) {
                    groups.push(item.group);
                    (item.sites || []).forEach(site => sites.push(site));
                } else if (item.site) {
                    sites.push(item.site);
                    restored.push(item.site);
                }
                bin.splice(index, 1);
            }
            return { restored, failed };
        },

        async purgeRecycleItems(ids: number[]): Promise<{ purged: number[] }> {
            await new Promise(resolve => setTimeout(resolve, 100));
            const purged: number[] = [];
            for (const id of ids) {
                const index = bin.findIndex(r => r.id === id);
                if (index === -1) continue;
                bin.splice(index, 1);
                purged.push(id);
            }
            return { purged };
        },

        async purgeRecycleItem(id: number): Promise<{ success: boolean }> {
            await new Promise(resolve => setTimeout(resolve, 100));
            const index = bin.findIndex(r => r.id === id);
            if (index === -1) return { success: false };

            bin.splice(index, 1);
            return { success: true };
        },

        async emptyRecycleBin(scope?: "nav" | "note"): Promise<{ success: boolean }> {
            await new Promise(resolve => setTimeout(resolve, 100));
            if (scope === "nav") {
                for (let i = bin.length - 1; i >= 0; i--) {
                    if (bin[i]?.kind !== "note") bin.splice(i, 1);
                }
            } else if (scope === "note") {
                for (let i = bin.length - 1; i >= 0; i--) {
                    if (bin[i]?.kind === "note") bin.splice(i, 1);
                }
            } else {
                bin.length = 0;
            }
            return { success: true };
        },
    };
}

/** 回收站域的对外签名（声明合并回 MockNavigationClient 用） */
export type RecycleApi = ReturnType<typeof createRecycleImpl>;
