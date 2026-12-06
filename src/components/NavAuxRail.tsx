// src/components/NavAuxRail.tsx
// 方案 D：宽屏（≥1480）主内容右侧的辅助栏。
//
// 为什么需要它：主容器放宽到 1680 后，如果只把卡片拉宽，每张卡会变成 300px+ 的大空块。
// 右栏用「概览 / 标签 / 最近访问」填掉这 280px，主内容维持 1200 的阅读宽度。
//
// 只在 ≥1480 挂载（App 里用 useMediaQuery 控制），并且是 lazy chunk：
// 它不属于首屏必需内容，不能为首屏预算增加字节。
import { Box, Button, Chip, Divider, IconButton, Tooltip, Typography } from "@mui/material";
import { useMemo, useState } from "react";
import StickyNote2Icon from "@mui/icons-material/StickyNote2";
import DeleteSweepIcon from "@mui/icons-material/DeleteSweep";
import type { Site } from "../API/types";
import type { GroupWithSites } from "../types";
import type { VisitStat } from "../context/uiPrefsStore";
import { useSiteIcon } from "../hooks/useSiteIcon";
import { urlKey } from "../utils/duplicate";
import { getDomainFromUrl } from "../utils/iconApi";

export interface NavAuxRailProps {
    groupCount: number;
    siteCount: number;
    deadCount: number;
    /** 全部用过的标签名（TagBar 同源） */
    tags: string[];
    /** 标签 → 站点数；缺失按 0 显示 */
    tagCounts: Record<string, number>;
    activeTags: string[];
    onToggleTag: (tag: string) => void;
    /** 打开标签管理（与 TagBar 的入口同一个回调） */
    onManageTags?: () => void;
    /** 最近访问前几条（App 传 favoritesGroup.sites.slice(0, 5)） */
    recentSites: Array<Pick<Site, "id" | "name" | "url" | "icon">>;
    onOpenSite: (site: Pick<Site, "id" | "name" | "url">) => void;
    /** 图标 API 模板（与卡片同一份配置） */
    iconApi: string;
    /** 隐私模式：不请求任何图标源，直接首字母 */
    iconPrivacy: boolean;
    /** 笔记总条数（0 时仍保留打开入口） */
    notesCount: number;
    /** 打开记事本 */
    onOpenNotes: () => void;
    /** 全部站点（用于算重复/整理建议数量）；只在懒块里用 */
    groups?: GroupWithSites[];
    /** 访问统计（从未访问建议） */
    visits?: Record<string, VisitStat>;
    /** 清空最近访问（本机记录） */
    onClearRecent?: () => void;
    /** 打开站点整理台：失效链接 / 重复站点 */
    onOpenHygiene?: (tab: "dead" | "duplicates" | "suggestions") => void;
}

const railCardSx = {
    border: "1px solid",
    borderColor: "divider",
    borderRadius: 2,
    bgcolor: "background.paper",
    p: 2,
} as const;

function Stat({ label, value, danger = false }: { label: string; value: number; danger?: boolean }) {
    return (
        <Box
            sx={{
                minWidth: 0,
                px: 1,
                py: 0.75,
                borderRadius: 1.25,
                bgcolor: "action.hover",
            }}
        >
            <Typography
                component='div'
                sx={{
                    fontSize: 20,
                    lineHeight: 1.1,
                    fontWeight: 600,
                    fontVariantNumeric: "tabular-nums",
                    color: danger ? "error.main" : "text.primary",
                }}
            >
                {value}
            </Typography>
            <Typography
                component='div'
                noWrap
                sx={{ mt: 0.25, fontSize: 11.5, lineHeight: 1.2, color: "text.secondary" }}
            >
                {label}
            </Typography>
        </Box>
    );
}

