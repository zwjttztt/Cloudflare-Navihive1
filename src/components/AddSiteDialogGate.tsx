// 「新增网站」弹窗的懒加载装配层（阶段 1 从 App.tsx 下沉）：
// AI 补全状态机（useNewSiteAiAssist）只服务这个弹窗，收进本懒块后
// App 首屏不必常驻那份超时 / 请求号防串台逻辑。
import { lazy, type ComponentProps } from "react";
import {
    useNewSiteAiAssist,
    type UseNewSiteAiAssistParams,
} from "../hooks/useNewSiteAiAssist";

const AddSiteDialog = lazy(() => import("./AddSiteDialog"));

export interface AddSiteDialogGateProps
    extends Omit<
        ComponentProps<typeof AddSiteDialog>,
        "aiBusy" | "aiMessage" | "aiMessageError" | "onAiComplete" | "onClose"
    >,
        UseNewSiteAiAssistParams {}

export default function AddSiteDialogGate({
    siteAi,
    newSite,
    setNewSite,
    groupNames,
    allTags,
    openAddSite,
    closeAddSite,
    ...dialog
}: AddSiteDialogGateProps) {
    const {
        aiBusy,
        aiMessage,
        aiMessageError,
        handleAiComplete,
        handleCloseAddSiteWithAiReset,
    } = useNewSiteAiAssist({
        siteAi,
        newSite,
        setNewSite,
        groupNames,
        allTags,
        openAddSite,
        closeAddSite,
    });
    return (
        <AddSiteDialog
            {...dialog}
            onClose={handleCloseAddSiteWithAiReset}
            aiBusy={aiBusy}
            aiMessage={aiMessage}
            aiMessageError={aiMessageError}
            onAiComplete={() => { void handleAiComplete(); }}
        />
    );
}
