// src/components/SiteHygieneDialog.tsx
// 站点整理台：失效链接与重复站点。
//
// 这是第二批提效的入口，只在右栏点「整理」时懒加载。活数据只有 groups /
// deadLinks / tags / starred；不新增接口：失效复检复用 probeLink + markLink，
// 删除复用 doSitesDelete（进回收站），合并只合并标签/星标，副卡进回收站。
import { useMemo, useState } from "react";
import {
    Alert,
    Box,
    Button,
    Chip,
    Dialog,
    DialogContent,
    DialogTitle,
    Tab,
    Tabs,
    Typography,
} from "@mui/material";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import type { Site } from "../API/types";
import type { GroupWithSites } from "../types";
import { markLink, markLinkAlive, normalizeKey, probeLink } from "../utils/linkHealth";
import { urlKey } from "../utils/duplicate";
import DialogCloseButton from "./DialogCloseButton";
import { dialogContentSx, dialogPaperSx, dialogTitleSx } from "./dialogShell";
import ConfirmDialogGate from "./ConfirmDialogGate";
import WorkspaceStickyTop, { workspaceTabsSx } from "./settingsWorkspace/WorkspaceStickyTop";
import { usePersistedTab } from "../hooks/usePersistedTab";
import { fmtDateTime } from "../utils/format";
import type { CronError } from "../utils/cronErrorNotice";

export type HygieneTab = "dead" | "duplicates" | "suggestions";

interface SiteWithGroup {
    site: Site;
    groupName: string;
}

function flatten(groups: GroupWithSites[]): SiteWithGroup[] {
    return groups.flatMap(group =>
        (group.sites ?? []).map(site => ({ site, groupName: group.name || "未命名分组" }))
    );
}

function DeadRow({
    item,
    onOpen,
    onRecheck,
    onAlive,
    onDelete,
}: {
    item: SiteWithGroup;
    onOpen: () => void;
    onRecheck: () => Promise<void>;
    onAlive: () => void;
    onDelete: () => void;
}) {
    const [busy, setBusy] = useState(false);
    return (
        <Box
            sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "minmax(0,1fr) auto" },
                gap: 1,
                alignItems: "center",
                py: 1.1,
                borderBottom: "1px solid var(--neutral-border)",
            }}
        >
            <Box sx={{ minWidth: 0 }}>
                <Typography variant='body2' noWrap sx={{ fontWeight: 600 }}>
                    {item.site.name || item.site.url}
                </Typography>
                <Typography variant='caption' color='text.secondary' noWrap sx={{ display: "block" }}>
                    {item.groupName} · {item.site.url}
                </Typography>
            </Box>
            <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap", justifyContent: { xs: "flex-start", sm: "flex-end" } }}>
                <Button size='small' onClick={onOpen}>打开</Button>
                <Button
                    size='small'
                    disabled={busy}
                    onClick={() => {
                        void (async () => {
                            setBusy(true);
                            try {
                                await onRecheck();
                            } finally {
                                setBusy(false);
                            }
                        })();
                    }}
                >
                    {busy ? "检测中…" : "复检"}
                </Button>
                <Button size='small' onClick={onAlive}>标可访问</Button>
                <Button size='small' color='error' onClick={onDelete}>删除</Button>
            </Box>
        </Box>
    );
}

export interface SiteHygienePanelProps {
    /** 初始页签：中心从「数据与维护 → 检测」的「站点整理」进时带 dead */
    initialTab?: HygieneTab;
    groups: GroupWithSites[];
    deadLinks: Record<string, number>;
    tags: Record<string, string[]>;
    starred: number[];
    visits: Record<string, { count: number; last: number }>;
    onOpenSite: (site: Site) => void;
    onSetDeadLinks: (next: Record<string, number>) => void;
    onDeleteSites: (ids: number[]) => Promise<void> | void;
    onStarSite: (id: number) => void;
    onTagSite: (id: number, tags: string[]) => void;
    onForgetSites: (ids: number[]) => void;
    onNotify: (text: string, level?: "success" | "error" | "info", ms?: number) => void;
    /** 立刻跑一遍失效链接检测（2026-12-16 自「数据与维护 → 检测」迁来）；force 忽略 7 天新鲜窗口 */
    onRunLinkCheck?: (force?: boolean) => Promise<void> | void;
    /** 死链巡检定时任务失败留痕 */
    linkSweepError?: CronError | null;
}

