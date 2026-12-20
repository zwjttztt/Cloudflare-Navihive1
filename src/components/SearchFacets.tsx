// src/components/SearchFacets.tsx
// 搜索分面栏（2026-12-20）：搜索时给一排可点的 facet —— 分组 / 标签 / 星标 / 失效。
//
// 位置：App 里紧挨 SearchStatusLine 下方，只在「有搜索词且有分面可给」时渲染。
// 每个 chip 都是**现有筛选状态的另一个入口**（不是新的一套筛选）：
//   · 分组 chip → groupFilter 单选（再点一次取消）；
//   · 标签 chip → toggleActiveTag（多选交集，语义与 TagBar 完全一致）；
//   · 星标 / 失效 chip → starFilter / deadOnly 开关；
//   · 末尾「清除分面」→ clearAllFilters（连同标签/星标/失效/分组一起清）。
// 计数一律来自 utils/searchFacets（**不随这些选择变化**，见该文件头注）。
//
// 可访问性：外层 role="group" + aria-label="搜索分面"；每个 chip 带 aria-pressed
// 反映选中态；都是 MUI Chip（ButtonBase，键盘 Tab 可达、Enter/Space 触发）。
// 布局：flex-wrap 换行，移动端不挤压（分组名过长时 Chip 自身截断省略）。
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import ClearIcon from "@mui/icons-material/Clear";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import BrokenImageIcon from "@mui/icons-material/BrokenImage";
import { matchesAnySelected } from "../utils/tagTree";
import type { SearchFacets as Facets } from "../utils/searchFacets";

export interface SearchFacetsProps {
    /** buildSearchFacets 的结果（已按当前查询命中集合算好，未叠 facet 筛选） */
    facets: Facets;
    /** 当前选中的分组 facet（单选；null = 未选） */
    groupFilter: number | null;
    onToggleGroup: (groupId: number) => void;
    activeTags: string[];
    onToggleTag: (tag: string) => void;
    starFilter: boolean;
    onToggleStar: () => void;
    deadOnly: boolean;
    onToggleDead: () => void;
    /** 清掉所有分面（= clearAllFilters） */
    onClearAll: () => void;
}

export default function SearchFacets({
    facets,
    groupFilter,
    onToggleGroup,
    activeTags,
    onToggleTag,
    starFilter,
    onToggleStar,
    deadOnly,
    onToggleDead,
    onClearAll,
}: SearchFacetsProps) {
    const hasFilter = groupFilter !== null || activeTags.length > 0 || starFilter || deadOnly;
    // 一样都拿不出来（例如查询零命中）就不画这一栏 —— 空壳栏比没有更让人困惑
    const nothing =
        facets.groups.length === 0 &&
        facets.tags.length === 0 &&
        facets.starred === 0 &&
        facets.dead === 0;
    if (nothing && !hasFilter) return null;

    return (
        <Box
            role='group'
            aria-label='搜索分面'
            data-search-facets
            sx={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 0.75,
                mt: -1.5,
                mb: 3,
            }}
        >
            {facets.groups.map(group => {
                const active = groupFilter === group.id;
                return (
                    <Chip
                        key={`group-${group.id}`}
                        label={`${group.name} ${group.count}`}
                        size='small'
                        variant={active ? "filled" : "outlined"}
                        color={active ? "primary" : "default"}
                        aria-pressed={active}
                        data-facet='group'
                        data-facet-id={String(group.id)}
                        data-active={active ? "true" : "false"}
                        onClick={() => onToggleGroup(group.id)}
                        sx={{ maxWidth: 200, fontWeight: 600 }}
                    />
                );
            })}

            {facets.tags.map(tag => {
                // 选中判定与 TagBar 同源：父级被选中时子级 chip 也亮
                const active = matchesAnySelected(tag.tag, activeTags);
                // ⚠️ 深层级用**完整路径**做可见文案（2026-12-20 QA）：只给末段的话
                // 「工作/项目A」与「家庭/项目A」会变成两个都叫「项目A」的 chip ——
                // 看名字分不清点的是哪支，点错才发现。一级标签没有层级，照旧显示原名。
                // title 仍给完整路径（悬停可读）；aria-pressed / data-facet-id / 点击语义不变。
                const visibleName = tag.depth > 1 ? tag.tag : tag.label;
                return (
                    <Chip
                        key={`tag-${tag.tag}`}
                        label={`${visibleName} ${tag.count}`}
                        title={tag.tag}
                        size='small'
                        variant={active ? "filled" : "outlined"}
                        color={active ? "primary" : "default"}
                        aria-pressed={active}
                        data-facet='tag'
                        data-facet-id={tag.tag}
                        data-active={active ? "true" : "false"}
                        onClick={() => onToggleTag(tag.tag)}
                        sx={{ maxWidth: 200 }}
                    />
                );
            })}

            <Chip
                icon={starFilter ? <StarIcon /> : <StarBorderIcon />}
                label={`星标 ${facets.starred}`}
                size='small'
                variant={starFilter ? "filled" : "outlined"}
                color={starFilter ? "primary" : "default"}
                aria-pressed={starFilter}
                disabled={facets.starred === 0 && !starFilter}
                data-facet='starred'
                data-active={starFilter ? "true" : "false"}
                onClick={onToggleStar}
            />

            <Chip
                icon={<BrokenImageIcon />}
                label={`失效 ${facets.dead}`}
                size='small'
                variant={deadOnly ? "filled" : "outlined"}
                color={deadOnly ? "error" : "default"}
                aria-pressed={deadOnly}
                disabled={facets.dead === 0 && !deadOnly}
                data-facet='dead'
                data-active={deadOnly ? "true" : "false"}
                onClick={onToggleDead}
            />

            {hasFilter && (
                <Chip
                    icon={<ClearIcon />}
                    label='清除分面'
                    size='small'
                    variant='outlined'
                    onClick={onClearAll}
                    data-facet='clear'
                    sx={{ color: "text.secondary" }}
                />
            )}
        </Box>
    );
}
