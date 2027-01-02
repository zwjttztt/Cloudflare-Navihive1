// 分组头部的工具条（阶段 1 从 GroupCard.tsx 纯提取）：
// 清空最近 / 编辑态「添加卡片 + 保存顺序」/ 多选「全选本组」/ 常规「添加卡片 + 更多菜单」。
// DOM、className、aria-label、菜单项与事件保持原样。
import { Box, Button, IconButton, Menu, MenuItem } from "@mui/material";
import SortIcon from "@mui/icons-material/Sort";
import SaveIcon from "@mui/icons-material/Save";
import AddIcon from "@mui/icons-material/Add";
import EditIcon from "@mui/icons-material/Edit";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import DeleteSweepIcon from "@mui/icons-material/DeleteSweep";
import ShareIcon from "@mui/icons-material/Share";
import type { Site } from "../../API/http";

/** 虚拟「最近访问」分组的 id（本地统计出来，不存在于数据库） */
const RECENT_GROUP_ID = -1;

export interface GroupCardToolbarProps {
    groupName: string;
    groupId: number;
    sortMode: "None" | "GroupSort" | "SiteSort";
    selectMode: boolean;
    canManageGroup: boolean;
    isCurrentEditingGroup: boolean;
    toolsAnchor: HTMLElement | null;
    setToolsAnchor: (anchor: HTMLElement | null) => void;
    orderedSites: Site[];
    selectedSet: Set<number>;
    onToggleSelect?: (siteId: number) => void;
    onClearRecent: () => void;
    onSaveSiteOrder: () => void;
    onAddSite?: (groupId: number) => void;
    onStartSiteSort: (groupId: number) => void;
    onEditClick: () => void;
    hasGroupEdit: boolean;
    onShareGroup?: (groupId: number) => void;
}

export default function GroupCardToolbar({
    groupName,
    groupId,
    sortMode,
    selectMode,
    canManageGroup,
    isCurrentEditingGroup,
    toolsAnchor,
    setToolsAnchor,
    orderedSites,
    selectedSet,
    onToggleSelect,
    onClearRecent,
    onSaveSiteOrder,
    onAddSite,
    onStartSiteSort,
    onEditClick,
    hasGroupEdit,
    onShareGroup,
}: GroupCardToolbarProps) {
    return (
        <Box
            role='group'
            aria-label={`${groupName} 分组操作`}
            className={
                sortMode === "None" && !selectMode
                    ? "nav-group-tools"
                    : "nav-group-tools nav-group-tools-active"
            }
            sx={{
                display: 'flex',
                flexDirection: { xs: 'row', sm: 'row' },
                gap: 1,
                width: { xs: '100%', sm: 'auto' },
                flexWrap: 'wrap',
                justifyContent: { xs: 'flex-start', sm: 'flex-end' }
            }}
        >
            {/* 「最近访问」是本地统计出来的名单，只给一个一键清空 */}
            {sortMode === "None" && groupId === RECENT_GROUP_ID ? (
                <Button
                    variant='outlined'
                    color='primary'
                    size='small'
                    startIcon={<DeleteSweepIcon />}
                    onClick={onClearRecent}
                    sx={{
                        minWidth: "auto",
                        fontSize: { xs: "0.75rem", sm: "0.875rem" },
                    }}
                >
                    清空
                </Button>
            ) : isCurrentEditingGroup ? (
                <>
                    {/* 编辑态把「新增」一并摆出来：改顺序时最常见的下一步就是补卡片 */}
                    {onAddSite && (
                        <Button
                            variant='outlined'
                            color='primary'
                            size='small'
                            className='nav-add-site-btn'
                            startIcon={<AddIcon />}
                            onClick={() => onAddSite(groupId)}
                            sx={{
                                minWidth: 'auto',
                                fontSize: { xs: '0.75rem', sm: '0.875rem' }
                            }}
                        >
                            添加卡片
                        </Button>
                    )}
                    <Button
                        variant='contained'
                        color='primary'
                        size='small'
                        startIcon={<SaveIcon />}
                        onClick={onSaveSiteOrder}
                        sx={{
                            minWidth: 'auto',
                            fontSize: { xs: '0.75rem', sm: '0.875rem' }
                        }}
                    >
                        保存顺序
                    </Button>
                </>
            ) : selectMode && canManageGroup ? (
                <Button
                    variant='outlined'
                    color='primary'
                    size='small'
                    className='nav-select-group-btn'
                    onClick={() => {
                        const ids = orderedSites
                            .map(site => site.id)
                            .filter((id): id is number => typeof id === "number");
                        const allSelected =
                            ids.length > 0 && ids.every(id => selectedSet.has(id));
                        ids.forEach(id => {
                            if (allSelected === selectedSet.has(id)) {
                                onToggleSelect?.(id);
                            }
                        });
                    }}
                    sx={{
                        minWidth: "auto",
                        fontSize: { xs: "0.75rem", sm: "0.875rem" },
                    }}
                >
                    {orderedSites.length > 0 &&
                    orderedSites.every(site => selectedSet.has(site.id as number))
                        ? "取消本组"
                        : "全选本组"}
                </Button>
            ) : (
                sortMode === "None" && canManageGroup && !selectMode && (
                    <>
                        {onAddSite && (
                            <Button
                                variant='text'
                                color='primary'
                                size='small'
                                onClick={() => onAddSite(groupId)}
                                startIcon={<AddIcon />}
                                sx={{
                                    minWidth: 'auto',
                                    fontSize: { xs: '0.75rem', sm: '0.875rem' },
                                    // 分组头有 4% 强调色淡底，primary.main 只有 4.38:1；
                                    // 用项目里那枚「淡底上的强调文字」token。
                                    color: "var(--accent-on-wash)",
                                }}
                            >
                                添加卡片
                            </Button>
                        )}
                        <IconButton
                            className='nav-group-more'
                            color='primary'
                            size='small'
                            aria-label='更多分组操作'
                            aria-haspopup='menu'
                            aria-expanded={Boolean(toolsAnchor)}
                            onClick={event => setToolsAnchor(event.currentTarget)}
                            sx={{ alignSelf: 'center' }}
                        >
                            <MoreHorizIcon fontSize='small' />
                        </IconButton>
                        <Menu
                            anchorEl={toolsAnchor}
                            open={Boolean(toolsAnchor)}
                            onClose={() => setToolsAnchor(null)}
                            slotProps={{ list: { "aria-label": `${groupName} 更多操作`, dense: true } }}
                        >
                            <MenuItem
                                onClick={() => {
                                    setToolsAnchor(null);
                                    onStartSiteSort(groupId);
                                }}
                            >
                                <SortIcon fontSize='small' sx={{ mr: 1 }} />
                                排序
                            </MenuItem>
                            {hasGroupEdit && (
                                <MenuItem
                                    onClick={() => {
                                        setToolsAnchor(null);
                                        onEditClick();
                                    }}
                                >
                                    <EditIcon fontSize='small' sx={{ mr: 1 }} />
                                    编辑分组
                                </MenuItem>
                            )}
                            {onShareGroup && (
                                <MenuItem
                                    data-group-share-entry='1'
                                    onClick={() => {
                                        setToolsAnchor(null);
                                        onShareGroup(groupId);
                                    }}
                                >
                                    <ShareIcon fontSize='small' sx={{ mr: 1 }} />
                                    分享分组
                                </MenuItem>
                            )}
                        </Menu>
                    </>
                )
            )}
        </Box>
    );
}
