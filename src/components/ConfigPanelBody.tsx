// src/components/ConfigPanelBody.tsx
// 「全站设置」的**业务本体**：导航中心内嵌面板（原 SettingsDialog.tsx 整体迁入）。
// 原文件叫「SettingsDialog」，但独立弹窗早已退场（外壳已整块删除），文件实际
// 只剩中心内联面板的业务体 —— 名字误导，2026-11-01 更名迁移：业务代码逐行原样
// 搬运、导出面不变（ConfigPanel / ConfigPanelProps / ConfigSection），调用方
// 只有 navigationCenter/panels/ConfigPanel.tsx（懒加载转发层）与 dialogChunks
// 的 settings 预取条目。
//
// section 必填（appearance / data），分段导航交给中心左栏 —— 这里没有页签栏、
// 不自带 Dialog 外壳。所有值都走「临时副本 + 点保存才落库」，所以组件本身不碰
// API，只负责渲染和回调；保存按钮放在内容末尾，取消 / 完成由中心统一提供。
import type { ChangeEvent } from "react";
import type { ClientErrorAlertSummary } from "../utils/clientErrorAlert";
import type { CronError } from "../utils/cronErrorNotice";
import type { NavigationClient } from "../API/client";
import type { MockNavigationClient } from "../API/mock";
import { Box, Button, DialogContent, Typography } from "@mui/material";
import { dialogContentSx } from "./dialogShell";
import { usePersistedTab } from "../hooks/usePersistedTab";
import ConfigAppearanceFields from "./configPanel/ConfigAppearanceFields";
import ConfigDataFields from "./configPanel/ConfigDataFields";
import type { FontScale, RadiusStyle } from "../context/uiPrefsStore";

interface SettingsDialogProps {
    onSave: () => void;
    /** 未保存的配置副本 */
    tempConfigs: Record<string, string>;
    setTempConfigs: React.Dispatch<React.SetStateAction<Record<string, string>>>;
    onConfigInputChange: (e: ChangeEvent<HTMLInputElement>) => void;
    /** 背景蒙版透明度滑块（直接接 MUI Slider 的 onChange 签名） */
    onMaskOpacityChange: (event: Event, value: number | number[]) => void;
    /** 选主色：同时写入临时配置和实时预览 */
    onPickAccent: (color: string) => void;
    radius: RadiusStyle;
    onRadiusChange: (value: RadiusStyle) => void;
    fontScale: FontScale;
    onFontScaleChange: (value: FontScale) => void;
    glassBlur: number;
    onGlassBlurChange: (event: Event, value: number | number[]) => void;
    /** 毛玻璃总开关（本机偏好）：关掉后模糊滑块不再有任何效果，界面得说明清楚 */
    glassEffects: boolean;
    onGlassEffectsChange: (enabled: boolean) => void;
    offlineFull: boolean;
    onOfflineFullChange: (enabled: boolean) => void;
    /** 清爽模式（本机偏好）：一并关掉毛玻璃、柔光背景、装饰动画，低性能设备更省 */
    liteMode: boolean;
    onLiteModeChange: (enabled: boolean) => void;
    /** 图标隐私模式（本机偏好）：打开后不再为取图标请求任何第三方 */
    iconPrivacy: boolean;
    onIconPrivacyChange: (enabled: boolean) => void;
    /** 宽屏右侧辅助栏开关（本机偏好） */
    auxRailEnabled?: boolean;
    onAuxRailEnabledChange?: (enabled: boolean) => void;
    /** 打开站点整理台（失效 / 重复 / 建议）；不传就不显示入口 */
    onOpenHygiene?: (tab: "dead" | "duplicates" | "suggestions") => void;
    /** 正在保存：按钮禁用 + 文案变化，避免连点重复提交 */
    saving?: boolean;
    /** 拼音搜索（本机偏好，打开即生效，不需要点保存） */
    pinyinSearch: boolean;
    onPinyinSearchChange: (enabled: boolean) => void;
    /** 失效检测结果同步到服务端（打开即生效，不需要点保存） */
    syncHealth: boolean;
    onSyncHealthChange: (enabled: boolean) => void;
    /**
     * 本机偏好同步到服务端（同上）。
     * 一个开关管四样：星标 / 标签 / 访问统计 / 分组折叠 —— 它们同属「只存本机、
     * 清缓存就没了」的那类数据，拆成四个开关只会让人看不懂该开哪一个。
     */
    syncPrefs: boolean;
    onSyncPrefsChange: (enabled: boolean) => void;
    /**
     * 立刻跑一遍失效链接检测。
     *
     * 原先是「设置」里的一个菜单项，但它要跟上面那个「失效检测结果」开关一起看才说得通
     * （开关管的是结果要不要同步，这个按钮管的是结果从哪来），所以挪到同一节里。
     * 不传就不显示这一行。
     *
     * 参数 force = 忽略「7 天内检测过」的新鲜窗口，全部重探（假失效纠偏用）。
     */
    onRunLinkCheck?: (force?: boolean) => Promise<void> | void;
    /**
     * 前端错误提醒摘要（owner 才有值）。
     * 最近 24 小时里同一指纹反复出现时，在「维护」节挂一行警告 —— 这条通道是为
     * 「线上已经在刷错、但没人主动翻审计日志」准备的（39.2.0 那批 GA 噪音刷了一周）。
     */
    clientErrorAlert?: ClientErrorAlertSummary | null;
    /** 后端客户端（面板自己拉「前端错误提醒」用；不传就不提醒） */
    api?: NavigationClient | MockNavigationClient;
    /**
     * 当前身份是不是站点所有者。
     *
     * 标题 / 主题 / 背景这些外观是**按账号保存**的：所有者那一份写在全站 configs，
     * 同时是「未登录时的登录页外观」和「新账号的初始外观」；其它账号改的是自己那份，
     * 既改不到别人的，也不会因为自己没配过而看到一片空白（没配就跟着站点所有者走）。
     * 不传默认 true（未启用登录的单账号部署没有「别人」可言）。
     */
    isSiteOwner?: boolean;
}

