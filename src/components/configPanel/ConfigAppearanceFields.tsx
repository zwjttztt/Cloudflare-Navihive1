// src/components/configPanel/ConfigAppearanceFields.tsx
// 「外观与搜索」面板的业务体（2026-12-13 从 ConfigPanelBody 拆出）。
//
// 拆分动机：ConfigPanelBody 外观/数据两大分支内联了近千行，改哪段都要在
// 同一文件里找路；拆开后两段各自成文件，测试也能按轻子树覆盖。
// 页签选择（appearanceTab）由 ConfigPanelBody 持有并传入 —— 保存按钮显隐等
// 外壳级判断仍在外壳；「恢复默认外观」确认弹窗只属于本屏，状态就放在这儿。
//
// ⚠️ 只被 ConfigPanelBody（懒加载块）静态引入：同块打包，不进首屏入口图。
import { useState, type ChangeEvent } from "react";
import {
    Alert,
    Box,
    Button,
    DialogContentText,
    FormControlLabel,
    IconButton,
    Slider,
    Stack,
    Switch,
    Tab,
    Tabs,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
    Tooltip,
    Typography,
} from "@mui/material";
import ConfirmDialogGate from "../ConfirmDialogGate";
import WorkspaceStickyTop, { workspaceTabsSx } from "../settingsWorkspace/WorkspaceStickyTop";
import { Section, StatusBadge, SwitchRow } from "../dialogSection";
import { DEFAULT_THUMB_API, SUGGESTED_ICON_API } from "../../utils/iconApi";
import type { FontScale, RadiusStyle } from "../../context/uiPrefsStore";

// 内置壁纸预设：既可以是渐变（直接作为 CSS background-image），也可以留空表示不用
const WALLPAPER_PRESETS = [
    { label: "晨雾", value: "linear-gradient(135deg,#e0eafc 0%,#cfdef3 100%)" },
    { label: "暮色", value: "linear-gradient(135deg,#ff9a9e 0%,#fad0c4 55%,#fad0c4 100%)" },
    { label: "极光", value: "linear-gradient(135deg,#0f2027 0%,#203a43 45%,#2c5364 100%)" },
    { label: "森林", value: "linear-gradient(135deg,#134e5e 0%,#71b280 100%)" },
    { label: "紫夜", value: "linear-gradient(135deg,#42275a 0%,#734b6d 100%)" },
    { label: "砂丘", value: "linear-gradient(135deg,#f6d365 0%,#fda085 100%)" },
];

// 取色器预设色：覆盖蓝/青/绿/橙/红/紫/靛/灰几种常用取向
const PRESET_ACCENTS = [
    "#1976d2",
    "#00838f",
    "#2e7d32",
    "#ed6c02",
    "#c62828",
    "#7b1fa2",
    "#5c6bc0",
    "#455a64",
];

/** 窄屏堆叠、宽屏并排的两列栅格：短字段用它省掉一整行高度 */
function TwoCol({ children }: { children: React.ReactNode }) {
    return (
        <Box
            sx={{
                display: "grid",
                gap: 1.25,
                gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
            }}
        >
            {children}
        </Box>
    );
}

export interface ConfigAppearanceFieldsProps {
    /** 页签选择（持久化）：状态在外壳，这里只按值渲染 + 回传改动 */
    appearanceTab: number;
    setAppearanceTab: (tab: number) => void;
    tempConfigs: Record<string, string>;
    setTempConfigs: React.Dispatch<React.SetStateAction<Record<string, string>>>;
    onConfigInputChange: (e: ChangeEvent<HTMLInputElement>) => void;
    onMaskOpacityChange: (event: Event, value: number | number[]) => void;
    /** 选主色：同时写入临时配置和实时预览 */
    onPickAccent: (color: string) => void;
    radius: RadiusStyle;
    onRadiusChange: (value: RadiusStyle) => void;
    fontScale: FontScale;
    onFontScaleChange: (value: FontScale) => void;
    glassBlur: number;
    onGlassBlurChange: (event: Event, value: number | number[]) => void;
    glassEffects: boolean;
    onGlassEffectsChange: (value: boolean) => void;
    auxRailEnabled?: boolean;
    onAuxRailEnabledChange?: (value: boolean) => void;
    liteMode: boolean;
    onLiteModeChange: (value: boolean) => void;
    pinyinSearch: boolean;
    onPinyinSearchChange: (value: boolean) => void;
    /** 图标隐私模式（不为取图标访问外站）：即时生效 */
    iconPrivacy: boolean;
    onIconPrivacyChange: (value: boolean) => void;
    isSiteOwner: boolean;
}

