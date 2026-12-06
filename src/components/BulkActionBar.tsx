// src/components/BulkActionBar.tsx
// 批量多选模式的操作条：底部居中浮出，对勾出来的卡片做删除 / 星标 / 标签 / 移动分组。
import { useEffect, useMemo, useRef, useState } from "react";
import {
    Box,
    Button,
    Tooltip,
    Chip,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    Divider,
    IconButton,
    Menu,
    MenuItem,
    ListItemIcon,
    ListItemText,
    TextField,
    Typography,
} from "@mui/material";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import LabelIcon from "@mui/icons-material/Label";
import DriveFileMoveIcon from "@mui/icons-material/DriveFileMove";
import BuildIcon from "@mui/icons-material/Build";
import AutorenewIcon from "@mui/icons-material/Autorenew";
import LinkIcon from "@mui/icons-material/Link";
import RefreshIcon from "@mui/icons-material/Refresh";
import CloseIcon from "@mui/icons-material/Close";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import { pickBulkTagSuggestions } from "../utils/tagSuggest";
import { parseTagInput, toggleTagInInput } from "../utils/tagInput";
import DialogCloseButton from "./DialogCloseButton";
import { dialogActionsSx, dialogContentSx, dialogPaperSx, dialogTitleSx } from "./dialogShell";

export interface BulkGroupOption {
    id: number;
    name: string;
}

interface BulkActionBarProps {
    /** 已勾选的卡片数量 */
    count: number;
    groups: BulkGroupOption[];
    allTags: string[];
    onStar: (starred: boolean) => void;
    onTag: (tags: string[]) => void;
    onMove: (groupId: number) => void;
    onDelete: () => void;
    /** 批量维护：补全协议 / 重新检测 / 标为可访问；不传就不显示维护菜单 */
    onNormalizeUrls?: () => void;
    onRecheck?: () => void;
    onMarkAlive?: () => void;
    onRefreshIcons?: () => void;
    /** 完成：取消全部勾选并退出多选模式（批量操作后不再自动退出，由这里收尾） */
    onFinish: () => void;
    /** 退出多选模式 */
    onExit: () => void;
}

