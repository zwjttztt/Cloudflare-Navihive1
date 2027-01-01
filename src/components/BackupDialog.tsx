// src/components/BackupDialog.tsx
// 数据备份与恢复：支持备份到本地文件 / WebDAV，并支持从本地或 WebDAV 恢复
import { useState, useEffect, useRef } from "react";
import { ExportData, WebDavConfig, WebDavFile, type ImportProgress, type ImportStats } from "../API/http";
import { summarizeImportStats } from "../utils/importSummary";
import { NavigationClient } from "../API/client";
import type { MockNavigationClient } from "../API/mock";
import { decryptBackup, isEncryptedBackup } from "../API/crypto";
import BackupTab from "./BackupTab";
import RestoreTab from "./RestoreTab";
import {
    Dialog,
    Tabs,
    Tab,
    DialogTitle,
    DialogContent,
    DialogActions,
    Button,
    Typography,
    Box,
    Stack,
    Divider,
    Alert,
    Chip,
    LinearProgress,
} from "@mui/material";
import DialogCloseButton from "./DialogCloseButton";
import { dialogActionsSx, dialogContentSx, dialogTitleSx } from "./dialogShell";
import { fmtDateTime } from "../utils/format";
import { usePersistedTab } from "../hooks/usePersistedTab";
import WorkspaceStickyTop, { workspaceTabsSx } from "./settingsWorkspace/WorkspaceStickyTop";

/** 面板输入：与弹窗共享。尺寸 / 标题 / 关闭按钮一律由调用方（外壳或弹窗）负责 */
export interface BackupPanelProps {
    initialTab?: number;
    client: NavigationClient | MockNavigationClient;
    webdavConfig: WebDavConfig;
    onSaveWebdavConfig: (config: WebDavConfig) => Promise<void>;
    /** 是否开启每周自动备份 */
    autoBackup?: boolean;
    /** 上一次备份的时间（ISO 字符串） */
    lastBackupAt?: string;
    /** 上次备份详情 JSON（webdav.lastBackupInfo）：体积 + 耗时 + 自动/手动 + 是否加密 */
    lastBackupInfo?: string;
    /**
     * 最近一次**自动**备份成功的时间（webdav.lastAutoBackupAt，ISO）。
     * 与 lastBackupAt 分开：后者只记「最后一次」，手动备份也会覆盖它 ——
     * 只看它无法判断定时备份是不是已经死了。
     */
    lastAutoBackupAt?: string;
    onToggleAutoBackup?: (enabled: boolean) => Promise<void>;
    onBuildExportData: () => ExportData;
    /** 传了口令就用它加密备份文件再下载，不传则下载明文 JSON（兼容老备份） */
    onDownloadLocal: (password?: string) => void | Promise<void>;
    /**
     * 导入。默认增量合并；`overwrite` 为 true 时额外删掉备份里没有的条目
     * （服务端与写入同一个事务）。返回值里带着服务端数出来的统计
     * （新增 / 复用 / 跳过 / 删除各多少），用来给一句「到底动了多少」的交代 ——
     * 重复导入时「新增 0」就是幂等的证据。
     */
    onImportData: (
        data: ExportData,
        overwrite: boolean,
        onProgress?: (progress: ImportProgress) => void
    ) => Promise<unknown>;
    /**
     * 导入前先弹一次差异预览，返回用户确认后真正要导入的数据；
     * 返回 null 表示用户在预览里取消了。不传则直接导入（老行为）。
     * 第二个参数告诉预览当前是不是覆盖导入 —— 预览要据此列出「将删除」清单。
     */
    onRequestImportPreview?: (
        data: ExportData,
        overwrite: boolean
    ) => Promise<ExportData | null>;
    onNotify: (message: string, severity?: "success" | "error" | "info") => void;
    /**
     * 恢复 / 导入成功后要做的事。
     *
     * 弹窗用它关掉自己；中心里的面板不传 —— 恢复成功只弹提示条，
     * 中心继续停在「备份与恢复」这一屏（中心装了九屏，因为一次恢复成功
     * 就把整个中心关掉，比留着更让人意外）。
     */
    onRestored?: () => void;
    /** 备份文件里是否带上网站的账号密码（默认带；关掉后本地下载、WebDAV 上传、每周定时备份都不带） */
    includeCredentials: boolean;
    onIncludeCredentialsChange: (enabled: boolean) => void;
    /**
     * 打开「导入浏览器书签」。
     *
     * 原先是「设置」里的一个菜单项，但它本质上就是另一种「导入」，
     * 和本弹窗「恢复 / 导入」页的「从本地文件恢复」是同一类动作，放在一起更好找。
     * 不传就不显示这一块。
     */
    onOpenBookmark?: () => void;
    /**
     * 最近一次「每周自动备份」定时任务的失败留痕，没有就传 null。
     * （死链巡检的失败 2026-12-15 起因属于「数据与维护 → 检测」，不再走到这里。）
     *
     * 定时任务跑在 Worker 里，失败了页面上毫无动静 —— 「自动备份其实已经连着失败
     * 好几个月」这种事只能靠这里说一句，否则要等到真要恢复那天才发现。
     */
    cronError?: { task: string; message: string; at?: string } | null;
}

