// 标签管理弹窗的懒加载装配层（阶段 1 从 App.tsx 下沉）：
// 重命名 / 合并后的整份写回与撤销（useTagOpsActions）只服务这个弹窗。
import { lazy, type ComponentProps } from "react";
import { useTagOpsActions, type TagOpsActionsParams } from "../hooks/useTagOpsActions";

const TagManagerDialog = lazy(() => import("./TagManagerDialog"));

export interface TagManagerDialogGateProps
    extends Omit<
        ComponentProps<typeof TagManagerDialog>,
        "onRenameTag" | "onMergeTags"
    >,
        Pick<TagOpsActionsParams, "applyTagOps" | "setActiveTags" | "notify"> {
    /** 站点 id -> 标签数组，供整份写回与撤销使用 */
    tagMap: TagOpsActionsParams["tags"];
}

export default function TagManagerDialogGate({
    tagMap,
    applyTagOps,
    setActiveTags,
    notify,
    ...dialog
}: TagManagerDialogGateProps) {
    const { renameTagWithUndo, mergeTagsWithUndo } = useTagOpsActions({
        tags: tagMap,
        applyTagOps,
        setActiveTags,
        notify,
    });
    return (
        <TagManagerDialog
            {...dialog}
            onRenameTag={renameTagWithUndo}
            onMergeTags={(sources, target) => mergeTagsWithUndo(sources, target)}
        />
    );
}
