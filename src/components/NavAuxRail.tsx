// src/components/NavAuxRail.tsx
// 方案 D：超宽屏（≥1920）主内容右侧的辅助栏。
//
// 为什么需要它：主容器放宽到 1680 后，如果只把卡片拉宽，每张卡会变成 300px+ 的大空块。
// 右栏用「概览 / 标签 / 最近访问」填掉这 280px，主内容维持 1200 的阅读宽度。
//
// 只在 ≥1920 挂载（App 里用 useMediaQuery 控制），并且是 lazy chunk：
// 它不属于首屏必需内容，不能为首屏预算增加字节。
import { Box, Chip, Divider, Typography } from "@mui/material";
import type { Site } from "../API/types";
import { useSiteIcon } from "../hooks/useSiteIcon";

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
    /** 最近访问前几条（App 传 favoritesGroup.sites.slice(0, 5)） */
    recentSites: Array<Pick<Site, "id" | "name" | "url" | "icon">>;
    onOpenSite: (site: Pick<Site, "id" | "name" | "url">) => void;
    /** 图标 API 模板（与卡片同一份配置） */
    iconApi: string;
    /** 隐私模式：不请求任何图标源，直接首字母 */
    iconPrivacy: boolean;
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
        <Box sx={{ minWidth: 0 }}>
            <Typography
                variant='h6'
                component='div'
                sx={{ lineHeight: 1.2, color: danger ? "error.main" : "text.primary" }}
            >
                {value}
            </Typography>
            <Typography variant='caption' color='text.secondary' noWrap>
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
            <Typography variant='body2' noWrap>
                {site.name}
            </Typography>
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
    recentSites,
    onOpenSite,
    iconApi,
    iconPrivacy,
}: NavAuxRailProps) {
    return (
        <Box
            component='aside'
            aria-label='辅助信息'
            data-testid='nav-aux-rail'
            sx={{
                display: "none",
                "@media (min-width:1480px)": { display: "block" },
                flex: "0 0 256px",
                width: 256,
                position: "sticky",
                top: 24,
                "@media (min-width:1880px)": {
                    flexBasis: 280,
                    width: 280,
                },
            }}
        >
            <Box sx={railCardSx}>
                <Typography variant='subtitle2' component='h2'>
                    概览
                </Typography>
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

                <Divider sx={{ my: 2 }} />

                <Typography variant='subtitle2' component='h2'>
                    标签
                </Typography>
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mt: 1 }}>
                    {tags.length === 0 ? (
                        <Typography variant='caption' color='text.secondary'>
                            暂无标签
                        </Typography>
                    ) : (
                        tags.slice(0, 8).map(tag => {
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
                        })
                    )}
                </Box>

                <Divider sx={{ my: 2 }} />

                <Typography variant='subtitle2' component='h2'>
                    最近访问
                </Typography>
                <Box sx={{ mt: 0.5 }}>
                    {recentSites.length === 0 ? (
                        <Typography variant='caption' color='text.secondary'>
                            暂无访问记录
                        </Typography>
                    ) : (
                        recentSites.map(site => (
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
