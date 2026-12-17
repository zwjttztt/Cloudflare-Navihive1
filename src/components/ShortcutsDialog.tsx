// src/components/ShortcutsDialog.tsx
// 帮助弹窗：快捷键说明表（按 ? 也能开）+ 安装到桌面。
// 单独一个文件而不是塞进 App.tsx —— 顶栏和逻辑已经够长了，这类纯展示弹窗没有副作用，
// 适合按需加载（Suspense + lazy）。
// 「安装到桌面」原先在「设置」菜单里单占一项，2026-10-15 菜单瘦身时并入这里：
// 它和快捷键一样属于「一次性、找的时候才会找」的入口，挂在帮助里比单列一项好找。
//
// 2026-10-31：把内容抽成 `ShortcutsPanel`，让「设置」中心能内联这一屏
// （原来中心里是占位面板，点了关掉中心再开本弹窗）。弹窗本体保留，其它入口
// （键盘 ?）仍走它。
import {
    Box,
    Dialog,
    DialogTitle,
    DialogContent,
    DialogActions,
    Button,
    Typography,
    Table,
    TableBody,
    TableRow,
    TableCell,
    Chip,
    useMediaQuery,
} from "@mui/material";
import InstallDesktopIcon from "@mui/icons-material/InstallDesktop";
import DialogCloseButton from "./DialogCloseButton";
import { dialogActionsSx, dialogContentSx, dialogTitleSx } from "./dialogShell";
import { QUERY_BELOW_600 } from "../theme/mediaQueries";

interface Shortcut {
    keys: string[];
    desc: string;
    /** 分组标题行：keys 为空 */
    group?: boolean;
}

const IS_MAC =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || "");

/** Mac 上把 Ctrl 写成 ⌘，其它平台照旧 —— 提示对不上实际按不出来的键最招人烦 */
const mod = IS_MAC ? "⌘" : "Ctrl";

const SHORTCUTS: Shortcut[] = [
    { keys: [], desc: "搜索与命令", group: true },
    { keys: ["/"], desc: "聚焦搜索框" },
    { keys: [mod, "K"], desc: "打开命令面板" },
    { keys: ["Esc"], desc: "清空搜索 / 关闭弹窗" },

    { keys: [], desc: "打开网站", group: true },
    { keys: ["1", "…", "9"], desc: "打开当前分组第 N 张卡片（搜索时打开第 N 条结果）" },
    { keys: ["Enter"], desc: "打开正好聚焦着的卡片" },

    { keys: [], desc: "移动与编辑", group: true },
    { keys: ["←", "→", "↑", "↓"], desc: "在卡片之间移动焦点" },
    { keys: ["Tab", "Shift+Tab"], desc: "按顺序遍历可聚焦元素" },
    { keys: [mod, "Z"], desc: "撤销上一步操作" },
    { keys: [mod, "Shift", "Z"], desc: "重做" },

    { keys: [], desc: "其它", group: true },
    { keys: ["?"], desc: "显示这张快捷键表" },
];

export interface ShortcutsPanelProps {
    /** 浏览器真的给了安装事件时才显示「安装到桌面」
     * （Chrome/Edge 认为用户用得够多才会抛 beforeinstallprompt） */
    canInstall?: boolean;
    onInstallApp?: () => void;
}

/**
 * 中心面板用的业务体：只画内容。标题与关闭由外层 SettingsWorkspaceDialog 统一给，
 * 所以这里不重复放 DialogTitle / 「知道了」按钮，避免中心里套一个会关掉中心的弹窗。
 */
