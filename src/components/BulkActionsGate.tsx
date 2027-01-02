// 批量操作懒装配层（阶段 1 从 App.tsx / OverlayHost 下沉）：
// 只有在多选模式或批量删除确认打开时才挂载 —— 整组批量动作（加星 / 打标签 /
// 移动分组 / 删除 + 撤销）连同批量条、删除确认框一起按需下载，首屏不再为它们付字节。
import { Suspense, lazy } from "react";
import ConfirmDialog from "./ConfirmDialogGate";
import { useBulkActions, type BulkActionsParams } from "../hooks/useBulkActions";
import type { GroupWithSites } from "../types";

const BulkActionBar = lazy(() => import("./BulkActionBar"));

export interface BulkActionsGateProps {
    /** 批量动作需要的窄接口依赖（App 只负责把已有状态与回调喂进来） */
    actions: BulkActionsParams;
    /** 批量操作条：动作回调在本懒块里算，App 只给展示数据与维护入口 */
    bulkBar: {
        visible: boolean;
        count: number;
        groups: GroupWithSites[];
        allTags: string[];
        onNormalizeUrls?: () => void;
        onRecheck?: () => void;
        onMarkAlive?: () => void;
        onRefreshIcons?: () => void;
        onFinish: () => void;
        onExit: () => void;
    };
    /** 批量删除确认是否打开（状态留在 useMultiSelect，退出多选时确认框不丢） */
    bulkDeleteOpen: boolean;
}

export default function BulkActionsGate({
    actions,
    bulkBar,
    bulkDeleteOpen,
}: BulkActionsGateProps) {
    const { bulkStar, bulkTag, bulkMove, bulkDelete } = useBulkActions(actions);
    const { setBulkDeleteOpen } = actions;

    return (
        <>
            {bulkBar.visible && (
                // lazy 组件必须自己有一层 Suspense，否则 React 会往上找、找不到就报错。
                // fallback 给 null：批量条只在勾了卡片后出现，晚一帧比首屏多背字节划算。
                <Suspense fallback={null}>
                    <BulkActionBar
                        count={bulkBar.count}
                        groups={bulkBar.groups.map(group => ({
                            id: group.id,
                            name: group.name,
                        }))}
                        allTags={bulkBar.allTags}
                        onStar={bulkStar}
                        onTag={bulkTag}
                        onMove={groupId => { void bulkMove(groupId); }}
                        onDelete={() => {
                            if (bulkBar.count === 0) return;
                            setBulkDeleteOpen(true);
                        }}
                        onNormalizeUrls={bulkBar.onNormalizeUrls}
                        onRecheck={bulkBar.onRecheck}
                        onMarkAlive={bulkBar.onMarkAlive}
                        onRefreshIcons={bulkBar.onRefreshIcons}
                        onFinish={bulkBar.onFinish}
                        onExit={bulkBar.onExit}
                    />
                </Suspense>
            )}

            {/* 批量删除确认：删完同样可以在提示条上点「撤销」 */}
            <ConfirmDialog
                open={bulkDeleteOpen}
                title={`删除选中的 ${bulkBar.count} 个网站？`}
                description={
                    <span>
                        会先进入回收站（可在「设置 → 回收站」中恢复），也可以在提示条上点「撤销」直接还原；
                        站点上保存的账号密码会一并删除。批量操作前建议先到「设置 → 备份与恢复」导出一份备份。
                    </span>
                }
                confirmText='删除'
                danger
                onConfirm={() => { void bulkDelete(); }}
                onClose={() => setBulkDeleteOpen(false)}
            />
        </>
    );
}
