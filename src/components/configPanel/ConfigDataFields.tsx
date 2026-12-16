// src/components/configPanel/ConfigDataFields.tsx
// 「数据与维护」面板的业务体（2026-12-13 从 ConfigPanelBody 拆出，动机见外观组件头注释）。
//
// 三页签：清理（回收站 + 数据保留）/ 升级（版本与升级）/ 离线同步。
// 2026-12-16：原「检测」页的失效链接检测迁到「站点整理」面板（扫描动作与失效清单同屏），
// 本页签只剩版本与升级，因此改名「升级」；前端错误提醒（clientErrorAlert）仍挂在本页。
// 页签选择（dataTab）由 ConfigPanelBody 持有并传入。
//
// ⚠️ 只被 ConfigPanelBody（懒加载块）静态引入：同块打包，不进首屏入口图。
import { Alert, Box, Stack, Tab, Tabs } from "@mui/material";
import type { ReactNode } from "react";
import WorkspaceStickyTop, { workspaceTabsSx } from "../settingsWorkspace/WorkspaceStickyTop";
import { Section, SwitchRow } from "../dialogSection";
import VersionUpgradeSection from "../VersionUpgradeSection";
import type { ClientErrorAlertSummary } from "../../utils/clientErrorAlert";

export interface ConfigDataFieldsProps {
    /** 页签选择（持久化）：状态在外壳，这里只按值渲染 + 回传改动 */
    dataTab: number;
    setDataTab: (tab: number) => void;
    offlineFull: boolean;
    onOfflineFullChange: (value: boolean) => void;
    syncHealth: boolean;
    onSyncHealthChange: (value: boolean) => void;
    syncPrefs: boolean;
    onSyncPrefsChange: (value: boolean) => void;
    /** 前端错误提醒摘要（owner 才有值） */
    clientErrorAlert?: ClientErrorAlertSummary | null;
    /** 「清理」页签的内容（回收站 / 保留策略），由中心传入 */
    dataSections?: {
        recycle?: ReactNode;
        retention?: ReactNode;
    };
}

export default function ConfigDataFields({
    dataTab,
    setDataTab,
    offlineFull,
    onOfflineFullChange,
    syncHealth,
    onSyncHealthChange,
    syncPrefs,
    onSyncPrefsChange,
    clientErrorAlert,
    dataSections,
}: ConfigDataFieldsProps) {
    return (
        <>
                    <Stack spacing={2.5}>
                        {/* 2026-12-13 方案A（用户定）：全部内容归入三页签 ——
                            「清理」= 回收站 + 数据保留（共用底部保存的草稿）；
                            「升级」= 版本与升级（2026-12-16 前叫「检测」，失效链接检测已迁
                            「站点整理」面板）；
                            「离线同步」= 两个节标题带「即时生效」徽标 + 三个即时开关。 */}
                        <WorkspaceStickyTop className='config-sticky-tabs' sx={{ px: 0 }}>
                            <Tabs
                                value={dataTab}
                                onChange={(_, v: number) => setDataTab(v)}
                                variant='fullWidth'
                                aria-label='数据与维护分区'
                                sx={workspaceTabsSx}
                            >
                                <Tab label='清理' />
                                <Tab label='升级' />
                                <Tab label='离线同步' />
                            </Tabs>
                        </WorkspaceStickyTop>

                        {/* 页签1 清理：回收站 + 数据保留。保留天数管的就是回收站/审计的
                            清理节奏，两者同屏才讲得通；字段是草稿，共用底部「保存设置」。 */}
                        <Box sx={{ display: dataTab === 0 ? "block" : "none" }}>
                            {dataSections?.recycle}
                            {dataSections?.retention}
                        </Box>

                        {/* 页签2 升级：版本与升级（自包含组件，不碰本站 API）。
                            失效链接检测已迁「站点整理」面板（检测动作与失效清单同屏）。 */}
                        <Box sx={{ display: dataTab === 1 ? "block" : "none" }}>
                            {clientErrorAlert?.shouldAlert && (
                                <Alert severity='warning' sx={{ mb: 1.5 }}>
                                    最近 24 小时同一类前端错误最多重复了{" "}
                                    {clientErrorAlert.worstCount} 次
                                    {clientErrorAlert.worstMessage
                                        ? `：${clientErrorAlert.worstMessage}`
                                        : ""}
                                    。来源见「查看统计 → 审计日志 → 前端错误」。
                                </Alert>
                            )}
                            <VersionUpgradeSection />
                        </Box>

                        {/* 页签3 离线同步：两个节标题带「即时生效」徽标，开关改完立即落库。 */}
                        <Box sx={{ display: dataTab === 2 ? "block" : "none" }}>
                            <Section title='离线与缓存' badge='即时生效'>
                                <SwitchRow
                                    checked={offlineFull}
                                    onChange={onOfflineFullChange}
                                    label='离线增强（预下载全部功能）'
                                    ariaLabel='离线增强'
                                    caption='预下载全部功能，断网也能打开（约几百 KB）。'
                                />
                            </Section>
                            <Section title='数据同步' badge='即时生效'>
                                <SwitchRow
                                    checked={syncHealth}
                                    onChange={onSyncHealthChange}
                                    label='失效检测结果'
                                    ariaLabel='同步失效检测结果'
                                    caption='同步失效白名单，换设备不用重测；关着只存本机。'
                                />
                                <SwitchRow
                                    checked={syncPrefs}
                                    onChange={onSyncPrefsChange}
                                    label='星标、标签与访问记录'
                                    ariaLabel='同步星标、标签与访问记录'
                                    caption='跨设备同步星标/标签/访问数；关着只存本机。'
                                />
                            </Section>
                        </Box>
                    </Stack>
        </>
    );
}