interface BackupDialogProps extends BackupPanelProps {
    open: boolean;
    onClose: () => void;
}


/** 导入各阶段的中文名。阶段本身由服务端推进，这里只负责说人话 */
const IMPORT_STAGE_LABEL: Record<ImportProgress["stage"], string> = {
    verify: "正在校验备份文件…",
    encrypt: "正在加密站点密码…",
    write: "正在写入数据…",
    // 删除与写入同一个事务（没有独立的 cleanup 阶段可报），合并导入则根本不删
    done: "正在收尾…",
};

/**
 * 把服务端数出来的账说成人话。
 *
 * 「导入成功」这四个字什么都没说明：重复导入同一份备份时，新增是 0、
 * 全部命中已有的 —— 不明说，用户会怀疑是不是压根没导进去。
 */
const summarizeImport = (result: unknown): string | null => {
    const stats = (result as { stats?: ImportStats } | null | undefined)?.stats;
    return summarizeImportStats(stats);
};

/**
 * 备份 / 恢复面板本体：两个标签页（备份 / 恢复·导入）+ 定时任务失败提示 + 导入进度。
 *
 * 2026-10-29：从弹窗里抽出来，供「设置」统一中心直接复用 ——
 * 尺寸、标题、关闭按钮、纸面材质全部交给外壳，这里一行都不写。
 */