export default function BulkActionBar({
    count,
    groups,
    allTags,
    onStar,
    onTag,
    onMove,
    onDelete,
    onNormalizeUrls,
    onRecheck,
    onMarkAlive,
    onRefreshIcons,
    onFinish,
    onExit,
}: BulkActionBarProps) {
    // 打标签的小弹窗
    const [tagOpen, setTagOpen] = useState(false);
    const [tagInput, setTagInput] = useState("");
    // 常用排只露出前 12 个，剩下的要手动展开（标签多了不能让人够不着后面的）
    const [showAllTags, setShowAllTags] = useState(false);
    // 移动到分组的菜单
    const [moveAnchor, setMoveAnchor] = useState<HTMLElement | null>(null);
    const [maintainAnchor, setMaintainAnchor] = useState<HTMLElement | null>(null);
    // 提交类操作防连点：同步守卫 + 按钮禁用双保险
    const taggingRef = useRef(false);
    const [tagging, setTagging] = useState(false);

    const openTagDialog = () => {
        setTagInput("");
        setShowAllTags(false);
        setTagOpen(true);
    };

    // 两排快捷候选：常用（全站用过的，按使用次数排）与推荐（常用词里还没用过的）。
    // 候选点了直接进输入框（不是另存一份勾选状态）：「要提交哪些标签」只留一处真相，
    // 勾完还能手改、还能删。
    const { common, recommended, hidden } = useMemo(
        () => pickBulkTagSuggestions(allTags),
        [allTags]
    );
    const visibleTags = showAllTags ? allTags : common;
    // 候选的选中态 = 它现在在不在输入框里（同一处真相）
    const pickedTags = useMemo(() => parseTagInput(tagInput), [tagInput]);

    // 点候选：已经在框里就摘掉，否则加到末尾
    const togglePicked = (tag: string) => {
        setTagInput(prev => toggleTagInInput(prev, tag));
    };

    // 确认打标签：输入框里用逗号或空格分开，多个标签一次加上
    const submitTags = () => {
        if (taggingRef.current) return;
        const merged = parseTagInput(tagInput);
        if (merged.length === 0) {
            setTagOpen(false);
            return;
        }
        taggingRef.current = true;
        setTagging(true);
        onTag(merged);
        taggingRef.current = false;
        setTagging(false);
        setTagOpen(false);
    };

    // Esc 退出多选模式（输入框里打字时不拦）
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            const typing =
                !!target &&
                (target.tagName === "INPUT" ||
                    target.tagName === "TEXTAREA" ||
                    target.isContentEditable);
            if (typing) return;
            if (e.key === "Escape") onExit();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onExit]);

    return (
        <>
            <Box
                className='nav-bulk-bar'
                role='toolbar'
                aria-label='批量操作'
                sx={{
                    position: "fixed",
                    left: "50%",
                    bottom: { xs: 64, md: 20 },
                    transform: "translateX(-50%)",
                    zIndex: (t) => t.zIndex.appBar + 2,
                    display: "flex",
                    alignItems: "center",
                    gap: 1,
                    flexWrap: "wrap",
                    justifyContent: "center",
                    maxWidth: "calc(100vw - 24px)",
                    px: 1.5,
                    py: 1,
                    borderRadius: "16px",
                    bgcolor: "var(--glass-bg-hover)",
                    border: "1px solid var(--glass-border)",
                    backdropFilter: "blur(14px) saturate(1.5)",
                    WebkitBackdropFilter: "blur(14px) saturate(1.5)",
                    boxShadow: "var(--glass-shadow-hover)",
                }}
            >
                {/* 勾选数变化要念出来：读屏用户看不到「哪几张被勾上了」 */}
                <Typography
                    variant='body2'
                    component='div'
                    role='status'
                    aria-live='polite'
                    aria-atomic='true'
                    className='nav-bulk-count'
                    sx={{
                        fontWeight: 700,
                        whiteSpace: "nowrap",
                        px: 0.5
                    }}>
                    已选 {count} 个网站
                </Typography>

                <Divider orientation='vertical' flexItem sx={{ mx: 0.25 }} />

                <Button
                    size='small'
                    startIcon={<StarIcon />}
                    onClick={() => onStar(true)}
                    className='nav-bulk-star'
                    sx={{ minWidth: "auto", whiteSpace: "nowrap" }}
                >
                    加星标
                </Button>
                <Button
                    size='small'
                    color='inherit'
                    startIcon={<StarBorderIcon />}
                    onClick={() => onStar(false)}
                    className='nav-bulk-unstar'
                    sx={{ minWidth: "auto", whiteSpace: "nowrap" }}
                >
                    取消星标
                </Button>
                <Button
                    size='small'
                    color='inherit'
                    startIcon={<LabelIcon />}
                    onClick={openTagDialog}
                    className='nav-bulk-tag'
                    sx={{ minWidth: "auto", whiteSpace: "nowrap" }}
                >
                    打标签
                </Button>
                <Button
                    size='small'
                    color='inherit'
                    startIcon={<DriveFileMoveIcon />}
                    onClick={e => setMoveAnchor(e.currentTarget)}
                    className='nav-bulk-move'
                    aria-haspopup='true'
                    aria-expanded={Boolean(moveAnchor)}
                    sx={{ minWidth: "auto", whiteSpace: "nowrap" }}
                >
                    移动分组
                </Button>

                {(onNormalizeUrls || onRecheck || onMarkAlive || onRefreshIcons) && (
                    <>
                        <Tooltip title='批量维护'>
                            <IconButton
                                size='small'
                                color='inherit'
                                onClick={e => setMaintainAnchor(e.currentTarget)}
                                className='nav-bulk-maintain'
                                aria-label='批量维护'
                                aria-haspopup='true'
                                aria-expanded={Boolean(maintainAnchor)}
                                sx={{ minWidth: 36, minHeight: 36 }}
                            >
                                <BuildIcon fontSize='small' />
                            </IconButton>
                        </Tooltip>
                        <Menu
                            anchorEl={maintainAnchor}
                            open={Boolean(maintainAnchor)}
                            onClose={() => setMaintainAnchor(null)}
                            slotProps={{ paper: { sx: { minWidth: 210, borderRadius: "var(--header-radius, 14px)" } } }}
                        >
                            {onNormalizeUrls && (
                                <MenuItem
                                    onClick={() => {
                                        setMaintainAnchor(null);
                                        onNormalizeUrls();
                                    }}
                                >
                                    <ListItemIcon><LinkIcon fontSize='small' /></ListItemIcon>
                                    <ListItemText>补全 URL 协议</ListItemText>
                                </MenuItem>
                            )}
                            {onRecheck && (
                                <MenuItem
                                    onClick={() => {
                                        setMaintainAnchor(null);
                                        onRecheck();
                                    }}
                                >
                                    <ListItemIcon><AutorenewIcon fontSize='small' /></ListItemIcon>
                                    <ListItemText>重新检测选中站点</ListItemText>
                                </MenuItem>
                            )}
                            {onMarkAlive && (
                                <MenuItem
                                    onClick={() => {
                                        setMaintainAnchor(null);
                                        onMarkAlive();
                                    }}
                                >
                                    <ListItemIcon><CheckCircleIcon fontSize='small' /></ListItemIcon>
                                    <ListItemText>标为可访问（跳过检测）</ListItemText>
                                </MenuItem>
                            )}
                            {onRefreshIcons && (
                                <MenuItem
                                    onClick={() => {
                                        setMaintainAnchor(null);
                                        onRefreshIcons();
                                    }}
                                >
                                    <ListItemIcon><RefreshIcon fontSize='small' /></ListItemIcon>
                                    <ListItemText>刷新选中图标</ListItemText>
                                </MenuItem>
                            )}
                        </Menu>
                    </>
                )}

                <Divider orientation='vertical' flexItem sx={{ mx: 0.25 }} />

                <Button
                    size='small'
                    color='error'
                    startIcon={<DeleteOutlineIcon />}
                    onClick={onDelete}
                    className='nav-bulk-delete'
                    sx={{ minWidth: "auto", whiteSpace: "nowrap" }}
                >
                    删除
                </Button>

                <Divider orientation='vertical' flexItem sx={{ mx: 0.25 }} />

                <Button
                    size='small'
                    variant='contained'
                    disableElevation
                    onClick={onFinish}
                    className='nav-bulk-finish'
                    startIcon={<CheckCircleIcon />}
                    sx={{
                        minWidth: "auto",
                        whiteSpace: "nowrap",
                        borderRadius: "999px",
                        px: 1.5,
                    }}
                >
                    完成
                </Button>
                <IconButton
                    size='small'
                    onClick={onExit}
                    aria-label='退出多选模式'
                    className='nav-bulk-exit'
                >
                    <CloseIcon fontSize='small' />
                </IconButton>
            </Box>

            {/* 移动到哪个分组 */}
            <Menu
                anchorEl={moveAnchor}
                open={Boolean(moveAnchor)}
                onClose={() => setMoveAnchor(null)}
                slotProps={{ paper: { sx: { minWidth: 180, borderRadius: "var(--header-radius, 14px)" } } }}
            >
                {groups.map(group => (
                    <MenuItem
                        key={group.id}
                        onClick={() => {
                            setMoveAnchor(null);
                            onMove(group.id);
                        }}
                    >
                        <ListItemIcon>
                            <DriveFileMoveIcon fontSize='small' />
                        </ListItemIcon>
                        <ListItemText>{group.name}</ListItemText>
                    </MenuItem>
                ))}
            </Menu>

            {/* 打标签：可以勾选已有标签，也可以直接输入新的（逗号分隔） */}
            <Dialog
                open={tagOpen}
                onClose={() => setTagOpen(false)}
                maxWidth='xs'
                fullWidth
                className='nav-tag-dialog'
                slotProps={{ paper: { sx: dialogPaperSx } }}
            >
                {/* pr 给右上角那枚 × 让位 */}
                <DialogTitle sx={dialogTitleSx}>
                    给 {count} 个网站打标签
                    <DialogCloseButton onClose={() => setTagOpen(false)} label='关闭打标签弹窗' />
                </DialogTitle>
                <DialogContent sx={dialogContentSx}>
                    {/* MUI 会把「标题 + 内容」相邻时的内容区上内边距归零，
                        浮起的 label 需要往上探出约 9px，这里补一层上内边距免得被裁 */}
                    <Box sx={{ pt: 1.5 }}>
                        <TextField
                            autoFocus
                            size='small'
                            fullWidth
                            label='标签（逗号分隔可一次加多个）'
                            value={tagInput}
                            onChange={e => setTagInput(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    submitTags();
                                }
                            }}
                        />
                        {(visibleTags.length > 0 || recommended.length > 0) && (
                            <Box sx={{ mt: 1.5, display: "flex", flexDirection: "column", gap: 0.75 }}>
                                {visibleTags.length > 0 && (
                                    <Box
                                        className='nav-tag-suggest-group'
                                        data-kind='common'
                                        sx={{
                                            display: "flex",
                                            flexWrap: "wrap",
                                            alignItems: "center",
                                            gap: 0.5,
                                        }}
                                    >
                                        <span className='nav-tag-suggest-label'>常用</span>
                                        {visibleTags.map(tag => {
                                            const picked = pickedTags.includes(tag);
                                            return (
                                                <Chip
                                                    key={tag}
                                                    label={tag}
                                                    size='small'
                                                    variant={picked ? "filled" : "outlined"}
                                                    color={picked ? "primary" : "default"}
                                                    icon={picked ? <CheckCircleIcon /> : undefined}
                                                    className={
                                                        picked ? undefined : "nav-tag-suggest"
                                                    }
                                                    aria-pressed={picked}
                                                    aria-label={`添加标签 ${tag}`}
                                                    onClick={() => togglePicked(tag)}
                                                />
                                            );
                                        })}
                                        {hidden > 0 && (
                                            <Chip
                                                label={showAllTags ? "收起" : `显示全部 ${allTags.length} 个`}
                                                size='small'
                                                variant='outlined'
                                                className='nav-tag-suggest'
                                                aria-label={
                                                    showAllTags
                                                        ? "收起标签列表"
                                                        : `显示全部 ${allTags.length} 个标签`
                                                }
                                                onClick={() => setShowAllTags(v => !v)}
                                            />
                                        )}
                                    </Box>
                                )}

                                {recommended.length > 0 && (
                                    <Box
                                        className='nav-tag-suggest-group'
                                        data-kind='recommend'
                                        sx={{
                                            display: "flex",
                                            flexWrap: "wrap",
                                            alignItems: "center",
                                            gap: 0.5,
                                        }}
                                    >
                                        <span className='nav-tag-suggest-label'>推荐</span>
                                        {recommended.map(tag => {
                                            const picked = pickedTags.includes(tag);
                                            return (
                                                <Chip
                                                    key={tag}
                                                    label={tag}
                                                    size='small'
                                                    variant={picked ? "filled" : "outlined"}
                                                    color={picked ? "primary" : "default"}
                                                    icon={picked ? <CheckCircleIcon /> : undefined}
                                                    className={
                                                        picked ? undefined : "nav-tag-suggest"
                                                    }
                                                    aria-pressed={picked}
                                                    aria-label={`添加推荐标签 ${tag}`}
                                                    onClick={() => togglePicked(tag)}
                                                />
                                            );
                                        })}
                                    </Box>
                                )}
                            </Box>
                        )}
                        <Typography
                            variant='caption'
                            sx={{
                                color: 'text.secondary',
                                display: 'block',
                                mt: 1
                            }}>
                            点「常用 / 推荐」里的标签会填进输入框（再点一次取消），填完还能手改；
                            也可以自己输入，逗号分隔一次加多个。
                        </Typography>
                    </Box>
                </DialogContent>
                <DialogActions sx={dialogActionsSx}>
                    <Button size='small' color='inherit' variant='outlined' onClick={() => setTagOpen(false)}>
                        取消
                    </Button>
                    <Button
                        size='small'
                        variant='contained'
                        onClick={submitTags}
                        disabled={tagging}
                        className='nav-tag-submit'
                    >
                        {tagging ? "添加中…" : "添加标签"}
                    </Button>
                </DialogActions>
            </Dialog>
        </>
    );
}
