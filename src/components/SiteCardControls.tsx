// 卡片外壳上的浮层控件（阶段 1 从 SiteCard.tsx 纯提取）：
// 「更多操作」/「网站设置」/「星标」/「笔记」四颗角钮、多选标记与星标徽标、
// 悬停快捷复制条。DOM 顺序、className、aria-label、sx 与事件保持原样；
// 移动端隐藏口径仍由 index.css 的 html.nav-touch + @media (hover: none) 管。
import { Box, IconButton, Tooltip } from "@mui/material";
import SettingsIcon from "@mui/icons-material/Settings";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import PersonIcon from "@mui/icons-material/PersonOutlined";
import KeyIcon from "@mui/icons-material/Key";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";

// 复制账号 / 复制密码两枚按钮的命中区：视觉仍是 26px（小屏 32px），
// 用透明伪元素把**竖直**方向的可点范围补到 44px（index.css 里 .nav-card-actions
// 那段既有手法的同一个值）。
// ⚠️ 横向刻意不往外扩：这两枚按钮是紧挨着的（gap 0），横向也补到 44px 的话，
// 后面那枚的伪元素会盖住前面那枚的一半 —— 点「复制账号」的右半边会复制出密码。
// 横向 26px 本身已过 WCAG 2.5.8 的 24px 底线，够用；竖直方向才是真正难点的那一维。
const quickCopyBtnSx = {
    minWidth: { xs: 32, sm: 26 },
    minHeight: { xs: 32, sm: 26 },
    p: 0,
    position: "relative" as const,
    "&::after": {
        content: '""',
        position: "absolute",
        top: "50%",
        left: 0,
        width: "100%",
        height: "var(--touch-min)",
        transform: "translateY(-50%)",
    },
};

export interface SiteCardControlsProps {
    isEditMode: boolean;
    isList: boolean;
    isWall: boolean;
    selectMode: boolean;
    selected: boolean;
    starred: boolean;
    hasUsername: boolean;
    hasPassword: boolean;
    username?: string;
    password?: string;
    siteId?: number;
    notesBridge: boolean;
    boundNoteId: number | null;
    boundNoteTitle: string;
    onMoreClick: (e: React.MouseEvent<HTMLElement>) => void;
    onSettingsClick: (e: React.MouseEvent<HTMLElement>) => void;
    onPrefetchSettings: () => void;
    onToggleStar: () => void;
    onNoteClick: (e: React.MouseEvent<HTMLElement>) => void;
    onPrefetchNote: () => void;
    onQuickCopy: (
        e: React.MouseEvent,
        label: string,
        value: string,
        siteId?: number
    ) => void;
}

