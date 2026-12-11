// src/API/mock/system.ts
// 演示模式的**系统域**：配置 / AI 空态 / 数据导出导入 / WebDAV 与笔记备份空态。
//
// 这些方法原先散在 mock.ts 的后半段，共同点是「形状必须与真客户端一致，但演示
// 模式没有真实后端」：AI 一律说没配，WebDAV 一律说不支持，导出导入走与真机同一套
// backupScope / backupIntegrity 判定。搬出来时把共享规则调用原样保留 ——
// 这些正是 apiMockParity 守卫盯的地方。
import type {
    Group,
    Site,
    ExportData,
    ImportResult,
    ImportOptions,
    ImportStage,
    WebDavConfig,
    WebDavFile,
    WebDavResult,
    WebDavErrorCode,
    AiStatus,
    AiSuggestResponse,
    AiTestResponse,
} from "../http";
import type { SiteMetaSuggestion, TagSuggestion } from "../../utils/aiMeta";
import { verifyBackupIntegrity, withBackupIntegrity } from "../../utils/backupIntegrity";
import { isEncryptedConfigKey } from "../configGuards";
import { pickExportConfigs, pickImportConfigEntries } from "../../utils/backupScope";

export interface SystemDeps {
    configs: Record<string, string>;
    groups: Group[];
    sites: Site[];
}

/** 演示模式的 AI 统一失败返回（原先是 private 方法，搬成闭包内函数即可） */
function aiUnavailable(): { success: false; message: string } {
    return { success: false, message: "演示模式没有 AI" };
}