/** 两个摊平后的左栏面板各自管哪一段（B1，2026-10-31；A+B 后「高级」已拆散删除）。 */
export type ConfigSection = "appearance" | "data";

/** 导航中心嵌入版配置面板 Props：在 SettingsDialogProps 基础上要求明确指定 section。 */
export interface ConfigPanelProps extends SettingsDialogProps {
    /**
     * 渲染哪一段（必填）：中心左栏的 config-appearance / config-data 各传各的。
     * 两段共用同一份草稿（tempConfigs 在 App），切面板不丢改动。
     * 独立弹窗模式已删除 —— 不传 section 时「按页签推导」的兜底一并去掉。
     */
    section: ConfigSection;
    /**
     * 「数据与维护」段末尾的附加内容（回收站 / 保留策略）。
     * 插在保存条**之前** —— 这些字段属于同一份 tempConfigs 草稿，必须共用
     * 页面底部的「保存设置」，不能再让它们落在没有提交入口的屏里。
     */
    dataSections?: {
        recycle?: React.ReactNode;
        retention?: React.ReactNode;
    };
    /** 死链巡检 cron 失败留痕（navCenterDialogProps 挑出来传；显示在「检测」页） */
    linkSweepError?: CronError | null;
}

export function ConfigPanel({
    onSave,
    dataSections,
    linkSweepError,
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
    offlineFull,
    onOfflineFullChange,
    iconPrivacy,
    onIconPrivacyChange,
    auxRailEnabled = true,
    onAuxRailEnabledChange,
    onOpenHygiene,
    liteMode,
    onLiteModeChange,
    saving = false,
    pinyinSearch,
    onPinyinSearchChange,
    syncHealth,
    onSyncHealthChange,
    syncPrefs,
    onSyncPrefsChange,
    onRunLinkCheck,
    clientErrorAlert,
    isSiteOwner = true,
    section,
}: ConfigPanelProps) {
    // 外观与搜索拆成「基础 / 视觉 / 搜索与高级」三页签；数据与维护拆成
    // 「清理 / 检测 / 离线同步」三页签（2026-12-13 方案A；2026-12-15 改名）。
    // 页签选择走 usePersistedTab：本次会话内记住停在哪一页签，切面板再回来不归零；
    // 左栏搜索直达页签也是写同一组键（model.ts 的 NAV_TAB_STORAGE_KEY）。
    const [appearanceTab, setAppearanceTab] = usePersistedTab("navihive:tab:config-appearance");
    const [dataTab, setDataTab] = usePersistedTab("navihive:tab:config-data");

    // 表单内容：section 决定渲染哪一段。分段导航由中心左栏负责 ——
    // 这里不再有页签栏，也不再有「不传 section 时按 tab 推导」的兜底。
    // DialogContent 作为独立 MUI 组件，不依赖 Dialog 父级也能正常渲染。
    const content = (
        <>
                <DialogContent
                    sx={{
                        ...dialogContentSx,
                        px: 3,
                        pt: 1,
                        pb: 2,
                        flex: 1,
                        minHeight: 0,
                        // 说明文字统一收紧：默认 helperText 的行高和上间距太占地方
                        // （断词那两行从外壳继承，长 URL / 长 token 不会撑破框）
                        "& .MuiFormHelperText-root": {
                            overflowWrap: "anywhere",
                            wordBreak: "break-word",
                            mt: 0.5,
                            fontSize: 11.5,
                            lineHeight: 1.5,
                        },
                        // 滑块默认上下各留一段内边距，压掉一半换密度
                        "& .MuiSlider-root": { py: 0.75 },
                    }}
                >
                    {/* 顶部说明与身份提示只在第一段（外观与搜索）出现 ——
                        两段共用同一份说明，跟着每段跑只会变成重复。 */}
            {section === "appearance" ? (
                <ConfigAppearanceFields
                    appearanceTab={appearanceTab}
                    setAppearanceTab={setAppearanceTab}
                    tempConfigs={tempConfigs}
                    setTempConfigs={setTempConfigs}
                    onConfigInputChange={onConfigInputChange}
                    onMaskOpacityChange={onMaskOpacityChange}
                    onPickAccent={onPickAccent}
                    radius={radius}
                    onRadiusChange={onRadiusChange}
                    fontScale={fontScale}
                    onFontScaleChange={onFontScaleChange}
                    glassBlur={glassBlur}
                    onGlassBlurChange={onGlassBlurChange}
                    glassEffects={glassEffects}
                    onGlassEffectsChange={onGlassEffectsChange}
                    auxRailEnabled={auxRailEnabled}
                    onAuxRailEnabledChange={onAuxRailEnabledChange}
                    liteMode={liteMode}
                    onLiteModeChange={onLiteModeChange}
                    pinyinSearch={pinyinSearch}
                    onPinyinSearchChange={onPinyinSearchChange}
                    iconPrivacy={iconPrivacy}
                    onIconPrivacyChange={onIconPrivacyChange}
                    isSiteOwner={isSiteOwner}
                />
            ) : (
                <ConfigDataFields
                    dataTab={dataTab}
                    setDataTab={setDataTab}
                    offlineFull={offlineFull}
                    onOfflineFullChange={onOfflineFullChange}
                    syncHealth={syncHealth}
                    onSyncHealthChange={onSyncHealthChange}
                    syncPrefs={syncPrefs}
                    onSyncPrefsChange={onSyncPrefsChange}
                    onRunLinkCheck={onRunLinkCheck}
                    onOpenHygiene={onOpenHygiene}
                    clientErrorAlert={clientErrorAlert}
                    dataSections={dataSections}
                    linkSweepError={linkSweepError}
                />
            )}
                </DialogContent>

                {/* 内容末尾放一个右对齐的保存按钮 —— 取消 / 完成由中心统一提供，
                    这里不再渲染独立 DialogActions。
                    2026-12-16 P1：保存条常驻（不随页签显隐）——切页签时底部高度不跳。
                    数据与维护的「检测 / 离线同步」两页全是即时生效，没有草稿可存：
                    按钮保留位置但禁用，并在左侧说明原因，不再整条消失。 */}
                <Box
                    sx={{
                        display: "flex",
                        justifyContent: "flex-end",
                        alignItems: "center",
                        gap: 1,
                        pt: 2,
                        minHeight: 40,
                    }}
                >
                    {section === "data" && dataTab !== 0 ? (
                        <Typography variant='caption' sx={{ color: "text.secondary", mr: "auto" }}>
                            本页设置即时生效，无需保存
                        </Typography>
                    ) : null}
                    <Button
                        onClick={onSave}
                        variant='contained'
                        color='primary'
                        disabled={saving || (section === "data" && dataTab !== 0)}
                    >
                        {saving ? "保存中…" : "保存设置"}
                    </Button>
                </Box>
        </>
    );

    // 由导航中心负责 Dialog 外壳（标题栏 / 关闭），这里只输出内容体。
    return content;
}