function RecentSiteRow({
    site,
    iconApi,
    iconPrivacy,
    onOpenSite,
}: {
    site: Pick<Site, "id" | "name" | "url" | "icon">;
    iconApi: string;
    iconPrivacy: boolean;
    onOpenSite: (site: Pick<Site, "id" | "name" | "url">) => void;
}) {
    // 与站点卡片同一套候选源 / 失败缓存 / 隐私开关；这里只负责 24px 的展示位。
    const { currentIcon, iconError, iconObjectUrl, iconWaiting, handleIconError, handleImageLoad } =
        useSiteIcon({ icon: site.icon, url: site.url, iconApi, privacy: iconPrivacy });
    const src = iconObjectUrl ?? currentIcon;
    const showIcon = Boolean(src) && !iconError;
    const host = getDomainFromUrl(site.url);

    return (
        <Box
            component='a'
            href={site.url}
            target='_blank'
            rel='noopener noreferrer'
            onClick={event => {
                event.preventDefault();
                onOpenSite(site);
            }}
            sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                py: 0.75,
                px: 0.5,
                mx: -0.5,
                borderRadius: 1,
                color: "text.primary",
                textDecoration: "none",
                "&:hover": { bgcolor: "action.hover" },
            }}
        >
            <Box
                aria-hidden={showIcon ? undefined : "true"}
                sx={{
                    width: 24,
                    height: 24,
                    flex: "0 0 24px",
                    borderRadius: 1,
                    bgcolor: "action.hover",
                    display: "grid",
                    placeItems: "center",
                    fontSize: 12,
                    fontWeight: 500,
                    overflow: "hidden",
                }}
            >
                {showIcon ? (
                    <Box
                        component='img'
                        src={iconWaiting ? "" : src}
                        alt=''
                        onError={handleIconError}
                        onLoad={handleImageLoad}
                        sx={{ width: 18, height: 18, objectFit: "contain" }}
                    />
                ) : (
                    site.name.slice(0, 1).toUpperCase()
                )}
            </Box>
            <Box sx={{ minWidth: 0, flex: "1 1 auto" }}>
                <Typography variant='body2' noWrap sx={{ lineHeight: 1.25 }}>
                    {site.name}
                </Typography>
                {host ? (
                    <Typography
                        component='div'
                        noWrap
                        sx={{ fontSize: 11, lineHeight: 1.2, color: "text.secondary" }}
                    >
                        {host}
                    </Typography>
                ) : null}
            </Box>
            <Box
                component='span'
                aria-hidden='true'
                className='nav-aux-arrow'
                sx={{
                    flex: "0 0 auto",
                    color: "text.secondary",
                    fontSize: 13,
                    opacity: 0,
                    transition: "opacity .16s ease",
                    "a:hover &": { opacity: 1 },
                }}
            >
                ↗
            </Box>
        </Box>
    );
}

