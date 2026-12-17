// src/components/AiAssistantDialog.tsx
// 「设置 → AI 设置」：AI 的开关、provider、凭据与模型，以及一次「测试连接」。
//
// 为什么单独成弹窗而不是塞进「网站设置」：
//   这里的字段是**跟着登录账号走**的私密凭据（user_configs，不进备份），
//   和「站点长什么样」那类全站配置是两回事，混在一起会让人以为改一次全站都变。
//   而且字段有六个，塞进设置弹窗会把它再撑长一截。
//
// 两点硬规矩：
//   1. 默认关。开关没显式打开，一个字节都不往外发。
//   2. 测试连接用**当前填的这份**（不必先保存）—— 用户就是想先试通再决定要不要存。
//
// 2026-10-31：把内容抽成 `AiPanel`，让「设置」中心能内联这一屏。
// 原来挂在 `open` 上的「打开重读配置」改为**挂载即读**（中心内切到这一屏即挂载）；
// 保存成功后**不关中心**（与备份面板一致），只刷新 AI 状态（onSaved）。
// `withDialog` 为 true 时自带 Dialog 壳 + 标题 + 关闭（原弹窗路径）；false 时只给内容
// （中心外壳统一给标题与「完成」）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    Alert,
    Box,
    Button,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    Collapse,
    IconButton,
    InputAdornment,
    LinearProgress,
    MenuItem,
    TextField,
    Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import VisibilityIcon from "@mui/icons-material/VisibilityOutlined";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOffOutlined";
import { Section, SwitchRow } from "./dialogSection";
import { dialogActionsSx, dialogContentSx, dialogPaperSx, dialogTitleSx } from "./dialogShell";
import type { AiAssistant, AiTestOutcome } from "../hooks/useAiAssistant";
import { AI_PROVIDERS, aiConfigProblem, aiSettingsFromConfigs, keepModelsForProvider, type AiProvider } from "../utils/aiConfig";
import { SECRET_IGNORE_ATTRS, secretInputSx, secretInputType } from "../utils/secretInput";
import {
    AI_API_KEY_KEY,
    AI_CF_ACCOUNT_KEY,
    AI_CF_TOKEN_KEY,
    AI_EMBED_MODEL_KEY,
    AI_ENABLED_KEY,
    AI_ENDPOINT_KEY,
    AI_PROVIDER_KEY,
    AI_TEXT_MODEL_KEY,
} from "../API/configKeys";

/** 这一弹窗管的全部配置键：读写都只碰这些，别的配置项一个不动 */
const AI_KEYS = [
    AI_ENABLED_KEY,
    AI_PROVIDER_KEY,
    AI_ENDPOINT_KEY,
    AI_TEXT_MODEL_KEY,
    AI_EMBED_MODEL_KEY,
    AI_API_KEY_KEY,
    AI_CF_TOKEN_KEY,
    AI_CF_ACCOUNT_KEY,
];

export interface AiConfigClient {
    getConfigs(): Promise<Record<string, string>>;
    setConfigs(configs: Record<string, string>): Promise<boolean>;
    /**
     * 单条读取（可选）：加密键（API 密钥 / Cloudflare token）不再随 getConfigs
     * 批量下发明文（R-09，2026-12-09），打开设置时按需取一次回填输入框。
     */
    getConfig?(key: string): Promise<string | null>;
}

export interface AiPanelProps {
    /** 只用到读配置与批量写配置两件事 */
    api: AiConfigClient;
    ai: AiAssistant;
    /** 保存成功后回调：App 拿它刷新 /api/ai/status（界面上的 AI 按钮才跟着变可用） */
    onSaved?: () => void;
    /** 当前生效状态的一句话说明，由 App 从 /api/ai/status 拼好传进来 */
    statusText?: string;
    /**
     * true = 被原弹窗包裹（自带 Dialog 壳 + 标题 + 关闭）；false = 被「设置」中心内联
     * （外壳统一给标题与「完成」）。中心内联时保存不关中心。
     */
    withDialog?: boolean;
    /** withDialog 为 true 时用于关闭弹窗 */
    onClose?: () => void;
}