export function createSystemImpl({ configs, groups, sites }: SystemDeps) {
    return {
        // 配置相关API
        async getConfigs(): Promise<Record<string, string>> {
            await new Promise(resolve => setTimeout(resolve, 200));
            // 与真实服务端一致（R-09，2026-12-09）：加密键（WebDAV / AI / 备份口令）
            // 不随批量读取下发明文，只留空串占位；要值走 getConfig 单条按需取。
            const result: Record<string, string> = {};
            for (const [key, value] of Object.entries(configs)) {
                result[key] = isEncryptedConfigKey(key) ? "" : value;
            }
            return result;
        },

        async getConfig(key: string): Promise<string | null> {
            await new Promise(resolve => setTimeout(resolve, 200));
            return configs[key] || null;
        },

        async setConfig(key: string, value: string): Promise<boolean> {
            await new Promise(resolve => setTimeout(resolve, 200));
            configs[key] = value;
            return true;
        },

        // 服务端那版把「比较 + 写入」压进同一条 SQL；内存版只有一个 Map，
        // 读-改-写不会被别的请求插进来，直接在这里一次性比完即可。
        async compareAndSetConfig(key: string, expected: string | null, next: string): Promise<boolean> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const current = key in configs ? configs[key] : null;
            if (current !== expected) return false;
            configs[key] = next;
            return true;
        },

        async setConfigs(entries: Record<string, string>): Promise<boolean> {
            await new Promise(resolve => setTimeout(resolve, 200));
            Object.assign(configs, entries);
            return true;
        },

        async deleteConfig(key: string): Promise<boolean> {
            await new Promise(resolve => setTimeout(resolve, 200));
            if (key in configs) {
                delete configs[key];
                return true;
            }
            return false;
        },

        // ---- AI 助手 ----
        // 演示模式一律「没开」：这台机器上没有模型，也没有密钥，
        // 与其编一份假建议让人以为 AI 能用，不如老实说没配。
        async aiStatus(): Promise<AiStatus> {
            return {
                enabled: false,
                provider: "workers-ai",
                textModel: "",
                embedModel: "",
                embedded: 0,
                problem: "演示模式没有 AI",
            };
        },

        async aiSiteMeta(): Promise<AiSuggestResponse<{ suggestion: SiteMetaSuggestion }>> {
            return aiUnavailable();
        },

        async aiSuggestTags(): Promise<AiSuggestResponse<{ suggestions: TagSuggestion[] }>> {
            return aiUnavailable();
        },

        async aiEmbed(): Promise<{ success: boolean; done: number; total: number; message?: string }> {
            return { success: false, done: 0, total: 0, message: "演示模式没有 AI" };
        },

        async aiSearch(): Promise<
            AiSuggestResponse<{ results: { id: number; score: number }[]; empty?: boolean }>
        > {
            return aiUnavailable();
        },

        async aiTest(): Promise<AiTestResponse> {
            return { success: false, message: "演示模式没有 AI" };
        },

        // 数据导出
        async exportData(): Promise<ExportData> {
            await new Promise(resolve => setTimeout(resolve, 200));
            // 与真实链路同一道关：什么进备份文件由 utils/backupScope 判定
            // （敏感键 auth./webdav./notesBackup. 与几个服务端镜像不带；AI 那组
            // 2026-10-24 起跟着走）。以前这里 {...configs} 全量吐 —— 演示模式
            // 下导出/导入规则与真实双端不一致，备份范围的改动在这里验证不到。
            const { own, shared } = pickExportConfigs(configs, null);
            return await withBackupIntegrity({
                groups: [...groups],
                sites: [...sites],
                configs: own,
                sharedConfigs: shared,
                version: "1.0",
                exportDate: new Date().toISOString(),
            });
        },

        // ============ WebDAV 备份（模拟环境不支持，仅返回提示） ============
        async webdavTest(_config: Partial<WebDavConfig> = {}): Promise<WebDavResult> {
            return {
                success: false,
                message: "模拟环境不支持 WebDAV，请使用真实 API（设置 VITE_USE_REAL_API=true）",
            };
        },

        async webdavUpload(
            _config: Partial<WebDavConfig> = {},
            _data?: ExportData,
            _filename?: string
        ): Promise<WebDavResult<{ filename: string; size: number }>> {
            return { success: false, message: "模拟环境不支持 WebDAV 备份" };
        },

        async webdavList(_config: Partial<WebDavConfig> = {}): Promise<WebDavResult<WebDavFile[]>> {
            return { success: false, message: "模拟环境不支持 WebDAV 备份", data: [] };
        },

        async webdavDownload(
            _filename: string,
            _config: Partial<WebDavConfig> = {}
        ): Promise<WebDavResult<ExportData>> {
            return { success: false, message: "模拟环境不支持 WebDAV 备份" };
        },

        async webdavDelete(_filename: string, _config: Partial<WebDavConfig> = {}): Promise<WebDavResult> {
            return { success: false, message: "模拟环境不支持 WebDAV 备份" };
        },

        // ============ 记事本备份（2026-10-09 照 inkstone 的 BackupSettings） ============
        // 模拟环境没有真网盘，但接口契约要跟真 client 一致（形状守卫盯着）。
        async notesBackupTest(): Promise<WebDavResult> {
            return {
                success: false,
                message: "模拟环境不支持 WebDAV，请使用真实 API（设置 VITE_USE_REAL_API=true）",
            };
        },

        async notesBackupUpload(): Promise<WebDavResult<{ filename: string; size: number }>> {
            return { success: false, message: "模拟环境不支持 WebDAV 备份" };
        },

        async notesBackupListRemote(): Promise<{
            success: boolean;
            message?: string;
            code?: WebDavErrorCode;
            files?: { name: string; size: number; lastModified: string }[];
        }> {
            return { success: false, message: "模拟环境不支持 WebDAV 备份" };
        },

        async notesBackupDownload(
            _filename: string,
            _password?: string
        ): Promise<{
            success: boolean;
            code?: WebDavErrorCode;
            message?: string;
            payload?: import("../types").NotesImportPayload;
            zipBase64?: string;
        }> {
            return { success: false, message: "模拟环境不支持 WebDAV 备份" };
        },

        async notesBackupDeleteRemote(_filename: string): Promise<WebDavResult> {
            return { success: false, message: "模拟环境不支持 WebDAV 备份" };
        },

        // 数据导入
        async importData(data: ExportData, opts?: ImportOptions): Promise<ImportResult> {
            await new Promise(resolve => setTimeout(resolve, 500));

            // 与真实实现同一道关：文件坏了就别清空现有数据
            const integrityCheck = await verifyBackupIntegrity(data);
            if (!integrityCheck.ok) {
                return {
                    success: false,
                    message: integrityCheck.reason || "备份文件校验失败",
                    groupIdMap: {},
                    siteIdMap: {},
                };
            }
            const report = (stage: ImportStage, done: number, total: number) => {
                try {
                    opts?.onProgress?.({ stage, done, total });
                } catch {
                    // 进度回调出错不能把导入拖垮
                }
            };

            try {
                const groupTotal = data.groups?.length ?? 0;
                const siteTotal = data.sites?.length ?? 0;
                report("verify", 1, 1);
                report("encrypt", siteTotal, siteTotal);

                // 清空现有数据
                sites.length = 0;
                groups.length = 0;

                // 模拟环境里 id 原地沿用，映射就是「自己映射自己」
                const groupIdMap: Record<string, number> = {};
                const siteIdMap: Record<string, number> = {};

                // 导入分组数据
                data.groups.forEach((group, index) => {
                    groups.push({ ...group });
                    if (group.id !== undefined) groupIdMap[String(group.id)] = group.id;
                    report("write", index + 1, groupTotal + siteTotal);
                });

                // 导入站点数据
                data.sites.forEach((site, index) => {
                    sites.push({ ...site });
                    if (site.id !== undefined) siteIdMap[String(site.id)] = site.id;
                    report("write", groupTotal + index + 1, groupTotal + siteTotal);
                });

                // 导入配置数据（共享配置从 1.3 起放在 sharedConfigs，老的还在 configs）
                // 与真实链路同一道关：备份文件里的敏感键不写回（文件可能被改过），
                // 非全站键在单账号演示模式下都可写。以前这里全量收下。
                const configEntries = pickImportConfigEntries(
                    { configs: data.configs, sharedConfigs: data.sharedConfigs },
                    null
                );
                configEntries.forEach(([key, value]) => {
                    configs[key] = value;
                });
                // 没有 cleanup 阶段了：增量导入只做加法和就地更新，不清任何旧数据
                report("done", groupTotal + siteTotal, groupTotal + siteTotal);

                return { success: true, groupIdMap, siteIdMap };
            } catch (error) {
                console.error("模拟导入数据失败:", error);
                return { success: false, groupIdMap: {}, siteIdMap: {} };
            }
        },
    };
}

/** 系统域的对外签名（声明合并回 MockNavigationClient 用） */
export type SystemApi = ReturnType<typeof createSystemImpl>;
