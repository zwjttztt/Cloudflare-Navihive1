// 站点列表的筛选 / 结果计数 / 搜索分面组合（阶段 1 从 App.tsx 纯提取）：
// 三块条件渲染与原有顺序一字未改；各子组件 props 从组件自身派生类型。
import { lazy, type ComponentProps } from "react";
import ChunkBoundary from "../ChunkBoundary";
import SearchStatusLine from "../SearchStatusLine";
import SearchFacets from "../SearchFacets";
import { SortMode } from "../../constants";

const TagBar = lazy(() => import("../TagBar"));

type TagBarProps = ComponentProps<typeof TagBar>;
type StatusProps = ComponentProps<typeof SearchStatusLine>;
type FacetsProps = ComponentProps<typeof SearchFacets>;

export interface AppFiltersBarProps {
    sortMode: SortMode;
    loading: boolean;
    allTags: string[];
    deadCount: number;
    starFilter: boolean;
    activeTags: string[];
    tagBar: Omit<TagBarProps, "tags" | "deadCount" | "starFilter" | "activeTags">;
    status: StatusProps;
    facets: FacetsProps | null;
}

export default function AppFiltersBar({
    sortMode,
    loading,
    allTags,
    deadCount,
    starFilter,
    activeTags,
    tagBar,
    status,
    facets,
}: AppFiltersBarProps) {
    return (
        <>
            {/* 标签筛选栏：有用过的标签、或检出失效链接时才出现 */}
            {sortMode === SortMode.None &&
                !loading &&
                (allTags.length > 0 || deadCount > 0 || starFilter) && (
                    <ChunkBoundary>
                        <TagBar
                            {...tagBar}
                            tags={allTags}
                            deadCount={deadCount}
                            starFilter={starFilter}
                            activeTags={activeTags}
                        />
                    </ChunkBoundary>
                )}

            {/* 结果计数：搜索框在上方标题栏里，这里只保留一行轻提示 */}
            <SearchStatusLine {...status} />

            {/* 搜索分面（2026-12-20）：有搜索词且算出了分面才显示；
                只在正常浏览模式出现 —— 排序模式里没有「结果」可筛。 */}
            {sortMode === SortMode.None && facets && <SearchFacets {...facets} />}
        </>
    );
}