export default function NavAuxRail({
    groupCount,
    siteCount,
    deadCount,
    tags,
    tagCounts,
    activeTags,
    onToggleTag,
    onManageTags,
    recentSites,
    onOpenSite,
    iconApi,
    iconPrivacy,
    notesCount,
    onOpenNotes,
    groups = [],
    visits = {},
    onClearRecent,
    onOpenHygiene,
}: NavAuxRailProps) {
    const [showAllRecent, setShowAllRecent] = useState(false);
    const visibleRecent = showAllRecent ? recentSites : recentSites.slice(0, 5);

    const duplicateCount = useMemo(() => {
        const map = new Map<string, number>();
        for (const group of groups) {
            for (const site of group.sites ?? []) {
                const key = urlKey(site.url);
                if (key) map.set(key, (map.get(key) ?? 0) + 1);
            }
        }
        return [...map.values()].filter(count => count > 1).length;
    }, [groups]);

    const suggestionCount = useMemo(() => {
        let count = 0;
        for (const group of groups) {
            for (const site of group.sites ?? []) {
                const noDescription = !site.description?.trim();
                const noIcon = !site.icon?.trim();
                const neverVisited = site.id == null || !visits[String(site.id)];
                if (noDescription || noIcon || neverVisited) count += 1;
            }
        }
        return count;
    }, [groups, visits]);

    const hygieneTotal = deadCount + duplicateCount + suggestionCount;
    return (
        <Box
            component='aside'
            aria-label='辅助信息'
            data-testid='nav-aux-rail'
            className='nav-aux-rail'
            sx={{
                display: "none",
                "@media (min-width:1480px)": { display: "block" },
                flex: "0 0 208px",
                width: 208,
                position: "sticky",
                top: 24,
                // 右区（栏 + 右侧留白）整体压窄的 margin-right 在 index.css：
                // 这里是响应式对象会被 MUI 连同 display 媒体查询一起吞掉。
            }}
        >
            <Box sx={railCardSx}>
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 0.5 }}>
                    <Typography variant='subtitle2' component='h2'>
                        概览
                    </Typography>
                    <Button
                        size='small'
                        onClick={onOpenNotes}
                        startIcon={<StickyNote2Icon sx={{ fontSize: 16 }} />}
                        aria-label={`打开记事本${notesCount > 0 ? `（${notesCount} 条）` : ""}`}
                        sx={{ minWidth: 0, px: 0.75, py: 0.25, fontSize: 11.5, borderRadius: 999 }}
                    >
                        记事本{notesCount > 0 ? ` ${notesCount}` : ""}
                    </Button>
                </Box>
                <Box
                    sx={{
                        display: "grid",
                        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                        gap: 1,
                        mt: 1.5,
                    }}
                >
                    <Stat label='分组' value={groupCount} />
                    <Stat label='站点' value={siteCount} />
                    <Stat label='失效' value={deadCount} danger={deadCount > 0} />
                </Box>


                {tags.length > 0 && (
                    <>
                        <Divider sx={{ my: 2 }} />
                        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <Typography variant='subtitle2' component='h2'>
                                标签
                            </Typography>
                            {onManageTags && (
                                <Button
                                    size='small'
                                    onClick={onManageTags}
                                    sx={{ minWidth: 0, px: 0.5, py: 0, fontSize: 11.5 }}
                                >
                                    管理
                                </Button>
                            )}
                        </Box>
                        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mt: 1 }}>
                            {tags.slice(0, 8).map(tag => {
                                const active = activeTags.includes(tag);
                                return (
                                    <Chip
                                        key={tag}
                                        size='small'
                                        label={`${tag} ${tagCounts[tag] ?? 0}`}
                                        color={active ? "primary" : "default"}
                                        variant={active ? "filled" : "outlined"}
                                        aria-pressed={active}
                                        onClick={() => onToggleTag(tag)}
                                    />
                                );
                            })}
                        </Box>
                    </>
                )}

                {onOpenHygiene && (
                    <Box sx={{ mt: 1.5 }}>
                        <Button
                            fullWidth
                            onClick={() => onOpenHygiene("dead")}
                            sx={{
                                justifyContent: "space-between",
                                textAlign: "left",
                                bgcolor: "action.hover",
                                borderRadius: 1.5,
                                px: 1,
                                py: 0.75,
                                "&:hover": { bgcolor: "action.selected" },
                            }}
                        >
                            <Box sx={{ minWidth: 0 }}>
                                <Typography variant='body2' sx={{ fontWeight: 600, fontSize: 12.5 }}>
                                    站点整理
                                </Typography>
                                <Typography variant='caption' color='text.secondary' sx={{ display: "block", fontSize: 10.5 }}>
                                    失效 / 重复 / 建议
                                </Typography>
                            </Box>
                            <Chip size='small' label={`共 ${hygieneTotal} 项`} sx={{ height: 22, fontSize: 10.5 }} />
                        </Button>
                        <Box sx={{ display: "flex", gap: 0.5, mt: 0.75 }}>
                            <Chip
                                size='small'
                                label={`失效 ${deadCount}`}
                                onClick={() => onOpenHygiene("dead")}
                                sx={{ flex: 1, fontSize: 10.5 }}
                            />
                            <Chip
                                size='small'
                                label={`重复 ${duplicateCount}`}
                                onClick={() => onOpenHygiene("duplicates")}
                                sx={{ flex: 1, fontSize: 10.5 }}
                            />
                            <Chip
                                size='small'
                                label={`建议 ${suggestionCount}`}
                                onClick={() => onOpenHygiene("suggestions")}
                                sx={{ flex: 1, fontSize: 10.5 }}
                            />
                        </Box>
                    </Box>
                )}

                <Divider sx={{ my: 2 }} />

                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <Typography variant='subtitle2' component='h2'>
                        最近访问
                    </Typography>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 0.25 }}>
                        {recentSites.length > 0 && onClearRecent && (
                            <Tooltip title='清除最近访问'>
                                <IconButton
                                    size='small'
                                    aria-label='清除最近访问'
                                    onClick={onClearRecent}
                                    sx={{ p: 0.35 }}
                                >
                                    <DeleteSweepIcon sx={{ fontSize: 17 }} />
                                </IconButton>
                            </Tooltip>
                        )}
                        {recentSites.length > 5 && (
                            <Button
                                size='small'
                                onClick={() => setShowAllRecent(prev => !prev)}
                                sx={{ minWidth: 0, px: 0.5, py: 0, fontSize: 11.5 }}
                            >
                                {showAllRecent ? "收起" : "全部"}
                            </Button>
                        )}
                    </Box>
                </Box>
                <Box sx={{ mt: 0.5 }}>
                    {recentSites.length === 0 ? (
                        <Typography variant='caption' color='text.secondary'>
                            暂无访问记录
                        </Typography>
                    ) : (
                        visibleRecent.map(site => (
                            <RecentSiteRow
                                key={`${site.id ?? site.url}`}
                                site={site}
                                iconApi={iconApi}
                                iconPrivacy={iconPrivacy}
                                onOpenSite={onOpenSite}
                            />
                        ))
                    )}
                </Box>
            </Box>
        </Box>
    );
}