function Field({
    label,
    value,
    onChange,
    placeholder,
    secret,
    caption,
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    /** 凭据字段：默认遮成圆点，右边给一个「显示 / 隐藏」的眼睛 */
    secret?: boolean;
    caption?: string;
}) {
    const [visible, setVisible] = useState(false);
    return (
        <Box>
            <Typography
                variant='caption'
                sx={{
                    color: 'text.secondary',
                    display: "block",
                    mb: 0.25
                }}>
                {label}
            </Typography>
            <TextField
                size='small'
                fullWidth
                value={value}
                placeholder={placeholder}
                onChange={e => onChange(e.target.value)}
                // 遮蔽走 CSS 而不是 type=password：浏览器认不出这是密码字段，
                // 就不会弹「要不要保存密码」，也不会拿导航站的登录账号来自动填充
                type={secret ? secretInputType(visible) : "text"}
                sx={secret ? secretInputSx(visible) : undefined}
                slotProps={{
                    input: {
                        "aria-label": label,
                        autoComplete: "off",
                        endAdornment: secret ? (
                            <InputAdornment position='end'>
                                <IconButton
                                    size='small'
                                    edge='end'
                                    onClick={() => setVisible(v => !v)}
                                    aria-label={`${visible ? "隐藏" : "显示"}${label}`}
                                >
                                    {visible ? (
                                        <VisibilityOffIcon fontSize='small' />
                                    ) : (
                                        <VisibilityIcon fontSize='small' />
                                    )}
                                </IconButton>
                            </InputAdornment>
                        ) : undefined,
                    },
                    htmlInput: secret ? { ...SECRET_IGNORE_ATTRS } : undefined,
                }}
            />
            {caption ? (
                <Typography
                    variant='caption'
                    sx={{
                        color: 'text.secondary',
                        display: "block",
                        mt: 0.25
                    }}>
                    {caption}
                </Typography>
            ) : null}
        </Box>
    );
}

/**
 * AI 设置业务体。状态与展示都在这里；标题壳按需由 `withDialog` 决定。
 * 挂载即重读配置（配置可能被别的设备改过），卸载即丢弃表单。
 */
