// src/API/methods/transferVersion.ts
// 备份文件的**版本闸门与归一化**（R-04 拆巨型文件：从 transfer.ts 抽出）。
//
// 为什么单独一块：这段是纯函数（解析 / 比较 / 拒绝判定 / 兼容归一化），
// 不碰 D1、不碰 this，是导入链路里最该被单测直接盯的部分；
// 留在 1700 行的 transfer.ts 里既难找，也容易和写入路径的责任混在一起。
//
// ⚠️ 对外符号仍从 transfer.ts re-export（http.ts 与测试的 import 路径不变）。
import type {
    ExportData,
    Group,
    LocalPrefsBackup,
    Note,
    NoteFolder,
    NoteTag,
    Site,
    VaultBackup,
    VaultEntryRecord,
    VaultKeysRecord,
} from "../types";
import { normalizeUrl } from "../../utils/url";
import { sanitizeIconUrl, sanitizeLocalPrefs } from "./internals";

// 备份文件格式版本号。
// 1.3：全站共享配置从 configs 拆到 sharedConfigs（且只有所有者导出时才带），
// 导入不再保留备份里的 id（改由数据库重新发号并回传映射）。
export const EXPORT_VERSION = "1.4";

/**
 * 把备份里的 `version` 解析成数字段（`"1.10"` → `[1, 10]`）。
 *
 * ⚠️ 必须按**段**比数字，不能按字符串比：字符串比较里 `"1.10" < "1.9"`，
 * 那会让 1.10 导出的备份在只认到 1.9 的旧版本上大摇大摆地导进来 ——
 * 正好是这个闸门要挡的那类事故。
 *
 * 解析不了（缺字段 / 手改成 "test" / "1.4-beta"）返回 null，由调用方按
 * 「未知版本」处理，**不当成错误**：存量老备份里什么写法都有，一条解析不了
 * 就拒绝导入等于把用户的数据锁死在文件里。
 */
export function parseBackupVersion(value: unknown): number[] | null {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const text = String(value).trim();
    if (!/^\d+(?:\.\d+)*$/.test(text)) return null;
    const parts = text.split(".").map(Number);
    return parts.every(n => Number.isSafeInteger(n) && n >= 0) ? parts : null;
}

/**
 * 按数字段比较两个版本号：a 比 b 新返回 1，旧返回 -1，相同返回 0。
 * 任意一边解析不了就返回 0 —— 「不认识的版本」不构成拒绝导入的理由。
 */