interface SiteHygieneDialogProps extends SiteHygienePanelProps {
    open: boolean;
    onClose: () => void;
}

/**
 * 站点整理面板本体（2026-12-16 P2）：从 Dialog 里拆出来，作为设置中心的内嵌面板
 * （「站点整理」左栏项 / 「数据与维护 → 检测」里的入口），不再在中心之上再套弹窗。
 * 页签用与其它中心面板同款的吸顶 Tabs。
 */
export function SiteHygienePanel({
    initialTab = "dead",
    groups,
    deadLinks,
    tags,
    starred,
    visits,
    onOpenSite,
    onSetDeadLinks,
    onDeleteSites,
    onStarSite,
    onTagSite,
    onForgetSites,
    onNotify,
    onRunLinkCheck,
    linkSweepError,
}: SiteHygienePanelProps) {
    // 页签记忆（2026-12-16）：与其它中心面板同一套 sessionStorage 键
    // （键名登记在 model.ts 的 NAV_TAB_STORAGE_KEY.hygiene）。
    const TAB_OF_INDEX: HygieneTab[] = ["dead", "duplicates", "suggestions"];
    const [tabIndex, setTabIndex] = usePersistedTab(
        "navihive:tab:hygiene",
        Math.max(0, TAB_OF_INDEX.indexOf(initialTab))
    );
    const tab: HygieneTab = TAB_OF_INDEX[tabIndex] ?? "dead";
    const selectTab = (next: HygieneTab) => {
        setTabIndex(TAB_OF_INDEX.indexOf(next));
        setPendingMerge(null);
    };
    const [pendingMerge, setPendingMerge] = useState<string | null>(null);

    // 失效链接检测运行态（自「数据与维护 → 检测」迁来）：按钮立刻变「检测中…」并禁用，
    // 防连点；「全部重新检测」是不可逆的整站请求，先确认再跑。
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

    const all = useMemo(() => flatten(groups), [groups]);
    const dead = useMemo(
        () =>
            all.filter(({ site }) => site.url && deadLinks[normalizeKey(site.url)]),
        [all, deadLinks]
    );

    const duplicateGroups = useMemo(() => {
        const map = new Map<string, SiteWithGroup[]>();
        for (const item of all) {
            const key = urlKey(item.site.url);
            if (!key) continue;
            const list = map.get(key) ?? [];
            list.push(item);
            map.set(key, list);
        }
        return [...map.entries()].filter(([, list]) => list.length > 1);
    }, [all]);

    const suggestions = useMemo(
        () =>
            all
                .map(({ site, groupName }) => {
                    const reasons: string[] = [];
                    if (!site.description?.trim()) reasons.push("缺描述");
                    if (!site.icon?.trim()) reasons.push("缺图标");
                    if (site.id == null || !visits[String(site.id)]) reasons.push("从未访问");
                    return { site, groupName, reasons };
                })
                .filter(item => item.reasons.length > 0)
                .slice(0, 200),
        [all, visits]
    );

    const recheck = async (site: Site) => {
        if (!site.url) return;
        const result = await probeLink(site.url);
        if (result === true) {
            onSetDeadLinks(markLink(site.url, true));
            onNotify("检测通过，已恢复", "success");
        } else if (result === false) {
            onSetDeadLinks(markLink(site.url, false));
            onNotify("仍然不可访问", "error");
        } else {
            onNotify("结果未知：可能是 403/429 或网络不可达，未判失效", "info");
        }
    };
    return (
        <Box>
            <WorkspaceStickyTop className='hygiene-sticky-tabs' sx={{ px: 0 }}>
                <Tabs
                    value={tab}
                    onChange={(_, next: HygieneTab) => selectTab(next)}
                    variant='fullWidth'
                    aria-label='站点整理分区'
                    sx={workspaceTabsSx}
                >
                    <Tab value='dead' label={`失效链接（${dead.length}）`} />
                    <Tab value='duplicates' label={`重复站点（${duplicateGroups.length}）`} />
                    <Tab value='suggestions' label={`整理建议（${suggestions.length}）`} />
                </Tabs>
            </WorkspaceStickyTop>
            <Box sx={{ pt: 1.5 }}>

                {tab === "dead" && (
                    <>
                        {/* 2026-12-16：失效链接检测从「数据与维护 → 检测」迁到本页签 ——
                            扫描动作与失效清单同屏，点完就能在下面看到结果。 */}
                        {onRunLinkCheck ? (
                            <Box sx={{ mb: 1.5 }}>
                                <Box
                                    sx={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 1,
                                        flexWrap: "wrap",
                                    }}
                                >
                                    <Button
                                        size='small'
                                        variant='outlined'
                                        startIcon={<LinkOffIcon fontSize='small' />}
                                        disabled={linkChecking}
                                        onClick={() => void runLinkCheckNow(false)}
                                    >
                                        {linkChecking ? "检测中…" : "检测失效链接"}
                                    </Button>
                                    <Button
                                        size='small'
                                        variant='text'
                                        disabled={linkChecking}
                                        onClick={() => setAskForceCheck(true)}
                                    >
                                        全部重新检测
                                    </Button>
                                    {lastCheckAt ? (
                                        <Typography variant='caption' color='text.secondary'>
                                            上次检测：{lastCheckAt}
                                        </Typography>
                                    ) : null}
                                </Box>
                                <Typography
                                    variant='caption'
                                    sx={{ color: "text.secondary", display: "block", mt: 0.5 }}
                                >
                                    逐个访问已收录的链接，访问不通的会标在卡片上；完成后会提示结果。
                                </Typography>
                                {/* 读屏播报：按钮变文案不一定被念到 */}
                                <Box
                                    component='span'
                                    role='status'
                                    aria-live='polite'
                                    sx={{
                                        position: "absolute",
                                        width: 1,
                                        height: 1,
                                        overflow: "hidden",
                                        clip: "rect(0 0 0 0)",
                                    }}
                                >
                                    {linkChecking ? "正在检测链接，请稍候" : ""}
                                </Box>
                                {linkSweepError ? (
                                    <Alert severity='warning' sx={{ mt: 1 }}>
                                        死链巡检未成功
                                        {linkSweepError.at
                                            ? `（${fmtDateTime(linkSweepError.at)}）`
                                            : ""}
                                        ：{linkSweepError.message}
                                    </Alert>
                                ) : null}
                            </Box>
                        ) : null}
                        <Typography variant='caption' color='text.secondary' sx={{ display: "block", mb: 1 }}>
                            只有明确 404/410 一类才会出现在这里；403/429/网络未知不会判失效。
                        </Typography>
                        {dead.length === 0 ? (
                            <Typography variant='body2' color='text.secondary' sx={{ py: 4, textAlign: "center" }}>
                                没有失效链接
                            </Typography>
                        ) : (
                            dead.map(({ site, groupName }) => (
                                <DeadRow
                                    key={`${site.id}-${site.url}`}
                                    item={{ site, groupName }}
                                    onOpen={() => onOpenSite(site)}
                                    onRecheck={() => recheck(site)}
                                    onAlive={() => {
                                        if (!site.url) return;
                                        onSetDeadLinks(markLinkAlive(site.url));
                                        onNotify("已标记为可访问", "success");
                                    }}
                                    onDelete={() => void onDeleteSites([site.id as number])}
                                />
                            ))
                        )}
                    </>
                )}

                {tab === "duplicates" && (
                    <>
                        <Typography variant='caption' color='text.secondary' sx={{ display: "block", mb: 1 }}>
                            只按「同 URL」判定；同域名不同路径不会自动合并。合并后副卡进回收站，
                            标签与星标并入主卡，站点笔记绑定不会自动迁移。
                        </Typography>
                        {duplicateGroups.length === 0 ? (
                            <Typography variant='body2' color='text.secondary' sx={{ py: 4, textAlign: "center" }}>
                                没有重复站点
                            </Typography>
                        ) : (
                            duplicateGroups.map(([key, list]) => {
                                const keep = list[0];
                                // noUncheckedIndexedAccess：空组在分组阶段已经滤掉，这里再兜一层
                                if (!keep) return null;
                                const drops = list.slice(1);
                                const mergedTags = [...new Set(list.flatMap(({ site }) => tags[String(site.id)] ?? []))];
                                const star = list.some(({ site }) => site.id != null && starred.includes(site.id));
                                return (
                                    <Box key={key} sx={{ py: 1.2, borderBottom: "1px solid var(--neutral-border)" }}>
                                        <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
                                            <Chip size='small' label={`${list.length} 张`} />
                                            <Typography variant='body2' noWrap sx={{ minWidth: 0, flex: 1 }}>
                                                {keep.site.name || keep.site.url}
                                            </Typography>
                                            {pendingMerge === key ? (
                                                <>
                                                    <Button
                                                        size='small'
                                                        color='error'
                                                        onClick={() => {
                                                            const keepId = keep.site.id as number;
                                                            const dropIds = drops.map(({ site }) => site.id as number);
                                                            if (star) onStarSite(keepId);
                                                            if (mergedTags.length > 0) onTagSite(keepId, mergedTags);
                                                            onForgetSites(dropIds);
                                                            void onDeleteSites(dropIds);
                                                            onNotify(`已合并 ${dropIds.length} 张重复卡到主卡`, "success");
                                                            setPendingMerge(null);
                                                        }}
                                                    >
                                                        确认合并
                                                    </Button>
                                                    <Button size='small' onClick={() => setPendingMerge(null)}>
                                                        取消
                                                    </Button>
                                                </>
                                            ) : (
                                                <Button size='small' onClick={() => setPendingMerge(key)}>
                                                    合并到主卡
                                                </Button>
                                            )}
                                        </Box>
                                        <Box sx={{ mt: 0.6, display: "flex", gap: 1, flexWrap: "wrap" }}>
                                            {list.map(({ site, groupName }, index) => (
                                                <Typography
                                                    key={`${site.id}-${groupName}`}
                                                    variant='caption'
                                                    color={index === 0 ? "text.primary" : "text.secondary"}
                                                    sx={{ bgcolor: "action.hover", borderRadius: 1, px: 0.8, py: 0.25 }}
                                                >
                                                    {index === 0 ? "主：" : "副："}{groupName} · {site.name || site.url}
                                                </Typography>
                                            ))}
                                        </Box>
                                    </Box>
                                );
                            })
                        )}
                    </>
                )}

                {tab === "suggestions" && (
                    <>
                        <Typography variant='caption' color='text.secondary' sx={{ display: "block", mb: 1 }}>
                            规则版整理建议：缺描述、缺图标、从未访问。不自动改动，点条目可打开站点后手动整理。
                        </Typography>
                        {suggestions.length === 0 ? (
                            <Typography variant='body2' color='text.secondary' sx={{ py: 4, textAlign: "center" }}>
                                没有需要整理的站点
                            </Typography>
                        ) : (
                            suggestions.map(({ site, groupName, reasons }) => (
                                <Box
                                    key={`${site.id}-${site.url}`}
                                    sx={{
                                        display: "flex",
                                        gap: 1,
                                        alignItems: "center",
                                        py: 1,
                                        borderBottom: "1px solid var(--neutral-border)",
                                    }}
                                >
                                    <Box sx={{ minWidth: 0, flex: 1 }}>
                                        <Typography variant='body2' noWrap sx={{ fontWeight: 600 }}>
                                            {site.name || site.url}
                                        </Typography>
                                        <Typography variant='caption' color='text.secondary' noWrap sx={{ display: "block" }}>
                                            {groupName} · {reasons.join(" / ")}
                                        </Typography>
                                    </Box>
                                    <Button size='small' onClick={() => onOpenSite(site)}>打开</Button>
                                </Box>
                            ))
                        )}
                    </>
                )}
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
        </Box>
    );
}

/** 独立的「站点整理」弹窗（保留兼容；设置中心内使用的是上面的 SiteHygienePanel） */
export default function SiteHygieneDialog({
    open,
    onClose,
    ...panel
}: SiteHygieneDialogProps) {
    return (
        <Dialog
            open={open}
            onClose={onClose}
            fullWidth
            maxWidth='md'
            slotProps={{ paper: { sx: dialogPaperSx } }}
        >
            <DialogTitle sx={dialogTitleSx}>
                站点整理
                <DialogCloseButton onClose={onClose} label='关闭站点整理' />
            </DialogTitle>
            <DialogContent sx={dialogContentSx}>
                <SiteHygienePanel {...panel} />
            </DialogContent>
        </Dialog>
    );
}