export default function ConfigAppearanceFields({
    appearanceTab,
    setAppearanceTab,
    tempConfigs,
    setTempConfigs,
    onConfigInputChange,
    onMaskOpacityChange,
    onPickAccent,
    radius,
    onRadiusChange,
    fontScale,
    onFontScaleChange,
    glassBlur,
    onGlassBlurChange,
    glassEffects,
    onGlassEffectsChange,
    auxRailEnabled = true,
    onAuxRailEnabledChange,
    liteMode,
    onLiteModeChange,
    pinyinSearch,
    onPinyinSearchChange,
    iconPrivacy,
    onIconPrivacyChange,
    isSiteOwner,
}: ConfigAppearanceFieldsProps) {
    // 「恢复默认外观」确认弹窗：重置涉及三枚页签的字段，先确认再动手
    const [askResetAppearance, setAskResetAppearance] = useState(false);
    // 恢复默认外观：只重置「观感」字段（主色/圆角/字号/辅助栏/壁纸/蒙版/毛玻璃/清爽模式/CSS），
    // 不碰站点标识（site.title / site.name）与功能开关（拼音搜索）。
    // 默认值与 appDefaults / uiPrefsStore 的缺省一致 —— 两处漂移时以那两处为准再回来对齐。
    const resetAppearanceDefaults = () => {
        onPickAccent("");
        onRadiusChange("soft");
        onFontScaleChange("normal");
        if (onAuxRailEnabledChange) onAuxRailEnabledChange(true);
        onGlassEffectsChange(true);
        onLiteModeChange(false);
        setTempConfigs(prev => ({
            ...prev,
            "site.backgroundImage": "",
            "site.backgroundMaskOpacity": "0.15",
            "site.glassBlur": "",
            "site.customCss": "",
        }));
        setAskResetAppearance(false);
    };

    return (
        <>
        {/* 页签吸顶头：与数据与维护、备份与恢复同款（2026-12-13 统一）。
            页签选择是持久化状态，由外壳传入 —— 这里只按值渲染并回传改动。 */}
        <WorkspaceStickyTop className='config-sticky-tabs'>
            <Tabs
                value={appearanceTab}
                onChange={(_, v: number) => setAppearanceTab(v)}
                variant='fullWidth'
                aria-label='外观与搜索分区'
                sx={workspaceTabsSx}
            >
                <Tab label='基础' sx={{ minHeight: 40 }} />
                <Tab label='视觉' sx={{ minHeight: 40 }} />
                <Tab label='搜索与高级' sx={{ minHeight: 40 }} />
            </Tabs>
        </WorkspaceStickyTop>
                    {/* 作用域说明：改完发现不对的人，多半是进错门了 —— 一句话把
                        「这里管什么 / 单个网站去哪儿改」说清楚，比让用户试错便宜 */}
                    <DialogContentText sx={{ mb: 0.75, fontSize: 13.5 }}>
                        这里改的是<strong>整个站</strong>；单个网站的名称、图标、账号密码，请点卡片右上角的齿轮。
                    </DialogContentText>
                    <DialogContentText sx={{ mb: 1.5, fontSize: 13.5, display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                        <span>带「即时生效」的开关改完立刻生效；其余为草稿，需点「保存设置」。</span>
                        <Button
                            size='small'
                            variant='text'
                            sx={{ ml: "auto", textTransform: "none" }}
                            onClick={() => setAskResetAppearance(true)}
                        >
                            重置外观
                        </Button>
                    </DialogContentText>
                    {!isSiteOwner ? (
                        // 外观现在是按账号保存的，改得动；但「改的是谁的」得说清楚，
                        // 否则会以为自己这一改整站都变了（或者反过来以为改了也白改）
                        <Alert severity='info' sx={{ mb: 1.5 }}>
                            外观按账号保存，仅影响你自己；站点所有者的设置还会作为新账号的默认外观。
                        </Alert>
                    ) : null}
                    <ConfirmDialogGate
                            open={askResetAppearance}
                            title='恢复默认外观？'
                            description='主色、圆角、字号、辅助栏、壁纸、蒙版、毛玻璃与自定义 CSS 会回到默认值；站点名称与拼音搜索不受影响。'
                            impact={{ object: "全部外观设置", undoable: false }}
                            confirmText='恢复默认'
                            busyText='恢复中…'
                            onConfirm={() => {
                                resetAppearanceDefaults();
                            }}
                            onClose={() => setAskResetAppearance(false)}
                        />

                    <Stack spacing={2.5}>
                        {/* 1. 基本信息：最常改，放最上面 */}
                        {appearanceTab === 0 && (<>
                        <Section title='基本信息' badge='保存后生效'>
                            <TwoCol>
                                <TextField
                                    margin='dense'
                                    size='small'
                                    id='site-title'
                                    name='site.title'
                                    label='网站标题 (浏览器标签)'
                                    type='text'
                                    fullWidth
                                    variant='outlined'
                                    value={tempConfigs["site.title"]}
                                    onChange={onConfigInputChange}
                                />
                                <TextField
                                    margin='dense'
                                    size='small'
                                    id='site-name'
                                    name='site.name'
                                    label='网站名称 (显示在页面中)'
                                    type='text'
                                    fullWidth
                                    variant='outlined'
                                    value={tempConfigs["site.name"]}
                                    onChange={onConfigInputChange}
                                />
                            </TwoCol>
                        </Section>

                        {/* 2. 外观：配色（随备份走）+ 圆角/字号（只存本机） */}
                        <Section
                            title='外观'
                            hint='配色随备份同步；圆角与字号只存本机。'
                        >
                            <Box>
                                <Box
                                    sx={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 1,
                                        flexWrap: "wrap",
                                    }}
                                >
                                    {PRESET_ACCENTS.map(color => {
                                        const picked =
                                            (tempConfigs["site.primaryColor"] || "").toLowerCase() ===
                                            color.toLowerCase();
                                        return (
                                            <IconButton
                                                key={color}
                                                size='small'
                                                aria-label={`使用配色 ${color}`}
                                                aria-pressed={picked}
                                                onClick={() => onPickAccent(color)}
                                                sx={{
                                                    width: 26,
                                                    height: 26,
                                                    minWidth: 26,
                                                    bgcolor: color,
                                                    border: "2px solid",
                                                    borderColor: picked ? "text.primary" : "transparent",
                                                    boxShadow: picked
                                                        ? `0 0 0 2px ${color}55`
                                                        : "var(--shadow-chip)",
                                                    "&:hover": { bgcolor: color },
                                                }}
                                            />
                                        );
                                    })}

                                    {/* 原生取色器：可任选任意颜色 */}
                                    <Box
                                        component='input'
                                        type='color'
                                        name='site.primaryColor'
                                        aria-label='自定义主色'
                                        value={
                                            /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(
                                                tempConfigs["site.primaryColor"] || ""
                                            )
                                                ? tempConfigs["site.primaryColor"]
                                                : "#1976d2"
                                        }
                                        onChange={e => onPickAccent(e.target.value)}
                                        sx={{
                                            width: 34,
                                            height: 26,
                                            p: 0,
                                            cursor: "pointer",
                                            bgcolor: "transparent",
                                            border: "1px solid",
                                            borderColor: "divider",
                                            borderRadius: 1,
                                        }}
                                    />

                                    <Button size='small' variant='text' onClick={() => onPickAccent("")}>
                                        恢复默认
                                    </Button>
                                </Box>
                                <Typography
                                    variant='caption'
                                    sx={{
                                        color: 'text.secondary',
                                        display: "block",
                                        mt: 0.5
                                    }}>
                                    留空则用默认蓝色。
                                </Typography>
                            </Box>

                            <TwoCol>
                                <Box
                                    sx={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 1,
                                        flexWrap: "wrap",
                                    }}
                                >
                                    <Typography variant='body2' sx={{ minWidth: 40 }}>
                                        圆角
                                    </Typography>
                                    <ToggleButtonGroup
                                        size='small'
                                        exclusive
                                        value={radius}
                                        onChange={(_e, value) => {
                                            if (value === "soft" || value === "standard" || value === "sharp") {
                                                onRadiusChange(value as RadiusStyle);
                                            }
                                        }}
                                        aria-label='圆角风格'
                                    >
                                        <ToggleButton value='soft' aria-label='圆润圆角'>
                                            圆润
                                        </ToggleButton>
                                        <ToggleButton value='standard' aria-label='标准圆角'>
                                            标准
                                        </ToggleButton>
                                        <ToggleButton value='sharp' aria-label='锐利圆角'>
                                            锐利
                                        </ToggleButton>
                                    </ToggleButtonGroup>
                                </Box>
                                <Box
                                    sx={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 1,
                                        flexWrap: "wrap",
                                    }}
                                >
                                    <Typography variant='body2' sx={{ minWidth: 40 }}>
                                        字号
                                    </Typography>
                                    <ToggleButtonGroup
                                        size='small'
                                        exclusive
                                        value={fontScale}
                                        onChange={(_e, value) => {
                                            if (value === "compact" || value === "normal" || value === "large") {
                                                onFontScaleChange(value as FontScale);
                                            }
                                        }}
                                        aria-label='字号档位'
                                    >
                                        <ToggleButton value='compact' aria-label='紧凑字号'>
                                            紧凑
                                        </ToggleButton>
                                        <ToggleButton value='normal' aria-label='标准字号'>
                                            标准
                                        </ToggleButton>
                                        <ToggleButton value='large' aria-label='宽松字号'>
                                            宽松
                                        </ToggleButton>
                                    </ToggleButtonGroup>
                                </Box>
                            </TwoCol>
                        </Section>

                        {onAuxRailEnabledChange && (
                            <SwitchRow
                                checked={auxRailEnabled}
                                onChange={onAuxRailEnabledChange}
                                label='显示右侧辅助栏（宽屏）'
                                ariaLabel='显示右侧辅助栏'
                                badge='即时生效'
                                caption='1480px 以上显示；关掉后卡片区更宽。'
                            />
                        )}

                        {/* 3. 背景与毛玻璃：都属于「背后的画面」，合成一组。
                            毛玻璃总开关原本在「设置」菜单里，菜单变短后移到这里和强度滑块作伴。 */}
                        </>)}
                        {appearanceTab === 1 && (<>
                        <Section title='背景与毛玻璃'>
                            {/* 内置壁纸预设：点一下即用，也可以自己在下面填图片 URL */}
                            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                                {WALLPAPER_PRESETS.map(preset => {
                                    const picked =
                                        (tempConfigs["site.backgroundImage"] || "") === preset.value;
                                    return (
                                        <Tooltip key={preset.label} title={preset.label}>
                                            <IconButton
                                                size='small'
                                                aria-label={`使用壁纸 ${preset.label}`}
                                                onClick={() =>
                                                    setTempConfigs(prev => ({
                                                        ...prev,
                                                        "site.backgroundImage": picked
                                                            ? ""
                                                            : preset.value,
                                                    }))
                                                }
                                                sx={{
                                                    width: 34,
                                                    height: 34,
                                                    background: preset.value,
                                                    border: "2px solid",
                                                    borderColor: picked
                                                        ? "text.primary"
                                                        : "transparent",
                                                    "&:hover": { background: preset.value },
                                                }}
                                            />
                                        </Tooltip>
                                    );
                                })}
                            </Box>

                            <TextField
                                margin='dense'
                                size='small'
                                id='site-background-image'
                                name='site.backgroundImage'
                                label='背景图片URL'
                                type='text'
                                fullWidth
                                variant='outlined'
                                value={tempConfigs["site.backgroundImage"]}
                                onChange={onConfigInputChange}
                                placeholder='https://example.com/background.jpg'
                                helperText='留空则不用背景图。'
                            />

                            <Box>
                                <Typography variant='body2' sx={{
                                    color: 'text.secondary'
                                }}>
                                    背景蒙版透明度:{" "}
                                    {Number(tempConfigs["site.backgroundMaskOpacity"]) || 0}
                                </Typography>
                                <Slider
                                    value={Number(tempConfigs["site.backgroundMaskOpacity"]) || 0}
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    onChange={onMaskOpacityChange}
                                    aria-label='背景蒙版透明度'
                                    valueLabelDisplay='auto'
                                    size='small'
                                />
                                <Typography variant='caption' sx={{
                                    color: 'text.secondary'
                                }}>
                                    值越大背景越清晰，文字可读性越低。
                                </Typography>
                            </Box>

                            <Box>
                                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                                    <Typography variant='body2'>毛玻璃特效</Typography>
                                    <StatusBadge>即时生效</StatusBadge>
                                    <Box sx={{ flex: 1 }} />
                                    <FormControlLabel
                                        control={
                                            <Switch
                                                checked={glassEffects}
                                                size='small'
                                                onChange={e => onGlassEffectsChange(e.target.checked)}
                                                slotProps={{ input: { "aria-label": "毛玻璃特效" } }}
                                            />
                                        }
                                        label={
                                            <Typography variant='body2'>
                                                {glassEffects ? "开" : "关"}
                                            </Typography>
                                        }
                                        sx={{ m: 0 }}
                                    />
                                </Box>
                                <Typography variant='body2' sx={{
                                    color: 'text.secondary'
                                }}>
                                    模糊半径: {glassBlur}px（0 = 完全不模糊）
                                </Typography>
                                <Slider
                                    value={glassBlur}
                                    min={0}
                                    max={24}
                                    step={1}
                                    onChange={onGlassBlurChange}
                                    aria-label='毛玻璃强度'
                                    valueLabelDisplay='auto'
                                    size='small'
                                    disabled={!glassEffects}
                                />
                                <Typography variant='caption' sx={{
                                    color: 'text.secondary'
                                }}>
                                    数值越大越朦胧，看不清内容时调小或拖到 0。关闭总开关后滑块不生效，滚动更省。
                                </Typography>
                            </Box>

                            <Box>
                                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                                    <Typography variant='body2'>清爽模式</Typography>
                                    <StatusBadge>即时生效</StatusBadge>
                                    <Box sx={{ flex: 1 }} />
                                    <FormControlLabel
                                        control={
                                            <Switch
                                                checked={liteMode}
                                                size='small'
                                                onChange={e => onLiteModeChange(e.target.checked)}
                                                slotProps={{ input: { "aria-label": "清爽模式" } }}
                                            />
                                        }
                                        label={
                                            <Typography variant='body2'>
                                                {liteMode ? "开" : "关"}
                                            </Typography>
                                        }
                                        sx={{ m: 0 }}
                                    />
                                </Box>
                                <Typography variant='caption' sx={{
                                    color: 'text.secondary'
                                }}>
                                    一并关掉毛玻璃、柔光背景与装饰动画，只留纯色底和静态卡片。
                                    老设备、省电模式或滚动发烫时开这个；开了之后上面的模糊滑块不再生效。
                                </Typography>
                            </Box>
                        </Section>

                        {/* 4. 搜索 */}
                        </>)}
                        {appearanceTab === 2 && (<>
                        <Section title='搜索' badge='即时生效'>
                            <SwitchRow
                                checked={pinyinSearch}
                                onChange={onPinyinSearchChange}
                                label='拼音搜索'
                                ariaLabel='拼音搜索'
                                caption='可用首字母搜中文站点（如「bd」→「百度」）。'
                            />
                        </Section>

                        {/* 5. 图标与缩略图（2026-12-15 从「视觉」迁到本页签：这是一组数据源 URL 模板，
                            不是视觉样式；留在视觉里会让那一页混进技术配置）。 */}
                        {/* hint 删于 2026-10-31：两个字段的 helperText 已逐字讲了
                            占位符与「留空」语义，段落级再说一遍只是多一段字
                            （见下方 {domain} 与 {url}/{domain}/{origin} 两处） */}
                        <Section title='图标与缩略图'>
                            <TwoCol>
                                <TextField
                                    margin='dense'
                                    size='small'
                                    id='site-icon-api'
                                    name='site.iconApi'
                                    label='获取图标API URL'
                                    type='text'
                                    fullWidth
                                    variant='outlined'
                                    value={tempConfigs["site.iconApi"]}
                                    onChange={onConfigInputChange}
                                    placeholder={SUGGESTED_ICON_API}
                                    helperText='域名字符串用 {domain} 占位，例：https://www.faviconextractor.com/favicon/{domain}'
                                    // 帮助文字里带长 URL，不断行会伸出输入框
                                    // （375 视口下实测溢出 16px，见 docs/dialogs-audit-2026-10-16.md）
                                    sx={{
                                        "& .MuiFormHelperText-root": {
                                            overflowWrap: "anywhere",
                                            wordBreak: "break-word",
                                        },
                                    }}
                                />
                                <TextField
                                    margin='dense'
                                    size='small'
                                    id='site-thumb-api'
                                    name='site.thumbApi'
                                    label='缩略图API URL'
                                    type='text'
                                    fullWidth
                                    variant='outlined'
                                    value={tempConfigs["site.thumbApi"] || ""}
                                    onChange={onConfigInputChange}
                                    placeholder={DEFAULT_THUMB_API}
                                    helperText='留空则不显示缩略图。占位符：{url}、{domain}、{origin}'
                                    // 同上：占位符示例里有长 token，统一断词
                                    sx={{
                                        "& .MuiFormHelperText-root": {
                                            overflowWrap: "anywhere",
                                            wordBreak: "break-word",
                                        },
                                    }}
                                />
                            </TwoCol>
                            {/* 图标隐私跟着「取图标」这件事走，所以放在这一节，
                                而不是和离线缓存混在一起：它管的是同一个外站请求 */}
                            <SwitchRow
                                checked={iconPrivacy}
                                onChange={onIconPrivacyChange}
                                label='图标隐私模式（不为取图标访问外站）'
                                ariaLabel='图标隐私模式'
                                badge='即时生效'
                                caption='改用首字母块，不为取图标访问外站；已缓存仍可用。'
                            />
                        </Section>


                        {/* 6. 自定义 CSS（A+B 方案 2026-10-31 自「高级」迁入）：
                            CSS 本质是「高级外观」，跟着外观走名正言顺。
                            hint 删于 2026-10-31：那句「直接注入页面，写错可能影响显示」
                            属于**删了会误操作**的信息，所以没删 —— 降成字段 helperText */}
                        <Section title='自定义 CSS' badge='保存后生效'>
                            <TextField
                                margin='dense'
                                size='small'
                                id='site-custom-css'
                                name='site.customCss'
                                label='自定义CSS'
                                type='text'
                                fullWidth
                                multiline
                                rows={5}
                                variant='outlined'
                                value={tempConfigs["site.customCss"]}
                                onChange={onConfigInputChange}
                                placeholder={'/* 自定义样式 */\nbody { }'}
                                helperText='直接注入页面，写错可能影响显示。'
                            />
                        </Section>
                        </>)}
                    </Stack>
        </>
    );
}