export default function SiteCardControls({
    isEditMode,
    isList,
    isWall,
    selectMode,
    selected,
    starred,
    hasUsername,
    hasPassword,
    username,
    password,
    siteId,
    notesBridge,
    boundNoteId,
    boundNoteTitle,
    onMoreClick,
    onSettingsClick,
    onPrefetchSettings,
    onToggleStar,
    onNoteClick,
    onPrefetchNote,
    onQuickCopy,
}: SiteCardControlsProps) {
    const cornerHidden = isEditMode || isList || isWall;

    return (
        <>
            {/* 触屏「更多」入口：右键菜单在手机上够不着，而 nav-touch 又隐藏了
                复制账号/密码与星标（2026-11-08 的移动端简化）。把同一份菜单挂到一个
                常显按钮上，账号/密码/编辑/笔记/删除都能一键到达，不用先绕进设置。
                桌面端不渲染显隐：CSS 里 .nav-card-more 基础 display:none，
                html.nav-touch 下才显示（与设置/笔记按钮同一套设备口径）。 */}
            {!cornerHidden && !selectMode && (
                <IconButton
                    className='nav-card-more'
                    size='small'
                    aria-label='更多操作'
                    onClick={onMoreClick}
                    sx={{
                        position: "absolute",
                        top: 8,
                        left: 8,
                        minWidth: { xs: 32, sm: 28 },
                        minHeight: { xs: 32, sm: 28 },
                        p: 0,
                        bgcolor: "var(--glass-bg-hover)",
                        backdropFilter: "blur(6px)",
                        WebkitBackdropFilter: "blur(6px)",
                        transition: "background-color .2s",
                        zIndex: 2,
                        "&:hover": { bgcolor: "action.selected" },
                    }}
                >
                    <MoreVertIcon fontSize='small' />
                </IconButton>
            )}

            {/* 网站设置按钮：放在 <a> 外面（a 里不能嵌交互元素），靠绝对定位回到右上角 */}
            {!cornerHidden && !selectMode && (
                <IconButton
                    className='nav-settings-btn'
                    size='small'
                    sx={{
                        position: "absolute",
                        top: 8,
                        right: 8,
                        // 跟着右下角那条缩一档（32 → 28）：卡角上三个浮层控件尺寸拉齐，
                        // 紧凑密度下给下面的快捷条腾出竖直空间。小屏给 32（它上面的快捷条也是 32），
                        // 本来写 36 时窄屏只剩 1.1px 间隙，稍微长一点儿的描述就会碰上。
                        minWidth: { xs: 32, sm: 28 },
                        minHeight: { xs: 32, sm: 28 },
                        p: 0,
                        bgcolor: "var(--glass-bg-hover)",
                        backdropFilter: "blur(6px)",
                        // 注意：透明度不写在这里。sx 是 emotion 运行时注入的，会排在 index.css 之后，
                        // 同特异性下压过 CSS 的规则 —— 曾经这里写 opacity:0，导致触屏常显那套规则
                        // 只点亮了快捷条、设置按钮永远不显（CI 上就是这么红的）。统一交给 CSS 类管：
                        // 基础 0 / 悬停 1 / html.nav-touch 下 1
                        transition: "opacity .2s, background-color .2s",
                        zIndex: 2,
                        "&:hover": {
                            bgcolor: "action.selected",
                        },
                    }}
                    onClick={onSettingsClick}
                    onPointerEnter={onPrefetchSettings}
                    onFocus={onPrefetchSettings}
                    aria-label='网站设置'
                >
                    <SettingsIcon fontSize='small' />
                </IconButton>
            )}

            {/* 星标按钮：加星后常显（并在分组里置顶），未加星时悬停才浮出。
                位置从左上角挪到右上角、紧挨「网站设置」左侧（right = 8 边距 + 28 按钮 + 6 间隙），
                两个都是本机操作、放一排更好找；左上角也腾出来只留给多选勾选标记。 */}
            {!cornerHidden && !selectMode && (
                <IconButton
                    className='nav-star-btn'
                    data-starred={starred ? "true" : "false"}
                    size='small'
                    aria-label={starred ? "取消星标" : "加星标"}
                    aria-pressed={starred}
                    onClick={e => {
                        e.stopPropagation();
                        e.preventDefault();
                        onToggleStar();
                    }}
                    sx={{
                        position: "absolute",
                        top: 8,
                        // 右边距 8 + 设置按钮宽度 + 6 间隙：小屏按钮是 32，所以跟着换档，
                        // 写死 42 的话小屏上会跟设置按钮压掉
                        right: { xs: 46, sm: 42 },
                        // 原来是 p 0.4 只有 21px，比 WCAG 2.5.8 的 24px 底线还小。
                        // 靠 padding 推尺寸在 MUI 里不稳（size='small' 会插一脚），
                        // 直接给死尺寸 + 内容居中；28 与右边设置按钮对齐，卡角三个浮层控件同尺寸
                        minWidth: { xs: 32, sm: 28 },
                        minHeight: { xs: 32, sm: 28 },
                        p: 0,
                        color: starred ? "var(--accent)" : "text.secondary",
                        bgcolor: "var(--glass-bg-hover)",
                        backdropFilter: "blur(6px)",
                        WebkitBackdropFilter: "blur(6px)",
                        transition: "opacity .2s, transform .2s, background-color .2s",
                        zIndex: 2,
                        "&:hover": { bgcolor: "action.selected" },
                    }}
                >
                    {starred ? (
                        <StarIcon className='nav-star-icon' sx={{ fontSize: 17 }} />
                    ) : (
                        <StarBorderIcon sx={{ fontSize: 17 }} />
                    )}
                </IconButton>
            )}

            {/* 站点笔记入口（#477）：右上角第三个浮层控件，排在星标左边（right = 8 + 28 + 6 + 28 + 6）。
                两种状态都是「悬停 / 键盘聚焦才浮出」—— 用户明确要求不要常显（2026-10-23）。 */}
            {!cornerHidden && !selectMode && notesBridge && (
                <IconButton
                    className='nav-note-btn'
                    data-bound={boundNoteId != null ? "true" : "false"}
                    size='small'
                    aria-label={
                        boundNoteId != null
                            ? `查看笔记：${boundNoteTitle || "未命名笔记"}`
                            : "绑定笔记"
                    }
                    title={boundNoteId != null ? `笔记：${boundNoteTitle || "未命名笔记"}` : "绑定笔记"}
                    onClick={onNoteClick}
                    onPointerEnter={onPrefetchNote}
                    onFocus={onPrefetchNote}
                    sx={{
                        position: "absolute",
                        top: 8,
                        // 右边距 8 + 设置按钮 28 + 6 + 星标 28 + 6，小屏两档按钮都是 32
                        right: { xs: 84, sm: 76 },
                        minWidth: { xs: 32, sm: 28 },
                        minHeight: { xs: 32, sm: 28 },
                        p: 0,
                        // 透明度不写在这里（sx 会压过 CSS 的 opacity:0 → 触屏常显那套失效，
                        // 设置按钮踩过这个坑）：基础 0 / 悬停 1 / 已绑定常显都在 .nav-note-btn 里
                        color: boundNoteId != null ? "var(--accent)" : "text.secondary",
                        bgcolor: "var(--glass-bg-hover)",
                        backdropFilter: "blur(6px)",
                        WebkitBackdropFilter: "blur(6px)",
                        transition: "opacity .2s, background-color .2s",
                        zIndex: 2,
                        "&:hover": { bgcolor: "action.selected" },
                    }}
                >
                    <DescriptionOutlinedIcon sx={{ fontSize: 17 }} />
                </IconButton>
            )}

            {/* 多选勾选标记：直接画在卡片左上角，比塞一个真复选框更轻，也不会抢走点击 */}
            {selectMode && (
                <Box
                    className='nav-select-mark'
                    data-selected={selected ? "true" : "false"}
                    aria-hidden
                    sx={{
                        position: "absolute",
                        top: 8,
                        left: 8,
                        width: 22,
                        height: 22,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: "50%",
                        zIndex: 3,
                        color: selected ? "var(--accent)" : "text.disabled",
                        bgcolor: selected ? "background.paper" : "var(--neutral-hover)",
                        boxShadow: selected ? "var(--shadow-chip)" : "none",
                        // 不写 all：all 会把 backdrop-filter / box-shadow 一起补间，
                        // 主题切换时每张卡片都多起一层合成。这里只补真正会变的那三项。
                        transition:
                            "color .18s cubic-bezier(.22,.61,.36,1), background-color .18s cubic-bezier(.22,.61,.36,1), box-shadow .18s cubic-bezier(.22,.61,.36,1)",
                    }}
                >
                    {selected ? (
                        <CheckCircleIcon sx={{ fontSize: 20 }} />
                    ) : (
                        <RadioButtonUncheckedIcon sx={{ fontSize: 20 }} />
                    )}
                </Box>
            )}

            {/* 多选模式下的星标徽标：只展示状态、不响应点击（点击要留给勾选卡片） */}
            {selectMode && (
                <Box
                    className='nav-star-badge'
                    data-starred={starred ? "true" : "false"}
                    title={starred ? "已加星标" : "未加星标"}
                    sx={{
                        position: "absolute",
                        top: 8,
                        right: 8,
                        width: 22,
                        height: 22,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: "50%",
                        zIndex: 3,
                        pointerEvents: "none",
                        color: starred ? "var(--accent)" : "text.disabled",
                        bgcolor: starred ? "var(--glass-bg-hover)" : "var(--neutral-hover)",
                        boxShadow: starred ? "var(--shadow-chip)" : "none",
                        opacity: starred ? 1 : 0.55,
                    }}
                >
                    {starred ? (
                        <StarIcon sx={{ fontSize: 15 }} />
                    ) : (
                        <StarBorderIcon sx={{ fontSize: 15 }} />
                    )}
                </Box>
            )}

            {/* 悬停快捷操作条：复制账号 / 复制密码（打开动作已交给卡片本体） */}
            {!isEditMode && !selectMode && (hasUsername || hasPassword) && (
                <Box
                    className={isList ? "nav-card-actions nav-card-actions-always" : "nav-card-actions"}
                    sx={{
                        position: "absolute",
                        right: 8,
                        ...(isList
                            ? { top: "50%", transform: "translateY(-50%)" }
                            : { bottom: 8 }),
                        display: "flex",
                        alignItems: "center",
                        // 这一条原来按 32px 按钮 + 2.8px 内边距做，整条 39.6px：
                        // 舒适密度（卡高 98）还留得住，紧凑密度（卡高 82）就直接顶到
                        // 右上角的设置按钮上（实测重叠 1.6px），列表视图里更是比 38px 的行还高。
                        // 收到 26px + 2px 内边距 = 整条 30px，各版式都留得出空隙，
                        // 同时仍高于 WCAG 2.5.8 的 24px 底线（小屏上另给 32px 保触控）。
                        gap: 0,
                        p: 0.25,
                        borderRadius: "10px",
                        bgcolor: "var(--glass-bg-hover)",
                        border: "1px solid var(--glass-border)",
                        backdropFilter: "blur(8px)",
                        WebkitBackdropFilter: "blur(8px)",
                        boxShadow: "var(--shadow-pop)",
                        zIndex: 2,
                    }}
                >
                    {hasUsername && (
                        <Tooltip title='复制账号'>
                            <IconButton
                                size='small'
                                aria-label='复制账号'
                                onClick={e => {
                                    void onQuickCopy(e, "账号", username ?? "", siteId);
                                }}
                                sx={{ ...quickCopyBtnSx }}
                            >
                                <PersonIcon sx={{ fontSize: 16 }} />
                            </IconButton>
                        </Tooltip>
                    )}
                    {hasPassword && (
                        <Tooltip title='复制密码'>
                            <IconButton
                                size='small'
                                aria-label='复制密码'
                                onClick={e => {
                                    void onQuickCopy(e, "密码", password ?? "", siteId);
                                }}
                                sx={{ ...quickCopyBtnSx }}
                            >
                                <KeyIcon sx={{ fontSize: 16 }} />
                            </IconButton>
                        </Tooltip>
                    )}
                </Box>
            )}
        </>
    );
}
