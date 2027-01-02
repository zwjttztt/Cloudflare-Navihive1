// 站点列表顶栏的 actions 组合（阶段 1 从 App.tsx 纯提取）：
// 搜索框 / 窄桌面分组入口 / 显示控制 / 顶栏主操作区。
// 各子组件 props 直接从组件自身派生类型，接线与 DOM 顺序原样保留。
import { Box, type SxProps, type Theme } from "@mui/material";
import HeaderSearchBox, { type HeaderSearchBoxProps } from "../HeaderSearchBox";
import HeaderGroupsButton, { type HeaderGroupsButtonProps } from "../HeaderGroupsButton";
import DisplayControls, { type DisplayControlsProps } from "../DisplayControls";
import HeaderActionsSlot, { type HeaderActionsSlotProps } from "../HeaderActionsSlot";
import { SortMode } from "../../constants";

export interface AppHeaderActionsProps {
    sortMode: SortMode;
    headerCompact: boolean;
    headerSearchSlotSx: SxProps<Theme>;
    search: Omit<
        HeaderSearchBoxProps,
        "headerCompact" | "semantic"
    >;
    semantic: HeaderSearchBoxProps["semantic"];
    groupsButton: HeaderGroupsButtonProps;
    display: DisplayControlsProps;
    actions: HeaderActionsSlotProps;
}

export default function AppHeaderActions({
    sortMode,
    headerCompact,
    headerSearchSlotSx,
    search,
    semantic,
    groupsButton,
    display,
    actions,
}: AppHeaderActionsProps) {
    return (
        <>
            {sortMode === SortMode.None && (
                <Box className='nav-header-search' sx={headerSearchSlotSx}>
                    <HeaderSearchBox {...search} headerCompact={headerCompact} semantic={semantic} />
                </Box>
            )}
            {/* 窄桌面（900~1343px）的分组入口：这一段左栏没有、底栏也没有 */}
            {sortMode === SortMode.None && <HeaderGroupsButton {...groupsButton} />}
            {/* 显示控制：星标 / 当前视图（点开是密度与主题）/ 多选。
                紧跟搜索：这几项都属于「当下怎么看这个列表」 */}
            {sortMode === SortMode.None && <DisplayControls {...display} />}
            <HeaderActionsSlot {...actions} />
        </>
    );
}