export function BackupPanel({
    initialTab = 0,
    client,
    webdavConfig,
    onSaveWebdavConfig,
    autoBackup = true,
    lastBackupAt = "",
    lastBackupInfo = "",
    lastAutoBackupAt = "",
    onToggleAutoBackup,
    onBuildExportData,
    onDownloadLocal,
    onImportData,
    onRequestImportPreview,
    onNotify,
    onRestored,
    includeCredentials,
    onIncludeCredentialsChange,
    onOpenBookmark,
    cronError = null,
}: BackupPanelProps) {
    /** 正文的滚动容器（WebDAV 测试结果出来后要滚到它底部，见下面那个 effect） */
    const scrollRef = useRef<HTMLDivElement | null>(null);
    // 外部 webdavConfig 是重取/重挂载时的初值，不进 effect deps（避免保存后表单被外部 prop 冲掉）
    const webdavConfigRef = useRef(webdavConfig);
    webdavConfigRef.current = webdavConfig;

    // 页签选择本会话内持久化；initialTab（命令面板直达恢复页）变化时仍由下方 effect 接管
    const [tab, setTab] = usePersistedTab("navihive:tab:backup", initialTab);
    const [config, setConfig] = useState<WebDavConfig>(webdavConfig);
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
    const [uploading, setUploading] = useState(false);
    // WebDAV 操作按钮行（测试连接 / 备份）。测试结果 Alert 排在按钮下方。
    // 矮视口（125% 缩放 / 小窗口）下内容区会滚动：点「测试连接」后 Alert 把内容撑高，
    // 若不主动滚动，按钮行和它下面的 Alert 都停在内容区折叠线下面，
    // 视觉上像跟底部操作区叠在一起。
    const webdavActionsRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        if (!testResult) return;
        // 直接滚到滚动区最底部：block:'nearest' 会把按钮底边贴到滚动口边缘，
        // 看起来还是和底部操作区叠在一起；滚到底则连内容末尾的留白一起带进可视区。
        // 滚动容器本来是 .MuiDialogContent-root，抽成面板后就是自己这一层 Box。
        const scroller =
            scrollRef.current ??
            webdavActionsRef.current?.closest(".MuiDialogContent-root") ??
            null;
        if (scroller && typeof (scroller as HTMLElement).scrollTo === "function") {
            (scroller as HTMLElement).scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
        } else {
            webdavActionsRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
    }, [testResult]);

    const [remoteFiles, setRemoteFiles] = useState<WebDavFile[]>([]);
    const [listLoading, setListLoading] = useState(false);
    // 删除中的远端备份文件名：只用来给按钮画转圈 / 兜底 disable。
    // 乐观更新后那条已经从列表里消失，真正的防连点靠下面的 ref（同步生效），
    // 不能靠这个可能异步批处理的 state。
    const [deletingFiles, setDeletingFiles] = useState<Set<string>>(new Set());
    /**
     * 删除状态机的核心（ref，读写同步）：
     *  · 点下去立刻 add —— 同一帧里的第二次点击、紧接着的校准都能立刻看到，
     *    不会被 React 的异步批处理漏掉；
     *  · 静默校准（silent）拿回来的列表要按它过滤：部分 WebDAV 服务 / CDN
     *    的 PROPFIND 有缓存或最终一致性，DELETE 明明成功了却仍把旧文件列回来，
     *    整表覆盖就会让刚删的文件「复活」—— 这正是「要点好几次才删掉」的主因；
     *  · 校准确认服务端也不再列出该名字时才 delete（撤掉屏蔽）；用户主动点
     *    「查看远端备份」(非 silent) 时只放开**不在途**的名字，以服务端真相为准
     *    —— 在途的由 inFlightDeleteRef 保护，见下面那条注释。
     *
     * 用 ref 而不是 state：删除动作发生在事件处理里，必须在下一次渲染之前
     * 就能被同一个 tick 的第二次点击与校准读到。
     */
    const pendingDeletedRef = useRef<Set<string>>(new Set());
    /**
     * DELETE 请求还在飞的名字（同步 ref，与 pendingDeletedRef 配套）。
     *
     * QA 在 75d2873 上复现的 P1：主动刷新（非 silent）会清空 pendingDeletedRef；
     * 若此刻 DELETE 还没 settle，屏蔽被提前撤掉，随后 success 的静默校准拿到
     * 陈旧 PROPFIND 就过滤失效，刚删成功的文件被写回并一直留着 —— 又要点第二次。
     * 在途名字不许被主动刷新清掉；DELETE settle 后（finally，静默校准之前）
     * 从这里移除，下一次主动刷新才恢复「以服务端真相为准」。
     */
    const inFlightDeleteRef = useRef<Set<string>>(new Set());
    /**
     * 列目录的「代」。DELETE 失败会把那一条放回列表，此前发出的列目录结果
     * 都已过期，回来得再晚也不许覆盖界面（会盖掉刚放回的那一条）。
     */
    const listEpochRef = useRef(0);
    const [selectedRemote, setSelectedRemote] = useState<string>("");

    const [localFile, setLocalFile] = useState<File | null>(null);
    const [localData, setLocalData] = useState<ExportData | null>(null);
    const [localError, setLocalError] = useState<string | null>(null);
    const [restoring, setRestoring] = useState(false);
    // 导入的真实进度（由服务端流式推回，或合并导入时本地逐条数出来）。
    // 没有进度时保持 null —— 界面只转圈，不画假进度条
    const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
    // 默认合并而不是覆盖：覆盖会删掉备份里没有的条目，是这一页里唯一有删除的动作。
    // 真要「整站还原成备份那样」再手动切过去，切过去时下面会给出红色提示。
    const [overwrite, setOverwrite] = useState(false);
    // 密码默认遮住，点眼睛才明文显示（仅影响本机显示）
    const [showPassword, setShowPassword] = useState(false);
    // 本地备份是否用口令加密 + 口令本身（不落盘、不上传，只用于当次下载）
    const [encryptLocal, setEncryptLocal] = useState(false);
    const [backupPassword, setBackupPassword] = useState("");
    const [backupPasswordConfirm, setBackupPasswordConfirm] = useState("");
    const [showBackupPassword, setShowBackupPassword] = useState(false);
    // WebDAV 备份口令（可选）：设了就加密上传，存服务器供定时备份与恢复复用；
    // 与 AUTH_SECRET 无关，换服务端密钥不影响已有备份
    const [showWebdavBackupPassword, setShowWebdavBackupPassword] = useState(false);
    // 选中的文件若是加密备份，先把原始字节留着，等用户输入口令再解
    const [encryptedBytes, setEncryptedBytes] = useState<Uint8Array | null>(null);
    const [restorePassword, setRestorePassword] = useState("");
    const [decrypting, setDecrypting] = useState(false);
    // 远端（WebDAV）备份的解密口令：网盘地址和备份口令都是每个账号各存一份，
    // 拿 A 账号传的备份到 B 账号恢复时，B 这边根本存着口令，只能就地输入
    const [remotePassword, setRemotePassword] = useState("");
    const [needsRemotePassword, setNeedsRemotePassword] = useState(false);
    const [remoteError, setRemoteError] = useState<string | null>(null);

    // 挂载时同步外部保存的 WebDAV 配置，之后**不跟随** webdavConfig 的变化。
    // 这不是偷懒：「测试连接并保存」按钮就在本面板里，保存完外部配置会变，
    // 一旦跟随，这段就会把用户正在填的备份口令、本地文件选择一起清掉
    // （看起来像「保存完表单自己清空了」）。
    // 弹窗关闭时 MUI 不渲染子树，所以「重新打开」=「重新挂载」= 这里重跑一次，
    // 与原来 `if (open)` 的语义完全一致。
    //
    // 页签一行（2026-12-13）：initialTab 只在「变化」时才接管页签（命令面板
    // 直达恢复页）；挂载首跑不再 setTab(0) —— 那会把本会话记住的页签冲掉。
    const initialTabRef = useRef(initialTab);
    useEffect(() => {
        if (initialTabRef.current !== initialTab) {
            initialTabRef.current = initialTab;
            setTab(initialTab);
        }
        setConfig(webdavConfigRef.current);
        setTestResult(null);
        setLocalFile(null);
        setLocalData(null);
        setLocalError(null);
        setSelectedRemote("");
        setShowPassword(false);
        setEncryptLocal(false);
        setBackupPassword("");
        setBackupPasswordConfirm("");
        setShowBackupPassword(false);
        setEncryptedBytes(null);
        setRestorePassword("");
        setRemotePassword("");
        setNeedsRemotePassword(false);
        setRemoteError(null);
        setShowWebdavBackupPassword(false);
        setOverwrite(false);
        setImportProgress(null);
        setRestoring(false);
    }, [initialTab, setTab]);

    const handleConfigChange = (field: keyof WebDavConfig) => (
        e: React.ChangeEvent<HTMLInputElement>
    ) => {
        setConfig(prev => ({ ...prev, [field]: e.target.value }));
        setTestResult(null);
    };

    // 测试 WebDAV 连接并保存配置
    const handleTest = async () => {
        setTesting(true);
        setTestResult(null);
        let result: Awaited<ReturnType<typeof client.webdavTest>>;
        try {
            result = await client.webdavTest(config);
        } catch (error) {
            setTesting(false);
            setTestResult({
                success: false,
                message: error instanceof Error ? error.message : "连接失败",
            });
            return;
        }
        // 探测一有结果就停转 + 出结论：保存配置还要写几项（网络慢/离线入队都可能拖住），
        // 拿它挡着反馈的话，保存一挂起按钮就永远在转，看起来像「连不上」
        setTesting(false);
        setTestResult({
            success: !!result.success,
            message: result.message || (result.success ? "连接成功" : "连接失败"),
        });
        if (!result.success) return;
        // 配置落库放后台：成了就静默，失败再把提示改成「连上了但没存下」
        void onSaveWebdavConfig(config).catch(error => {
            setTestResult({
                success: false,
                message:
                    "连接成功，但保存配置失败：" + (error instanceof Error ? error.message : "未知错误"),
            });
        });
    };

    // 备份到 WebDAV
    const handleUpload = async () => {
        // 口令不限长度：备份落到自己网盘上，多长由用户自己权衡（短口令的风险是忘了/被猜到）
        // 留空 = 不加密，走这条分支也是允许的
        setUploading(true);
        try {
            const result = await client.webdavUpload(config, onBuildExportData());
            if (result.success) {
                onNotify(result.message || "已备份到 WebDAV", "success");
                await loadRemoteFiles(config);
            } else {
                onNotify(result.message || "备份到 WebDAV 失败", "error");
            }
        } catch (error) {
            onNotify(error instanceof Error ? error.message : "备份到 WebDAV 失败", "error");
        } finally {
            setUploading(false);
        }
    };

    // 加载远端备份列表。silent=true 用于删除后的后台校准：不置 loading、也不弹提示，
    // 否则连着删几份时界面一直在转圈、提示一条接一条
    const loadRemoteFiles = async (cfg: WebDavConfig, options?: { silent?: boolean }) => {
        const silent = options?.silent === true;
        const epoch = listEpochRef.current;
        // 本次列目录要屏蔽的名字 = 「请求开始时」的快照 ∪ 「响应回来时」的 pending。
        //   · 非 silent 刷新会在 await 之前放开不在途的屏蔽，若只看响应那一刻，
        //     这次刷新本身就会把刚删的文件写回界面（QA 复现序列第 3 步）；
        //   · 请求飞行期间也可能正好点了一次删除，响应回来时它已经进了 pending。
        const shieldedNames = new Set(pendingDeletedRef.current);
        if (!silent) {
            // 用户主动刷新 = 给已经 settle 的删除一个「以服务端真相为准」的出口，
            // 避免服务端长期陈旧时把同名新备份永久屏蔽。
            // ⚠️ 必须在 try / await 之前：列表请求抛异常也照样放开（QA 已验的
            //    「永久屏蔽不存在」不能改坏）。
            // ⚠️ DELETE 还在飞的名字绝不能放：放掉后 success 的静默校准遇上陈旧
            //    PROPFIND 就没有屏蔽可过滤，文件会「删了又冒出来」，还得再点一次。
            //
            // 两步语义（由 tests/webdavDelete.dom.test.tsx ⑥b 钉死）：本次刷新**自己**
            // 仍按 shieldedNames 快照隐藏已删名字，清除只影响**下一次**刷新；下一次才
            // 真正以服务端列表为准。既不会「删了又冒出来」，也不会在服务端长期陈旧时
            // 把同名新备份永久屏蔽。
            for (const name of [...pendingDeletedRef.current]) {
                if (!inFlightDeleteRef.current.has(name)) {
                    pendingDeletedRef.current.delete(name);
                }
            }
        }
        if (!silent) setListLoading(true);
        try {
            const result = await client.webdavList(cfg);
            // DELETE 失败会把那一条放回；这期间发出的列目录结果已经过期，
            // 回来得再晚也不许覆盖界面（否则会盖掉刚放回的那一条）。
            if (epoch !== listEpochRef.current) return;
            if (result.success) {
                const listed = result.data || [];
                const listedNames = new Set(listed.map(item => item.name));
                // 服务端已经不再列出某条 = DELETE 对列目录生效了，可以撤掉屏蔽；
                // 仍列着的那条（缓存 / 最终一致性）继续屏蔽，绝不让它自己冒回来。
                // 两条路径都做：主动刷新拿到已生效的目录时也顺势解锁。
                for (const name of [...pendingDeletedRef.current]) {
                    if (!listedNames.has(name)) pendingDeletedRef.current.delete(name);
                }
                for (const name of pendingDeletedRef.current) shieldedNames.add(name);
                // 按文件名增删的最小更新：以服务端列表为准，但把「本次已成功删除 /
                // 正在删除」的名字排除掉。不再用整表旧快照回滚，连续删两条互不覆盖。
                setRemoteFiles(listed.filter(item => !shieldedNames.has(item.name)));
                if (!silent && listed.length === 0) {
                    onNotify("远端暂无备份文件", "info");
                }
            } else {
                onNotify(result.message || "获取备份列表失败", "error");
                // 静默校准失败时保留现有列表：把整张表清空会让用户以为全删光了
                if (!silent) setRemoteFiles([]);
            }
        } catch (error) {
            if (!silent) {
                onNotify(error instanceof Error ? error.message : "获取备份列表失败", "error");
            }
        } finally {
            if (!silent) setListLoading(false);
        }
    };

    // 解析好的备份收下 + 统计一下给提示（明文 JSON 与解密后的内容共用这条）
    const applyParsedBackup = (parsed: ExportData) => {
        try {
            if (!parsed.groups || !Array.isArray(parsed.groups)) {
                throw new Error("备份文件中缺少分组数据");
            }
            const siteCount =
                Array.isArray(parsed.sites) && parsed.sites.length > 0
                    ? parsed.sites.length
                    : parsed.groups.reduce(
                          (sum, group) =>
                              sum +
                              (Array.isArray((group as unknown as { sites?: unknown[] }).sites)
                                  ? ((group as unknown as { sites?: unknown[] }).sites as unknown[]).length
                                  : 0),
                          0
                      );
            setLocalData(parsed);
            // 备份里如果带了本机偏好（星标 / 标签），顺带一句话说明，避免用户以为没导进来
            const localStarCount = parsed.localPrefs?.starred?.length ?? 0;
            const localTagCount = Object.keys(parsed.localPrefs?.tags ?? {}).length;
            const extra =
                localStarCount || localTagCount
                    ? `，含 ${localStarCount} 个星标 / ${localTagCount} 个带标签的站点`
                    : "";
            onNotify(
                `已读取备份：${parsed.groups.length} 个分组 / ${siteCount} 个站点${extra}`,
                "info"
            );
        } catch (error) {
            setLocalError(error instanceof Error ? error.message : "备份文件解析失败");
        }
    };

    // 选择本地备份文件并解析。
    // 按字节读而不是按文本：加密备份是二进制（NAVIHIVE-ENC1/ENC2 开头），readAsText 会先
    // 把二进制按 UTF-8 解码成乱码，之后就再也分不清它到底是哪种格式了。
    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files && e.target.files[0];
        setLocalError(null);
        setLocalData(null);
        setLocalFile(file || null);
        setEncryptedBytes(null);
        setRestorePassword("");
        if (!file) return;

        const reader = new FileReader();
        reader.onload = () => {
            const bytes = new Uint8Array(reader.result as ArrayBuffer);
            if (isEncryptedBackup(bytes)) {
                // 先留着原始字节，等用户输入口令再解
                setEncryptedBytes(bytes);
                onNotify("这是加密备份，请输入备份密码后解密", "info");
                return;
            }
            try {
                applyParsedBackup(
                    JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, "")) as ExportData
                );
            } catch (error) {
                setLocalError(error instanceof Error ? error.message : "备份文件解析失败");
            }
        };
        reader.onerror = () => setLocalError("读取文件失败");
        reader.readAsArrayBuffer(file);
    };

    // 用口令解开加密备份（口令只在本机内存里用一次，不上传也不落盘）
    const handleDecryptBackup = async () => {
        if (!encryptedBytes) return;
        if (!restorePassword) {
            onNotify("请输入备份密码", "error");
            return;
        }
        setDecrypting(true);
        setLocalError(null);
        try {
            const plain = await decryptBackup(encryptedBytes, restorePassword);
            applyParsedBackup(
                JSON.parse(new TextDecoder().decode(plain).replace(/^\uFEFF/, "")) as ExportData
            );
        } catch (error) {
            setLocalError(error instanceof Error ? error.message : "解密失败");
        } finally {
            setDecrypting(false);
        }
    };

    // 导入前先过一遍差异预览：用户可以在预览里挑要导入哪些，取消则返回 null。
    // 把 overwrite 一起带过去：覆盖模式下预览要列出「将删除」清单并要求二次确认
    const resolveImportData = async (data: ExportData) =>
        onRequestImportPreview ? await onRequestImportPreview(data, overwrite) : data;

    // 从本地文件恢复
    const handleRestoreLocal = async () => {
        if (!localData) {
            onNotify(
                encryptedBytes ? "这是加密备份，请先输入密码解密" : "请先选择备份文件",
                "error"
            );
            return;
        }
        setRestoring(true);
        setImportProgress(null);
        try {
            const finalData = await resolveImportData(localData);
            if (!finalData) return; // 用户在预览里点了取消
            const result = await onImportData(finalData, overwrite, setImportProgress);
            onNotify(summarizeImport(result) ?? "已从本地备份恢复数据", "success");
            onRestored?.();
        } catch (error) {
            onNotify(error instanceof Error ? error.message : "恢复失败", "error");
        } finally {
            setRestoring(false);
            setImportProgress(null);
        }
    };

    // 从 WebDAV 远端备份恢复
    const handleRestoreRemote = async () => {
        if (!selectedRemote) {
            onNotify("请先选择一个远端备份文件", "error");
            return;
        }
        setRestoring(true);
        setImportProgress(null);
        setRemoteError(null);
        try {
            // 口令只用于这一次下载，不写进配置：恢复别人的备份不该把
            // 口令顺手存进本账号的网盘设置里
            const result = await client.webdavDownload(selectedRemote, {
                ...config,
                ...(remotePassword ? { backupPassword: remotePassword } : {}),
            });
            if (!result.success || !result.data) {
                // 加密备份 / 口令不对：就地弹口令框让用户补一次，别只丢一句「下载失败」
                if (result.code === "encrypted" || result.code === "badPassword") {
                    setNeedsRemotePassword(true);
                    setRemoteError(result.message || "这份备份需要备份密码");
                    return;
                }
                onNotify(result.message || "下载备份失败", "error");
                return;
            }
            const finalData = await resolveImportData(result.data);
            if (!finalData) return; // 用户在预览里点了取消
            const imported = await onImportData(finalData, overwrite, setImportProgress);
            onNotify(
                `${summarizeImport(imported) ?? "已恢复数据"}（来自 ${selectedRemote}）`,
                "success"
            );
            onRestored?.();
        } catch (error) {
            onNotify(error instanceof Error ? error.message : "恢复失败", "error");
        } finally {
            setRestoring(false);
            setImportProgress(null);
        }
    };

    /** ① 失败时按文件名把这一条放回去：最小更新，不碰其它并发删除的结果 */
    const restoreDeletedFile = (filename: string, entry: WebDavFile | null) => {
        if (!entry) return;
        setRemoteFiles(prev =>
            prev.some(file => file.name === filename) ? prev : [...prev, entry]
        );
    };

    // 删除远端备份
    // 原来是「DELETE 回来 → 再 PROPFIND 重新列一遍目录 → 才更新界面」，
    // 两个 WebDAV 往返下来界面要卡几秒（中途整个列表还在转圈）。改成乐观更新：
    // 点下去先从列表里摘掉，删除请求在后台跑，跑完再静默校准一次真实列表。
    //
    // 2026-11 修「点删除图标有时要点好几次」：四条叠加根因一次修完 ——
    //   ① 失败时 setRemoteFiles(snapshot) 把整表旧快照塞回去，随后 finally 的
    //      校准又异步覆盖一次，两次竞态让文件「复活」；且连续删两条时各自闭包里的
    //      旧快照会互相把对方已删的条目带回来 → 改成只按文件名放回这一条。
    //   ② DELETE 已成功但 PROPFIND 有缓存 / 最终一致性，仍返回旧目录，整表覆盖
    //      把刚删的文件又加回来 → 校准按 pendingDeletedRef 过滤。
    //   ③ 嵌套 IconButton 的 stopPropagation 只挡 click，不挡 mousedown /
    //      pointerdown（RestoreTab 里一并修，并把按钮移出可点区域）。
    //   ④ 防连点用 state Set（异步批处理）→ 改用 ref，同步生效。
    //   ⑤（QA 追补的 P1）DELETE 在途时主动刷新会 clear() 掉屏蔽，陈旧 PROPFIND
    //      再把刚删成功的文件写回 → 用 inFlightDeleteRef 保护在途名字，刷新本身
    //      也按屏蔽快照过滤。见 loadRemoteFiles 头部与 tests/webdavDelete.dom.test.tsx ⑥。
    const handleDeleteRemote = async (filename: string) => {
        // ④ 同步防连点：同一帧里的双击 / 两个事件都会在第二行被挡掉，
        //   webdavDelete 只会被调一次。
        if (pendingDeletedRef.current.has(filename)) return;
        // 失败时只把这一条按名字放回去，不用整表快照（见 ①）
        const removed = remoteFiles.find(file => file.name === filename) ?? null;
        pendingDeletedRef.current.add(filename);
        inFlightDeleteRef.current.add(filename);
        setDeletingFiles(prev => new Set(prev).add(filename));
        // 乐观移除：按文件名摘掉这一条，不动其它行
        setRemoteFiles(prev => prev.filter(file => file.name !== filename));
        if (selectedRemote === filename) setSelectedRemote("");
        try {
            const result = await client.webdavDelete(filename, config);
            if (result.success) {
                onNotify(result.message || "已删除备份", "success");
                // ② 成功后名字**继续留在** pendingDeletedRef：静默校准的 PROPFIND
                //    可能还带着旧列表，撤早了文件会自己冒回来。等校准看到服务端
                //    也不再列它时再撤（loadRemoteFiles）；主动刷新只放开不在途的名字。
            } else {
                const reason = result.message || "服务端未确认删除";
                pendingDeletedRef.current.delete(filename);
                listEpochRef.current += 1;
                restoreDeletedFile(filename, removed);
                onNotify(`删除「${filename}」失败：${reason}，文件已保留在列表中`, "error");
            }
        } catch (error) {
            const reason = error instanceof Error ? error.message : "网络或服务异常";
            pendingDeletedRef.current.delete(filename);
            listEpochRef.current += 1;
            restoreDeletedFile(filename, removed);
            onNotify(`删除「${filename}」失败：${reason}，文件已保留在列表中`, "error");
        } finally {
            // DELETE 已 settle：在途标记必须在静默校准之前撤掉，
            // 让它不再挡住下一轮主动刷新的「以服务端真相为准」出口。
            inFlightDeleteRef.current.delete(filename);
            setDeletingFiles(prev => {
                const next = new Set(prev);
                next.delete(filename);
                return next;
            });
            // 后台校准：silent 模式不置 loading、也不弹「暂无备份」，免得打断连续删除。
            // 回来的列表会被 pendingDeletedRef 过滤，不会让刚删的复活（见 ②）。
            void loadRemoteFiles(config, { silent: true });
        }
    };

    return (
        <Box sx={{ display: "flex", flexDirection: "column", minHeight: 0, height: "100%" }}>
            {/* 定时任务失败的提示：只在真失败过一次时出现，平时不占地方。
                任务下一次跑成功会自动撤掉（见 worker/cron.ts 的 clearCronError）。 */}
            {cronError ? (
                <Alert severity='warning' sx={{ mb: 1.5, flexShrink: 0 }}>
                    <Typography variant='body2' sx={{
                        fontWeight: 600
                    }}>
                        每周自动备份未成功
                        {cronError.at
                            ? `（${fmtDateTime(cronError.at)}）`
                            : ""}
                    </Typography>
                    <Typography variant='caption' sx={{
                        color: 'text.secondary'
                    }}>
                        {cronError.message}
                    </Typography>
                </Alert>
            ) : null}

            {/* 视图切换：2026-12-13 按用户要求与「外观与搜索 / 数据与维护」统一为
                同款 MUI 页签（吸顶头 + 整宽 Tabs）。筛的还是同一份 config /
                remoteFiles / selectedRemote / overwrite，`tab` / `setTab` 状态机
                一行没动（命令面板直达恢复页靠它）。 */}
            <WorkspaceStickyTop className='backup-sticky-tabs'>
                <Tabs
                    value={tab}
                    onChange={(_, next: number) => setTab(next)}
                    variant='fullWidth'
                    aria-label='备份与恢复分区'
                    sx={workspaceTabsSx}
                >
                    <Tab label='备份' />
                    <Tab label='恢复 / 导入' />
                </Tabs>
            </WorkspaceStickyTop>

            {/* 正文自己滚：视图切换与导入进度钉在上下两端，中间这块装满剩余高度 */}
            <Box
                ref={scrollRef}
                sx={{
                    pt: 1,
                    flex: 1,
                    minHeight: 0,
                    overflowY: "auto",
                    display: "flex",
                    flexDirection: "column",
                }}
            >
                {tab === 0 ? (
                    <BackupTab
                        config={config}
                        setConfig={setConfig}
                        handleConfigChange={handleConfigChange}
                        testing={testing}
                        testResult={testResult}
                        handleTest={handleTest}
                        uploading={uploading}
                        handleUpload={handleUpload}
                        webdavActionsRef={webdavActionsRef}
                        autoBackup={autoBackup}
                        onToggleAutoBackup={onToggleAutoBackup}
                        lastBackupAt={lastBackupAt}
                        lastBackupInfo={lastBackupInfo}
                        lastAutoBackupAt={lastAutoBackupAt}
                        remoteFiles={remoteFiles}
                        includeCredentials={includeCredentials}
                        onIncludeCredentialsChange={onIncludeCredentialsChange}
                        encryptLocal={encryptLocal}
                        setEncryptLocal={setEncryptLocal}
                        backupPassword={backupPassword}
                        setBackupPassword={setBackupPassword}
                        backupPasswordConfirm={backupPasswordConfirm}
                        setBackupPasswordConfirm={setBackupPasswordConfirm}
                        showBackupPassword={showBackupPassword}
                        setShowBackupPassword={setShowBackupPassword}
                        showPassword={showPassword}
                        setShowPassword={setShowPassword}
                        showWebdavBackupPassword={showWebdavBackupPassword}
                        setShowWebdavBackupPassword={setShowWebdavBackupPassword}
                        onDownloadLocal={onDownloadLocal}
                        onNotify={onNotify}
                    />
                ) : (
                    <RestoreTab
                        setTab={setTab}
                        overwrite={overwrite}
                        setOverwrite={setOverwrite}
                        localFile={localFile}
                        localData={localData}
                        localError={localError}
                        handleFileSelect={handleFileSelect}
                        encryptedBytes={encryptedBytes}
                        restorePassword={restorePassword}
                        setRestorePassword={setRestorePassword}
                        decrypting={decrypting}
                        handleDecryptBackup={handleDecryptBackup}
                        handleRestoreLocal={handleRestoreLocal}
                        config={config}
                        remoteFiles={remoteFiles}
                        listLoading={listLoading}
                        loadRemoteFiles={loadRemoteFiles}
                        selectedRemote={selectedRemote}
                        setSelectedRemote={setSelectedRemote}
                        handleRestoreRemote={handleRestoreRemote}
                        handleDeleteRemote={handleDeleteRemote}
                        deletingFiles={deletingFiles}
                        needsRemotePassword={needsRemotePassword}
                        remotePassword={remotePassword}
                        setRemotePassword={setRemotePassword}
                        remoteError={remoteError}
                        restoring={restoring}
                        onOpenBookmark={onOpenBookmark}
                    />
                )}

                {/* 导入进度：只有服务端/本机真的报了条数才显示百分比 ——
                    拿不到进度时宁可只转圈，也不画一根「按时间匀速前进」的假进度条 */}
                {restoring && importProgress ? (
                    <Box sx={{ mt: 1.5, flexShrink: 0 }}>
                        <Stack
                            direction='row'
                            sx={{
                                justifyContent: 'space-between',
                                mb: 0.5
                            }}>
                            <Typography variant='caption' sx={{
                                color: 'text.secondary'
                            }}>
                                {IMPORT_STAGE_LABEL[importProgress.stage]}
                            </Typography>
                            <Typography variant='caption' sx={{
                                color: 'text.secondary'
                            }}>
                                {importProgress.done} / {importProgress.total}
                            </Typography>
                        </Stack>
                        <LinearProgress
                            variant='determinate'
                            value={
                                importProgress.total > 0
                                    ? Math.min(
                                          100,
                                          (importProgress.done / importProgress.total) * 100
                                      )
                                    : 0
                            }
                        />
                    </Box>
                ) : null}
            </Box>

            {/* 「备份含不含站点账号密码」原来在最底部操作区的最左边。
                中心里的底栏是全弹窗级的，这一句是备份这一屏的说明，
                所以跟着面板走，钉在正文下方。 */}
            <Box sx={{ flexShrink: 0, pt: 1.5 }}>
                <Chip
                    size='small'
                    variant='outlined'
                    label={includeCredentials ? "备份含站点账号密码，请妥善保存" : "备份不含账号密码"}
                />
            </Box>
        </Box>
    );
}

