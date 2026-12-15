// src/components/configPanel/ConfigDataFields.tsx
// 「数据与维护」面板的业务体（2026-12-13 从 ConfigPanelBody 拆出，动机见外观组件头注释）。
//
// 三页签：清理（回收站 + 数据保留）/ 检测（失效链接检测 + 版本升级）/ 离线同步。
// 页签选择（dataTab）由 ConfigPanelBody 持有并传入：保存按钮只在该有草稿的
// 「清理」页签出现，这个显隐判断在外壳做 —— 状态必须住在外壳。
// 链接检测的运行态（busy / 上次检测时间）只属于本屏，就放在这儿。
//
// ⚠️ 只被 ConfigPanelBody（懒加载块）静态引入：同块打包，不进首屏入口图。
import { useState } from "react";
import { Alert, Box, Button, Stack, Tab, Tabs, Typography } from "@mui/material";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import type { ReactNode } from "react";
import ConfirmDialogGate from "../ConfirmDialogGate";
import WorkspaceStickyTop, { workspaceTabsSx } from "../settingsWorkspace/WorkspaceStickyTop";
import { Section, SwitchRow } from "../dialogSection";
import VersionUpgradeSection from "../VersionUpgradeSection";
import type { ClientErrorAlertSummary } from "../../utils/clientErrorAlert";
import type { CronError } from "../../utils/cronErrorNotice";
import { fmtDateTime } from "../../utils/format";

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
    /** 立刻跑一遍失效链接检测；force = 忽略 7 天新鲜窗口全部重探。不传就不显示检测节 */
    onRunLinkCheck?: (force?: boolean) => Promise<void> | void;
    /** 打开站点整理台（失效 / 重复 / 建议）；不传就不显示入口 */
    onOpenHygiene?: (tab: "dead" | "duplicates" | "suggestions") => void;
    /** 前端错误提醒摘要（owner 才有值） */
    clientErrorAlert?: ClientErrorAlertSummary | null;
    /** 死链巡检定时任务失败留痕（属于「检测」，不属于备份） */
    linkSweepError?: CronError | null;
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
    onRunLinkCheck,
    onOpenHygiene,
    clientErrorAlert,
    dataSections,
    linkSweepError,
}: ConfigDataFieldsProps) {
    // 链接检测的运行态：按钮要能立刻变成「检测中…」并禁用，避免连点；
    // 全部重测是不可逆的整站请求，先确认再跑。
    const [linkChecking, setLinkChecking] = useState(false);
    const [askForceCheck, setAskForceCheck] = useState(false);
    const [lastCheckAt, setLastCheckAt] = useState(() => {
        try {
            return localStorage.getItem("navihive:lastLinkCheckAt") || "";
        } catch {
            return "";
        }
    });
    const runLinkCheckNow = async (force: boolean) => {
        if (!onRunLinkCheck || linkChecking) return;
        setLinkChecking(true);
        try {
            await onRunLinkCheck(force);
            const stamp = new Date().toLocaleString("zh-CN", {
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
            });
            setLastCheckAt(stamp);
            try {
                localStorage.setItem("navihive:lastLinkCheckAt", stamp);
            } catch {
                /* 隐私模式：只在本次会话显示 */
            }
        } finally {
            setLinkChecking(false);
        }
    };

    return (
        <>
                    <Stack spacing={2.5}>
                        {/* 2026-12-13 方案A（用户定）：全部内容归入三页签，页签外不再挂
                            常显块 —— 「清理」= 回收站 + 数据保留（共用底部保存的草稿）；
                            「检测」= 失效链接检测 + 版本升级（都是点一下跑检查）；
                            「离线同步」= 三个即时生效开关。即时生效看开关上的徽标、
                            草稿语义看保留字段的 helperText，不再另写说明行。 */}
                        <WorkspaceStickyTop className='config-sticky-tabs' sx={{ px: 0 }}>
                            <Tabs
                                value={dataTab}
                                onChange={(_, v: number) => setDataTab(v)}
                                variant='fullWidth'
                                aria-label='数据与维护分区'
                                sx={workspaceTabsSx}
                            >
                                <Tab label='清理' />
                                <Tab label='检测' />
                                <Tab label='离线同步' />
                            </Tabs>
                        </WorkspaceStickyTop>

                        {/* 页签1 清理：回收站 + 数据保留。保留天数管的就是回收站/审计的
                            清理节奏，两者同屏才讲得通；字段是草稿，共用底部「保存设置」。 */}
                        <Box sx={{ display: dataTab === 0 ? "block" : "none" }}>
                            {dataSections?.recycle}
                            {dataSections?.retention}
                        </Box>

                        {/* 页签2 检测：这里是「点一下就干活」的动作，不是开关。
                            版本升级同样是检查动作（自包含组件，不碰本站 API）。 */}
                        <Box sx={{ display: dataTab === 1 ? "block" : "none" }}>
                        {onRunLinkCheck && (
                            <Section id='cfg-maintenance' title='失效链接检测' hint='按需执行的检查动作，不会自动跑。'>
                                <Box>
                                    {lastCheckAt ? (
                                        <Typography variant='caption' color='text.secondary' sx={{ display: "block", mb: 0.75 }}>
                                            上次检测：{lastCheckAt}
                                        </Typography>
                                    ) : null}
                                    <Button
                                        size='small'
                                        variant='outlined'
                                        startIcon={<LinkOffIcon fontSize='small' />}
                                        disabled={linkChecking}
                                        onClick={() => void runLinkCheckNow(false)}
                                    >
                                        {linkChecking ? "检测中…" : "检测失效链接"}
                                    </Button>
                                    {/* 2026-12-15 方案A（用户定）：主操作单独一行，次级动作并排摆在第二行，
                                        不再三颗挤一行。「全部重新检测」的 7 天范围说明已在确认弹窗里，
                                        按钮下的小字只留一句最短的用途解释。 */}
                                    <Box
                                        sx={{
                                            display: "flex",
                                            alignItems: "center",
                                            flexWrap: "wrap",
                                            gap: 0.5,
                                            mt: 0.5,
                                        }}
                                    >
                                        {/* 强制重探：只走 force 分支，白名单仍然豁免（人工纠偏不该被推翻）。
                                            整站重探可能几分钟，先确认再跑。 */}
                                        <Button
                                            size='small'
                                            variant='text'
                                            disabled={linkChecking}
                                            onClick={() => setAskForceCheck(true)}
                                        >
                                            全部重新检测
                                        </Button>
                                        {onOpenHygiene && (
                                            <>
                                                <Typography
                                                    component='span'
                                                    aria-hidden='true'
                                                    sx={{ color: "text.disabled", fontSize: 12 }}
                                                >
                                                    ·
                                                </Typography>
                                                <Button
                                                    size='small'
                                                    variant='text'
                                                    disabled={linkChecking}
                                                    onClick={() => onOpenHygiene("dead")}
                                                >
                                                    站点整理
                                                </Button>
                                            </>
                                        )}
                                    </Box>
                                    <Typography
                                        variant='caption'
                                        sx={{
                                            color: 'text.secondary',
                                            display: "block",
                                            mt: 0.5
                                        }}>
                                        逐个访问已收录的链接，访问不通的会标在卡片上；完成后会提示结果。
                                    </Typography>
                                    {/* 读屏播报：按钮变文案不一定被念到 */}
                                    <Box component='span' role='status' aria-live='polite' sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
                                        {linkChecking ? "正在检测链接，请稍候" : ""}
                                    </Box>
                                    {linkSweepError ? (
                                        <Alert severity='warning' sx={{ mt: 1 }}>
                                            死链巡检未成功
                                            {linkSweepError.at ? `（${fmtDateTime(linkSweepError.at)}）` : ""}
                                            ：{linkSweepError.message}
                                        </Alert>
                                    ) : null}
                                    {clientErrorAlert?.shouldAlert && (
                                        <Alert severity='warning' sx={{ mt: 1 }}>
                                            最近 24 小时同一类前端错误最多重复了{" "}
                                            {clientErrorAlert.worstCount} 次
                                            {clientErrorAlert.worstMessage
                                                ? `：${clientErrorAlert.worstMessage}`
                                                : ""}
                                            。来源见「查看统计 → 审计日志 → 前端错误」。
                                        </Alert>
                                    )}
                                </Box>
                            </Section>
                        )}
                        <VersionUpgradeSection />
                        </Box>

                        <ConfirmDialogGate
                            open={askForceCheck}
                            title='全部重新检测？'
                            description='会重新探测所有链接，包括最近 7 天已经查过的。站点多时可能需要几分钟，期间可以继续用其他页面。'
                            impact={{ object: "全部链接", undoable: true }}
                            confirmText='开始重测'
                            busyText='检测中…'
                            onConfirm={async () => {
                                setAskForceCheck(false);
                                await runLinkCheckNow(true);
                            }}
                            onClose={() => setAskForceCheck(false)}
                        />

                        {/* 页签3 离线同步：三个开关都是即时生效，改完立即落库。
                            （图标隐私已挪进「图标与缩略图」，它管的是同一件事。） */}
                        <Box sx={{ display: dataTab === 2 ? "block" : "none" }}>
                            <Section title='离线与缓存'>
                                <SwitchRow
                                    checked={offlineFull}
                                    onChange={onOfflineFullChange}
                                    label='离线增强（预下载全部功能）'
                                    ariaLabel='离线增强'
                                    badge='即时生效'
                                    caption='预下载全部功能，断网也能打开（多下载约几百 KB）。'
                                />
                            </Section>
                            <Section title='数据同步'>
                                <SwitchRow
                                    checked={syncHealth}
                                    onChange={onSyncHealthChange}
                                    label='失效检测结果'
                                    ariaLabel='同步失效检测结果'
                                    badge='即时生效'
                                    caption='同步失效链接白名单，换设备不用重测；关着只存本机。'
                                />
                                <SwitchRow
                                    checked={syncPrefs}
                                    onChange={onSyncPrefsChange}
                                    label='星标、标签与访问记录'
                                    ariaLabel='同步星标、标签与访问记录'
                                    badge='即时生效'
                                    caption='开启后跨设备同步（星标/标签取并集，访问数取最大）；关着只存本机。'
                                />
                            </Section>
                        </Box>
                    </Stack>
        </>
    );
}
