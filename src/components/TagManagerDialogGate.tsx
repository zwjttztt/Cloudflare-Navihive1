// 标签管理弹窗的懒加载装配层（阶段 1 从 App.tsx 下沉）：
// 重命名 / 合并后的整份写回与撤销（useTagOpsActions）、删标签与撤销
// （useDeleteTagWithUndo）只服务这个弹窗。
import { lazy, type ComponentProps } from "react";
import { useTagOpsActions, type TagOpsActionsParams } from "../hooks/useTagOpsActions";
import {
    useDeleteTagWithUndo,
    type DeleteTagWithUndoParams,
} from "../hooks/useBulkActions";

const TagManagerDialog = lazy(() => import("./TagManagerDialog"));

export interface TagManagerDialogGateProps
    extends Omit<
        ComponentProps<typeof TagManagerDialog>,
        "onRenameTag" | "onMergeTags" | "onDeleteTag"
    >,
        Pick<TagOpsActionsParams, "applyTagOps" | "setActiveTags" | "notify">,
        Pick<DeleteTagWithUndoParams, "removeTagFromAll" | "addTagsToMany"> {
    /** 站点 id -> 标签数组，供整份写回与撤销使用 */
    tagMap: TagOpsActionsParams["tags"];
}

export default function TagManagerDialogGate({
    tagMap,
    applyTagOps,
    setActiveTags,
    removeTagFromAll,
    addTagsToMany,
    notify,
    ...dialog
}: TagManagerDialogGateProps) {
    const { renameTagWithUndo, mergeTagsWithUndo } = useTagOpsActions({
        tags: tagMap,
        applyTagOps,
        setActiveTags,
        notify,
    });
    const deleteTagWithUndo = useDeleteTagWithUndo({
        tags: tagMap,
        removeTagFromAll,
        addTagsToMany,
        setActiveTags,
        notify,
    });
    return (
        <TagManagerDialog
            {...dialog}
            onRenameTag={renameTagWithUndo}
            onMergeTags={(sources, target) => mergeTagsWithUndo(sources, target)}
            onDeleteTag={deleteTagWithUndo}
        />
    );
}