export function AiPanel({
    api,
    ai,
    onSaved,
    statusText,
    withDialog = false,
    onClose,
}: AiPanelProps) {
    const [form, setForm] = useState<Record<string, string>>({});
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<AiTestOutcome | null>(null);
    // 测试连接的结果 Alert 排在按钮下方，且带两条模型明细（内容不短）。
    // 矮视口 / 长配置下它会停在弹窗内容折叠线下面 —— 出结果时把按钮行滚进
    // 可视区（同 BackupDialog 的 webdavActionsRef 模式）。
    const testRowRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!testResult) return;
        const el = testRowRef.current;
        if (!el) return;
        const scroller = el.closest(".MuiDialogContent-root");
        // scrollTo 在 jsdom 等环境不存在：防御一下，别让「滚动兜底」本身抛错
        if (scroller && typeof scroller.scrollTo === "function") {
            scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
        } else if (typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
    }, [testResult]);
    // 嵌入模型那一栏默认收起；已经配过值就展开，免得用户以为配置丢了
    const [showEmbed, setShowEmbed] = useState(false);

    // 每一次父组件重渲染都会送来一个新引用的 api 对象（就算 App 那边 memo 了，
    // 这里也不能赌）——把最新的那份放进 ref，下面的读取 effect 就只认挂载。
    const apiRef = useRef(api);
    useEffect(() => {
        apiRef.current = api;
    }, [api]);

    // 挂载时重读：配置可能被别的设备改过，拿一份旧的来编辑会覆盖掉新的
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setSaveError(null);
        setTestResult(null);
        void (async () => {
            const all = await apiRef.current.getConfigs().catch(() => ({} as Record<string, string>));
            if (cancelled) return;
            const next: Record<string, string> = {};
            for (const key of AI_KEYS) next[key] = all[key] ?? "";
            // 加密键（API 密钥 / Cloudflare token）服务端只回空串占位：
            // 打开设置时按需单条取回，输入框里仍能看到已保存的凭据。
            for (const key of [AI_API_KEY_KEY, AI_CF_TOKEN_KEY]) {
                if (next[key] || typeof apiRef.current.getConfig !== "function") continue;
                const value = await apiRef.current.getConfig(key).catch(() => null);
                if (cancelled) return;
                if (value) next[key] = value;
            }
            setForm(next);
            setShowEmbed(Boolean(next[AI_EMBED_MODEL_KEY]));
            setLoading(false);
        })();
        return () => {
            cancelled = true;
        };
        // 只在挂载时读一次配置：挂载期间表单本身就是唯一真实来源，
        // 父组件重渲染不该把用户正在填的内容冲掉。
        // ⚠️ 依赖里不能出现 api：父组件每次渲染都可能给一个新引用，
        // 那样「挂载时读一次」就变成「每次重渲染都读一次」——上面的 apiRef
        // 就是为了让这里只盯挂载（2026-10-16：背景页面一滚就闪加载条）
    }, []);

    const set = useCallback((key: string) => (value: string) => {
        setForm(prev => ({ ...prev, [key]: value }));
        setSaveError(null);
        // 改了配置，上一次的测试结果就不算数了
        setTestResult(null);
    }, []);

    const enabled = (form[AI_ENABLED_KEY] || "") === "true";
    const provider: AiProvider =
        (form[AI_PROVIDER_KEY] || "") === "openai-compatible" ? "openai-compatible" : "workers-ai";

    /** 拿当前填的这份去判「还缺什么」：缺什么就把测试按钮置灰并写清原因 */
    const problem = useMemo(
        () => aiConfigProblem({ ...aiSettingsFromConfigs(form), enabled: true }),
        [form]
    );

    const runTest = async () => {
        setTesting(true);
        setTestResult(null);
        try {
            setTestResult(await ai.test(form));
        } catch (error) {
            setTestResult({ ok: false, message: (error as Error).message || "测试连接失败" });
        } finally {
            setTesting(false);
        }
    };

    const save = async () => {
        setSaving(true);
        setSaveError(null);
        try {
            const payload: Record<string, string> = {};
            for (const key of AI_KEYS) payload[key] = form[key] ?? "";
            const ok = await api.setConfigs(payload);
            if (!ok) throw new Error("保存没有成功，再试一次");
            // 先让 App 把 /api/ai/status 刷新掉（界面上的 AI 按钮才跟着变可用）。
            // 内联进中心时不关中心（与备份面板一致），由外壳的「完成」收起。
            onSaved?.();
            onClose?.();
        } catch (error) {
            setSaveError((error as Error).message || "保存失败，再试一次");
        } finally {
            setSaving(false);
        }
    };

    const inner = (
        <>
            <DialogContent sx={dialogContentSx}>
                {loading && <LinearProgress sx={{ mb: 1.5, borderRadius: 1 }} />}

                <Typography
                    variant='body2'
                    sx={{
                        color: 'text.secondary',
                        mb: 1.5
                    }}>
                    打开后，站点的名称与链接会送到你填的那个模型服务去分析。
                    这些配置<b>跟着你的登录账号走</b>（换一个账号看不到这份配置），
                    令牌加密存库，也<b>不会写进备份文件</b>。关掉不会删掉已经生成的内容，只是不再调用。
                </Typography>

                <Section title='开关' badge='保存后生效'>
                    <SwitchRow
                        checked={enabled}
                        onChange={checked => set(AI_ENABLED_KEY)(checked ? "true" : "false")}
                        label='启用 AI 助手'
                        ariaLabel='启用 AI 助手'
                        caption='未开启时 AI 按钮置灰，不会发出任何请求。'
                    />
                    {statusText ? (
                        <Typography
                            variant='caption'
                            sx={{
                                color: 'text.secondary',
                                display: "block"
                            }}>
                            当前生效：{statusText}
                        </Typography>
                    ) : null}
                </Section>

                <Box sx={{ mt: 2 }}>
                    <Section title='模型服务' hint='补全站点信息、整理标签、按意思搜站点都走这里' badge='保存后生效'>
                        <Box>
                            <Typography
                                variant='caption'
                                sx={{
                                    color: 'text.secondary',
                                    display: "block",
                                    mb: 0.25
                                }}>
                                用哪家模型
                            </Typography>
                            <TextField
                                select
                                size='small'
                                fullWidth
                                value={provider}
                                onChange={e => {
                                    const next = e.target.value as AiProvider;
                                    // 切换服务商时把另一家的模型 ID 清空（2026-12-15 P0：
                                    // 残留的 @cf/... 会被发给 OpenAI 兼容接口 → 模型不存在）
                                    const kept = keepModelsForProvider(
                                        next,
                                        form[AI_TEXT_MODEL_KEY] || "",
                                        form[AI_EMBED_MODEL_KEY] || ""
                                    );
                                    set(AI_PROVIDER_KEY)(next);
                                    set(AI_TEXT_MODEL_KEY)(kept.textModel);
                                    set(AI_EMBED_MODEL_KEY)(kept.embedModel);
                                }}
                                slotProps={{ input: { "aria-label": "AI 服务商" } }}
                            >
                                {AI_PROVIDERS.map(item => (
                                    <MenuItem key={item.value} value={item.value}>
                                        {item.label}
                                    </MenuItem>
                                ))}
                            </TextField>
                            <Typography
                                variant='caption'
                                sx={{
                                    color: 'text.secondary',
                                    display: "block",
                                    mt: 0.5
                                }}>
                                {AI_PROVIDERS.find(p => p.value === provider)?.hint}
                            </Typography>
                        </Box>

                        {provider === "workers-ai" ? (
                            <>
                                <Field
                                    label='Cloudflare 账号 ID'
                                    value={form[AI_CF_ACCOUNT_KEY] || ""}
                                    onChange={set(AI_CF_ACCOUNT_KEY)}
                                    placeholder='32 位十六进制'
                                    caption='在 Cloudflare 控制台右下角能看到（Account ID）。'
                                />
                                <Field
                                    label='Cloudflare API token'
                                    value={form[AI_CF_TOKEN_KEY] || ""}
                                    onChange={set(AI_CF_TOKEN_KEY)}
                                    secret
                                    caption='需要 Workers AI 读取与运行权限；点眼睛可核对。'
                                />
                            </>
                        ) : (
                            <>
                                <Field
                                    label='接口地址'
                                    value={form[AI_ENDPOINT_KEY] || ""}
                                    onChange={set(AI_ENDPOINT_KEY)}
                                    placeholder='https://api.deepseek.com/v1'
                                    caption='只支持公网 http(s) 地址（内网地址会被拦下）。'
                                />
                                <Field
                                    label='API 密钥'
                                    value={form[AI_API_KEY_KEY] || ""}
                                    onChange={set(AI_API_KEY_KEY)}
                                    secret
                                    caption='点右边的眼睛可以核对填没填错。'
                                />
                            </>
                        )}

                        <Field
                            label='文本模型（补全与整理用）'
                            value={form[AI_TEXT_MODEL_KEY] || ""}
                            onChange={set(AI_TEXT_MODEL_KEY)}
                            placeholder={
                                provider === "workers-ai"
                                    ? "@cf/meta/llama-3.1-8b-instruct"
                                    : "deepseek-chat"
                            }
                        />
                        {/* 嵌入模型只影响「按意思搜站点」，多数人用不到，收进高级里，
                            别让它和文本模型平起平坐占着视线 */}
                        <Box>
                            <Button
                                size='small'
                                variant='text'
                                onClick={() => setShowEmbed(prev => !prev)}
                                aria-expanded={showEmbed ? "true" : undefined}
                                sx={{ px: 0, minWidth: "auto", textTransform: "none" }}
                            >
                                {showEmbed ? "收起嵌入模型设置" : "嵌入模型（语义搜索用）"}
                            </Button>
                            <Collapse in={showEmbed}>
                                <Box sx={{ mt: 1 }}>
                                    <Field
                                        label='嵌入模型'
                                        value={form[AI_EMBED_MODEL_KEY] || ""}
                                        onChange={set(AI_EMBED_MODEL_KEY)}
                                        placeholder={
                                            provider === "workers-ai"
                                                ? "@cf/baai/bge-base-en-v1.5"
                                                : "text-embedding-3-small"
                                        }
                                        caption='留空用服务商默认模型；换模型需重算语义索引。'
                                    />
                                </Box>
                            </Collapse>
                        </Box>
                    </Section>
                </Box>

                {/* 测试连接：用上面填的这份真跑一次，不用先保存 */}
                <Box sx={{ mt: 2 }} ref={testRowRef}>
                    <Button
                        size='small'
                        variant='outlined'
                        aria-label='测试连接'
                        disabled={testing || loading || problem !== null}
                        onClick={() => void runTest()}
                    >
                        {testing ? "正在测试…" : "测试连接"}
                    </Button>
                    <Typography
                        variant='caption'
                        sx={{
                            color: 'text.secondary',
                            display: "block",
                            mt: 0.5
                        }}>
                        {problem
                            ? `还不能测：${problem}`
                            : "用当前填写的内容各试一次（不保存）。"}
                    </Typography>

                    {testing && <LinearProgress sx={{ mt: 1, borderRadius: 1 }} />}

                    {testResult ? (
                        <Alert severity={testResult.ok ? "success" : "warning"} sx={{ mt: 1 }}>
                            {testResult.message}
                            <Box component='ul' sx={{ m: 0.5, pl: 2.5 }}>
                                <li>
                                    文本模型（补全 / 整理）：
                                    {testResult.text?.ok ? "通" : testResult.text?.message || "没通"}
                                </li>
                                <li>
                                    嵌入模型（语义搜索）：
                                    {testResult.embed?.ok
                                        ? `通（${testResult.embed.dim ?? 0} 维）`
                                        : testResult.embed?.message || "没通"}
                                </li>
                            </Box>
                        </Alert>
                    ) : null}
                </Box>

                {saveError ? (
                    <Alert severity='error' sx={{ mt: 1.5 }}>
                        {saveError}
                    </Alert>
                ) : null}
            </DialogContent>

            <DialogActions sx={dialogActionsSx}>
                {withDialog && (
                    <Button size='small' onClick={onClose}>
                        关闭
                    </Button>
                )}
                <Button
                    size='small'
                    variant='contained'
                    disabled={saving || loading}
                    onClick={() => void save()}
                    sx={{
                        // MUI 默认 text.disabled 在暗色底只有 2.61:1；禁用态仍要看得清按钮在说什么。
                        "&.Mui-disabled": { color: "text.secondary" },
                    }}
                >
                    {saving ? "保存中…" : "保存"}
                </Button>
            </DialogActions>
        </>
    );

    if (withDialog) {
        return (
            <Dialog
                open
                onClose={onClose ?? (() => {})}
                fullWidth
                // xs(444) 放「开关 / 模型服务 / 凭据 / 测试连接」四组太挤，
                // 升到 sm(600)（docs/dialogs-audit-2026-10-16.md P3-3）
                maxWidth='sm'
                slotProps={{ paper: { sx: dialogPaperSx } }}
            >
                <DialogTitle sx={dialogTitleSx}>
                    AI 助手
                    <Box sx={{ flexGrow: 1 }} />
                    <Button
                        size='small'
                        onClick={onClose ?? (() => {})}
                        aria-label='关闭 AI 助手'
                        sx={{ minWidth: 0, p: 0.5 }}
                    >
                        <CloseIcon fontSize='small' />
                    </Button>
                </DialogTitle>
                {inner}
            </Dialog>
        );
    }

    return inner;
}

export interface AiAssistantDialogProps {
    open: boolean;
    onClose: () => void;
    /** 只用到读配置与批量写配置两件事 */
    api: AiConfigClient;
    ai: AiAssistant;
    /** 保存成功后回调：App 拿它刷新 /api/ai/status（界面上的 AI 按钮才跟着变可用） */
    onSaved?: () => void;
    /** 当前生效状态的一句话说明，由 App 从 /api/ai/status 拼好传进来 */
    statusText?: string;
}

/** 原弹窗入口：只有打开时才挂载业务体，关闭即卸载（丢弃表单）。 */
export default function AiAssistantDialog({ open, ...rest }: AiAssistantDialogProps) {
    if (!open) return null;
    return <AiPanel {...rest} withDialog />;
}