export default function BackupDialog({
    open,
    onClose,
    ...panel
}: BackupDialogProps) {
    return (
        <Dialog
            open={open}
            onClose={onClose}
            fullWidth
            maxWidth='md'
            slotProps={{
                paper: {
                    sx: {
                        // 2026-10-25：圆角跟「圆角风格」走；底色不再自己盖一层不透明纸 ——
                        // 全站弹窗的玻璃底来自 theme 的 --surface-modal，这个弹窗原先单独
                        // 设成 background.paper，于是它是唯一一个「不透明纸」弹窗。
                        borderRadius: "var(--card-radius)",
                        m: { xs: 2, sm: "auto" },
                        // 宽度也要写死：width:auto 时 paper 会跟着内容宽度走，
                        // 结果切标签页时弹窗宽度会跳（备份页 541 / 恢复页 560 实测）
                        width: { xs: "calc(100% - 32px)", sm: 600 },
                        height: { xs: "auto", sm: "min(880px, calc(100% - 48px))" },
                        maxHeight: { sm: "calc(100% - 48px)" },
                    },
                }
            }}
        >
            <DialogTitle sx={{ ...dialogTitleSx, justifyContent: "space-between" }}>
                <Typography component='div' sx={{
                    fontWeight: '600'
                }}>
                    数据备份与恢复
                </Typography>
                {/* 换成全站统一的右上角「×」（位置 / Tooltip / aria-label="关闭" 统一） */}
                <DialogCloseButton onClose={onClose} />
            </DialogTitle>

            <Divider />

            <DialogContent
                sx={{
                    ...dialogContentSx,
                    pt: 1,
                    flex: 1,
                    minHeight: 0,
                    display: "flex",
                    flexDirection: "column",
                }}
            >
                <BackupPanel {...panel} onRestored={onClose} />
            </DialogContent>

            <DialogActions
                sx={{
                    ...dialogActionsSx,
                    // 备份弹窗正文很长、自己会滚，操作区需要一条上边界把它「钉」在底部
                    borderTop: "1px solid",
                    borderColor: "divider",
                }}
            >
                <Button onClick={onClose} variant='outlined' color='inherit'>
                    关闭
                </Button>
            </DialogActions>
        </Dialog>
    );
}
