// src/API/mock/ops.ts
// 演示模式的**运维/审计域**（R-04 按领域拆 mock.ts 的第二块）。
//
// 与 recycle.ts 同一个理由用工厂注入状态：mock.ts 要 import 本文件的方法体，
// 本文件若反过来 import mock.ts 的数组就成值循环。审计流水、站点/分组/笔记计数
// 都由调用方在装配时传进来（同一份数组对象）。
import type { Group, Site, Note, NoteAttachment } from "../http";
import type { OpsStats } from "../methods/audit";
import { groupClientErrors } from "../../utils/clientErrorGroups";

export type MockAuditEntry = {
    id: number;
    action: string;
    actor: string;
    ip: string;
    detail: string;
    created_at: string;
};

export interface OpsDeps {
    auditLog: MockAuditEntry[];
    groups: Group[];
    sites: Site[];
    notes: Note[];
    attachments: NoteAttachment[];
}

export function createOpsImpl({ auditLog, groups, sites, notes, attachments }: OpsDeps) {
    return {
        // ============ 审计日志（本地没有服务端流水，按接口形状返回空列表） ============
        async getAuditLog(opts: { limit?: number; offset?: number; actor?: string } = {}): Promise<{
            success: boolean;
            log: Array<{ id: number; action: string; actor: string; ip: string; detail: string; created_at: string }>;
            hasMore: boolean;
        }> {
            await new Promise(resolve => setTimeout(resolve, 100));
            const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
            const offset = Math.max(opts.offset ?? 0, 0);
            const rows = opts.actor ? auditLog.filter(r => r.actor === opts.actor) : auditLog;
            const page = rows.slice(offset, offset + limit);
            return { success: true, log: page, hasMore: rows.length > offset + limit };
        },

        /** 运维统计看板（本地演示）：计数取 mock 状态，审计活跃按 mock 流水聚合，分享/健康暂空。 */
        async getOpsStats(): Promise<OpsStats> {
            await new Promise(resolve => setTimeout(resolve, 100));
            const byDay = new Map<string, number>();
            const byAction = new Map<string, number>();
            const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
            for (const r of auditLog) {
                const day = (r.created_at || "").slice(0, 10);
                if (day) byDay.set(day, (byDay.get(day) ?? 0) + 1);
                if (day >= cutoff) byAction.set(r.action, (byAction.get(r.action) ?? 0) + 1);
            }
            const auditDaily: OpsStats["auditDaily"] = [];
            const now = new Date();
            for (let i = 29; i >= 0; i--) {
                const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
                const day = d.toISOString().slice(0, 10);
                auditDaily.push({ day, count: byDay.get(day) ?? 0 });
            }
            return {
                counts: {
                    sites: sites.length,
                    groups: groups.length,
                    notes: notes.length,
                    attachments: attachments.length,
                    attachmentBytes: attachments.reduce((sum, a) => sum + (Number(a.size) || 0), 0),
                },
                auditDaily,
                auditTopActions: [...byAction.entries()]
                    .map(([action, count]) => ({ action, count }))
                    .sort((a, b) => b.count - a.count)
                    .slice(0, 8),
                shareTop: [],
                health: { total: 0, deadCount: 0, deadLatest: [] },
            };
        },

        async getClientErrors(limit = 200): Promise<{
            success: boolean;
            groups: Array<{
                key: string;
                source: string;
                message: string;
                count: number;
                lastAt: string;
                paths: string[];
            }>;
        }> {
            await new Promise(resolve => setTimeout(resolve, 100));
            // 3.3 同源化（2026-10-22）：归并规则与真机共用 utils/clientErrorGroups。
            // 原先这里手写了一遍，且**漏了 paths 收集**（真机版有、这里没有）——
            // 本地看着正常，其实少了一整列信息。现在没有「本地一套、线上一套」这回事。
            const rows = auditLog
                .filter(r => r.action === "client-error")
                .slice(0, limit)
                .map(r => ({ detail: r.detail, created_at: r.created_at }));
            return { success: true, groups: groupClientErrors(rows) };
        },
    };
}

/** 运维/审计域的对外签名（声明合并回 MockNavigationClient 用） */
export type OpsApi = ReturnType<typeof createOpsImpl>;