export function compareBackupVersion(a: unknown, b: unknown): number {
    const left = parseBackupVersion(a);
    const right = parseBackupVersion(b);
    if (!left || !right) return 0;
    const len = Math.max(left.length, right.length);
    for (let i = 0; i < len; i++) {
        const x = left[i] ?? 0;
        const y = right[i] ?? 0;
        if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
}

export type BackupVersionStatus = "current" | "older" | "newer" | "unknown";

export interface BackupVersionCheck {
    /** false = 不许导入（只有「备份比当前版本新」这一种情况） */
    ok: boolean;
    status: BackupVersionStatus;
    /** 备份自称的版本；缺字段时等于当前支持的版本 */
    backupVersion: string;
    supportedVersion: string;
    /** 给用户看的一句话：ok=false 时是拒绝原因，否则是兼容提示 */
    message?: string;
}

/**
 * 备份版本闸门。
 *
 * 为什么需要它：导入侧过去是 `version: raw.version || EXPORT_VERSION` —— 读进来
 * 就丢，一个字都不校验。于是「新版导出的备份在老版本上导入」时，老代码不认识
 * 新字段，静默丢掉，用户看到的却是「恢复成功」。
 *
 * 三种结论：
 *   - 比当前版本**新** → 拒绝（说清是哪个版本、支持到哪个版本、该怎么升级）
 *   - 比当前版本**旧** → 放行，但给一句兼容提示（旧备份没有的设置项保持现状）
 *   - 缺版本号 / 解析不了 → 放行，按兼容模式导入（不能把存量用户堵死）
 */
export function checkBackupVersion(rawVersion: unknown): BackupVersionCheck {
    const supportedVersion = EXPORT_VERSION;
    const raw = typeof rawVersion === "string" ? rawVersion.trim() : "";
    const backupVersion = raw || supportedVersion;
    const parsed = parseBackupVersion(raw);

    if (!parsed) {
        return {
            ok: true,
            status: "unknown",
            backupVersion,
            supportedVersion,
            message: raw
                ? `备份的版本号「${raw}」无法识别，已按兼容模式导入`
                : "这份备份没有版本号（很旧的备份），已按兼容模式导入",
        };
    }

    const cmp = compareBackupVersion(parsed.join("."), supportedVersion);
    if (cmp > 0) {
        return {
            ok: false,
            status: "newer",
            backupVersion,
            supportedVersion,
            message:
                `这份备份来自更新的版本（${backupVersion}），` +
                `当前版本只支持到 ${supportedVersion}，请先升级再导入。` +
                `强行导入会静默丢掉这份备份里新版本才有的内容。`,
        };
    }
    if (cmp < 0) {
        return {
            ok: true,
            status: "older",
            backupVersion,
            supportedVersion,
            message:
                `这份备份来自较旧的版本（${backupVersion}），已按兼容模式导入；` +
                `旧备份里没有的设置项会保持当前值不变`,
        };
    }
    return { ok: true, status: "current", backupVersion, supportedVersion };
}

/** 「备份比当前版本新」时 normalizeImportData 抛出的错误，调用方据此给用户准确文案。 */
export class BackupVersionError extends Error {
    readonly code = "BACKUP_VERSION_TOO_NEW" as const;
    readonly backupVersion: string;
    readonly supportedVersion: string;

    constructor(check: BackupVersionCheck) {
        super(
            check.message ||
                `备份版本（${check.backupVersion}）高于当前支持的版本（${check.supportedVersion}），请先升级再导入`
        );
        this.name = "BackupVersionError";
        this.backupVersion = check.backupVersion;
        this.supportedVersion = check.supportedVersion;
    }
}

// 兼容多种备份格式：
// 1) 标准格式 { groups, sites, configs }
// 2) 旧格式   { groups: [{ ...group, sites: [...] }], configs }
// 1.3 起全站设置挪到 sharedConfigs；老备份没有这个字段，全站设置还混在 configs 里，
// 导入时按同一套归属规则判断（见 importData）。
export function normalizeImportData(data: ExportData | Record<string, unknown>): ExportData {
    const raw = (data || {}) as {
        groups?: (Group & { sites?: Site[] })[];
        sites?: Site[];
        notes?: Note[];
        noteFolders?: NoteFolder[];
        noteTags?: NoteTag[];
        noteTagLinks?: { note_uuid: string; tag_id: number }[];
        configs?: Record<string, string>;
        sharedConfigs?: Record<string, string>;
        version?: string;
        exportDate?: string;
        localPrefs?: LocalPrefsBackup;
        vault?: { keys?: VaultKeysRecord; entries?: VaultEntryRecord[] };
    };

    // ── 版本闸门（必须在动任何数据之前）──
    //
    // 「比当前版本新的备份」一律拒绝：老代码不认识新字段，会静默丢掉一部分内容，
    // 而用户看到的是「恢复成功」—— 数据缺失比报错难查得多。反过来，更旧 / 没有
    // 版本号的备份继续放行（存量用户的文件必须能导回来），只留一句兼容提示。
    const versionCheck = checkBackupVersion(raw.version);
    if (!versionCheck.ok) throw new BackupVersionError(versionCheck);

    const rawGroups = Array.isArray(raw.groups) ? raw.groups : [];
    const groups: Group[] = [];
    const nestedSites: Site[] = [];

    rawGroups.forEach((group, index) => {
        groups.push({
            id: group.id,
            name: group.name,
            order_num: typeof group.order_num === "number" ? group.order_num : index,
            created_at: group.created_at,
            updated_at: group.updated_at,
        });

        if (Array.isArray(group.sites)) {
            group.sites.forEach((site, siteIndex) => {
                nestedSites.push({
                    ...site,
                    group_id: typeof site.group_id === "number" ? site.group_id : (group.id ?? 0),
                    order_num: typeof site.order_num === "number" ? site.order_num : siteIndex,
                });
            });
        }
    });

    const flatSites = Array.isArray(raw.sites) ? raw.sites : [];

    // 导入这条路径完全绕开表单校验：备份文件可能被手改过、也可能是很老的版本。
    // 入库前统一规范化（补 https:// / 挡危险协议）；规范化不过的直接把链接清空，
    // 卡片会退化成「没有链接」，而不是「点一下执行脚本」。
        const sites = (flatSites.length > 0 ? flatSites : nestedSites).map(site => {
            const result = normalizeUrl(site.url || "");
            const url = result.ok ? result.url : "";
            // L1：导入路径绕开表单校验，图标同样挡掉 javascript:/vbscript:/file:/data:text/html 等
            const icon = sanitizeIconUrl(site.icon || "");
            return { ...site, url, icon };
        });

    // 记事本：content 是 Markdown 源码，这里只做「保证是字符串」的归一化，
    // 不做内容改写 —— 渲染层会把任何非文本的东西当纯文本显示，不会执行。
    // ⚠️ 没有 uuid 的老笔记要在这里补一个：合并导入全靠 uuid 识别同一条，
    // 缺了就会退化成「每次导入都多一份」。
    const rawNotes = Array.isArray(raw.notes) ? raw.notes : undefined;
    const notes: Note[] | undefined = rawNotes
        ? rawNotes.map((n, index) => ({
              uuid: typeof n?.uuid === "string" && n.uuid ? n.uuid : `legacy-${index}-${Date.now().toString(36)}`,
              title: typeof n?.title === "string" ? n.title : "",
              content: typeof n?.content === "string" ? n.content : "",
              pinned: Boolean(n?.pinned),
              order_num: typeof n?.order_num === "number" ? n.order_num : index,
              site_id: typeof n?.site_id === "number" ? n.site_id : null,
              ...(n?.folder_id !== undefined ? { folder_id: Number.isInteger(n.folder_id) && n.folder_id! > 0 ? n.folder_id : null } : {}),
              ...(n?.archived !== undefined ? { archived: Boolean(n.archived) } : {}),
              created_at: n?.created_at,
              updated_at: n?.updated_at,
          }))
        : undefined;

    // 保险库：整包密文单元。缺字段或形状不对就当「没有」（导入时本地保险库保持不动）。
    const rawVault = raw.vault;
    const vault: VaultBackup | undefined =
        rawVault && rawVault.keys && Array.isArray(rawVault.entries)
            ? {
                  keys: {
                      kdf_salt: String(rawVault.keys.kdf_salt ?? ""),
                      kdf_iterations: Number(rawVault.keys.kdf_iterations ?? 0),
                      wrapped_dek_iv: String(rawVault.keys.wrapped_dek_iv ?? ""),
                      wrapped_dek: String(rawVault.keys.wrapped_dek ?? ""),
                      wrapped_dek_recovery_iv: String(rawVault.keys.wrapped_dek_recovery_iv ?? ""),
                      wrapped_dek_recovery: String(rawVault.keys.wrapped_dek_recovery ?? ""),
                  },
                  entries: (rawVault.entries as (VaultEntryRecord | undefined)[]).map(e => ({
                      id: Number(e?.id ?? 0),
                      ciphertext: String(e?.ciphertext ?? ""),
                      iv: String(e?.iv ?? ""),
                      site_id: typeof e?.site_id === "number" ? e.site_id : null,
                  })),
              }
            : undefined;

    return {
        groups,
        sites,
        // **字段缺失与空数组是两件事**：老备份没有这个字段 → undefined →
        // 导入时保持本地笔记原样不动。空数组 → 明确「这份备份里一条笔记都没有」。
        ...(notes ? { notes } : {}),
        ...(notes && Array.isArray(raw.noteFolders) ? { noteFolders: raw.noteFolders.map(f => ({
            id: f.id, name: typeof f.name === "string" ? f.name.slice(0, 80) : "新建文件夹",
            order_num: Number.isFinite(f.order_num) ? f.order_num : 0,
            parent_id: Number.isInteger(f.parent_id) && f.parent_id! > 0 ? f.parent_id : null,
        })) } : {}),
        ...(notes && Array.isArray(raw.noteTags) ? { noteTags: raw.noteTags.map(t => ({
            id: t.id, name: typeof t.name === "string" ? t.name.slice(0, 80) : "新标签",
            color: typeof t.color === "string" ? t.color : null,
        })) } : {}),
        ...(notes && Array.isArray(raw.noteTagLinks) ? { noteTagLinks: raw.noteTagLinks.filter(l =>
            typeof l?.note_uuid === "string" && Number.isInteger(l.tag_id) && l.tag_id > 0
        ).map(l => ({ note_uuid: l.note_uuid, tag_id: l.tag_id })) } : {}),
        configs: raw.configs && typeof raw.configs === "object" ? raw.configs : {},
        // 全站共享配置：老备份没有这个字段，导入时那份全站设置从 configs 里按规则挑
        ...(raw.sharedConfigs && typeof raw.sharedConfigs === "object"
            ? { sharedConfigs: raw.sharedConfigs }
            : {}),
        // 版本号如实回传（缺字段的老备份才补成当前版本），并带上闸门给的兼容提示。
        // versionNotice 只在本机用（UI 可以拿它提示「这份备份来自旧版本」），
        // 不会写回文件、也不进请求体。
        version: versionCheck.backupVersion,
        ...(versionCheck.message ? { versionNotice: versionCheck.message } : {}),
        exportDate: raw.exportDate || new Date().toISOString(),
        // 星标 / 标签这类本机偏好原样透传，交给前端写回 localStorage
        ...(raw.localPrefs && typeof raw.localPrefs === "object"
            ? { localPrefs: sanitizeLocalPrefs(raw.localPrefs) }
            : {}),
        ...(vault ? { vault } : {}),
    };
}