export function ShortcutsPanel({ canInstall = false, onInstallApp }: ShortcutsPanelProps) {
    // 窄屏（<600px）把「组合键」列的宽度收窄：值来自 src/theme/mediaQueries.ts
    // 的 QUERY_BELOW_600，与 theme.breakpoints.down("sm") 逐位相等（599.95）
    const isNarrow = useMediaQuery(QUERY_BELOW_600);

    return (
        <Box>
            <Table size='small' aria-label='快捷键列表'>
                <TableBody>
                    {SHORTCUTS.map((item, index) =>
                        item.group ? (
                            <TableRow key={`g-${index}`}>
                                <TableCell
                                    colSpan={2}
                                    sx={{
                                        pt: index === 0 ? 0 : 1.5,
                                        pb: 0.5,
                                        border: 0,
                                        fontSize: 12,
                                        fontWeight: 700,
                                        letterSpacing: 0.4,
                                        color: "text.secondary",
                                    }}
                                >
                                    {item.desc}
                                </TableCell>
                            </TableRow>
                        ) : (
                            <TableRow key={item.desc}>
                                <TableCell
                                    sx={{
                                        border: 0,
                                        py: 0.5,
                                        pl: 0,
                                        width: isNarrow ? 96 : 132,
                                        verticalAlign: "top",
                                    }}
                                >
                                    <Typography
                                        component='span'
                                        sx={{
                                            display: "inline-flex",
                                            gap: 0.5,
                                            alignItems: "center",
                                            flexWrap: "wrap",
                                        }}
                                    >
                                        {item.keys.map((k, i) =>
                                            k === "…" ? (
                                                <Typography
                                                    key={i}
                                                    component='span'
                                                    // 原来用 opacity:0.6 把 body1 淡化到 4.3:1（12px 需 4.5）；
                                                    // 改用 text.secondary，亮暗两态都达标。
                                                    sx={{ fontSize: 12, color: "text.secondary" }}
                                                >
                                                    …
                                                </Typography>
                                            ) : (
                                                <Chip
                                                    key={i}
                                                    label={k}
                                                    size='small'
                                                    variant='outlined'
                                                    sx={{
                                                        height: 20,
                                                        fontSize: 11,
                                                        fontWeight: 600,
                                                        "& .MuiChip-label": {
                                                            px: 0.75,
                                                        },
                                                    }}
                                                />
                                            )
                                        )}
                                    </Typography>
                                </TableCell>
                                <TableCell
                                    sx={{
                                        border: 0,
                                        py: 0.5,
                                        pr: 0,
                                        fontSize: 13,
                                        verticalAlign: "top",
                                    }}
                                >
                                    {item.desc}
                                </TableCell>
                            </TableRow>
                        )
                    )}
                </TableBody>
            </Table>

            {/* 从任意页面一键收藏：bookmarklet 把当前页 URL + 标题送到 /?add=，
                站点打开后直接进「新增网站」并预填。拖到书签栏即可长期使用。 */}
            <Box sx={{ mt: 2.5 }}>
                <Typography variant='subtitle2' sx={{ fontWeight: 700 }}>
                    从任意页面一键收藏
                </Typography>
                <Typography variant='caption' color='text.secondary' component='p' sx={{ mt: 0.5 }}>
                    把下面这个按钮拖到浏览器书签栏；以后在任意页面点它，就会带着网址和标题回到这里。
                </Typography>
                <Box
                    component='a'
                    // React 19 会把 javascript: href 改写成抛错占位（安全策略），
                    // 但 bookmarklet 本来就只能是 javascript: —— 挂载后用原生 API 写属性，
                    // 不经过 React 的 URL 检查。点击时阻止跳转（CSP 也不允许执行）。
                    ref={(el: HTMLAnchorElement | null) => {
                        if (el) {
                            const origin = typeof window !== "undefined" ? window.location.origin : "";
                            el.setAttribute(
                                "href",
                                `javascript:(()=>{location.href='${origin}/?add='+encodeURIComponent(location.href)+'&name='+encodeURIComponent(document.title)})()`
                            );
                        }
                    }}
                    onClick={(e: React.MouseEvent) => e.preventDefault()}
                    draggable
                    sx={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 0.75,
                        mt: 1,
                        px: 1.5,
                        py: 0.75,
                        borderRadius: "10px",
                        border: "1px dashed",
                        borderColor: "divider",
                        color: "text.primary",
                        textDecoration: "none",
                        fontSize: 13,
                        cursor: "grab",
                        userSelect: "none",
                        "&:hover": { bgcolor: "action.hover" },
                    }}
                >
                    收藏到 NaviHive
                </Box>
            </Box>

            <Box sx={{ mt: 2 }}>
                <Typography variant='caption' color='text.secondary'>
                    想了解功能、隐私与部署方式？看{" "}
                    <Box
                        component='a'
                        href='/about.html'
                        target='_blank'
                        rel='noopener'
                        sx={{
                            color: "primary.main",
                            // 纯文字内联链接原来只有 16px 高，触控审计在「快捷键」页签抓到
                            // 低于 24px 的可点元素（WCAG 2.5.8）—— 撑到 24 但不换行。
                            display: "inline-flex",
                            alignItems: "center",
                            minHeight: 24,
                        }}
                    >
                        关于 NaviHive
                    </Box>
                </Typography>
            </Box>

            {/* 安装入口：只在浏览器给了安装事件时出现（见 props 说明）。
                原来在弹窗底部按钮区，内联进中心后放进内容底部，关中心的「完成」仍由外层给。 */}
            {canInstall && onInstallApp && (
                <Box sx={{ mt: 2 }}>
                    <Button
                        onClick={() => void onInstallApp()}
                        size='small'
                        startIcon={<InstallDesktopIcon fontSize='small' />}
                    >
                        安装到桌面
                    </Button>
                </Box>
            )}
        </Box>
    );
}

interface ShortcutsDialogProps {
    open: boolean;
    onClose: () => void;
    /** 浏览器真的给了安装事件时才显示「安装到桌面」
     * （Chrome/Edge 认为用户用得够多才会抛 beforeinstallprompt） */
    canInstall?: boolean;
    onInstallApp?: () => void;
}

export default function ShortcutsDialog({ open, onClose, canInstall = false, onInstallApp }: ShortcutsDialogProps) {
    return (
        <Dialog open={open} onClose={onClose} maxWidth='xs' fullWidth>
            <DialogTitle sx={{ ...dialogTitleSx, justifyContent: "space-between" }}>
                <Typography component='div' sx={{
                    fontWeight: '600'
                }}>
                    帮助
                </Typography>
                {/* 换成全站统一的右上角「×」（位置 / Tooltip / aria-label="关闭" 统一） */}
                <DialogCloseButton onClose={onClose} />
            </DialogTitle>

            <DialogContent sx={{ ...dialogContentSx, pt: "12px !important", pb: 1, px: 3 }}>
                <ShortcutsPanel canInstall={canInstall} onInstallApp={onInstallApp} />
            </DialogContent>

            <DialogActions sx={dialogActionsSx}>
                <Button onClick={onClose} size='small'>
                    知道了
                </Button>
            </DialogActions>
        </Dialog>
    );
}
