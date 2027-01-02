// 书签导入弹窗的懒加载装配层（阶段 1 从 App.tsx 下沉）：
// 写库过程（useBookmarkImport）只在用户真的打开导入弹窗并确认时才需要。
import { lazy, type ComponentProps } from "react";
import {
    useBookmarkImport,
    type UseBookmarkImportParams,
} from "../hooks/useBookmarkImport";

const BookmarkImportDialog = lazy(() => import("./BookmarkImportDialog"));

export interface BookmarkImportDialogGateProps
    extends Omit<ComponentProps<typeof BookmarkImportDialog>, "onImport">,
        UseBookmarkImportParams {}

export default function BookmarkImportDialogGate({
    api,
    groups,
    iconApi,
    refresh,
    onNotify,
    ...dialog
}: BookmarkImportDialogGateProps) {
    const { importBookmarks } = useBookmarkImport({
        api,
        groups,
        iconApi,
        refresh,
        onNotify,
    });
    return <BookmarkImportDialog {...dialog} groups={groups} onImport={importBookmarks} />;
}
