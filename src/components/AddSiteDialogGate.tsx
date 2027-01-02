// 「新增网站」弹窗的懒加载装配层（阶段 1）：
// 表单草稿 / 提交闸门（useAddSiteCreator）与 AI 补全状态机（useNewSiteAiAssist）
// 都只服务这个弹窗，整组收进本懒块；App 首屏只留一个打开请求（groupId + prefill）。
import { lazy } from "react";
import type { Site } from "../API/http";
import type { GroupWithSites } from "../types";
import type { SiteAi } from "../context/AiContext";
import type { NotifySeverity } from "../hooks/useNotify";
import {
    useAddSiteCreator,
    type AddSiteCreatorApi,
    type AddSiteRequest,
} from "../hooks/useAddSiteCreator";
import { useNewSiteAiAssist } from "../hooks/useNewSiteAiAssist";

const AddSiteDialog = lazy(() => import("./AddSiteDialog"));

export interface AddSiteDialogGateProps {
    /** 弹窗是否打开（外层 ChunkBoundary 的 when 同源） */
    open: boolean;
    /** 关弹窗 / 创建成功时同步通知外层收起懒块 */
    onClose: () => void;
    /** 本次打开的分组与站外预填（扩展深链 / bookmarklet） */
    request: AddSiteRequest | null;
    api: AddSiteCreatorApi;
    groupsRef: { current: GroupWithSites[] };
    groups: GroupWithSites[];
    allTags: string[];
    upsertSiteLocally: (site: Site) => void;
    guardDuplicate: (
        url: string | undefined,
        excludeId: number | undefined,
        run: () => void | Promise<void>
    ) => boolean;
    iconApi: string;
    siteAi: SiteAi;
    onError: (message: string) => void;
    onNotify: (message: string, level?: NotifySeverity) => void;
}

export default function AddSiteDialogGate({
    open,
    onClose,
    request,
    api,
    groupsRef,
    groups,
    allTags,
    upsertSiteLocally,
    guardDuplicate,
    iconApi,
    siteAi,
    onError,
    onNotify,
}: AddSiteDialogGateProps) {
    const creator = useAddSiteCreator({
        api,
        groupsRef,
        upsertSiteLocally,
        guardDuplicate,
        iconApi,
        onError,
        onNotify,
        initialRequest: request,
        onClose,
    });
    const {
        aiBusy, aiMessage, aiMessageError,
        handleAiComplete, handleCloseAddSiteWithAiReset,
    } = useNewSiteAiAssist({
        siteAi,
        newSite: creator.newSite,
        setNewSite: creator.setNewSite,
        groupNames: groups.map(g => g.name),
        allTags,
        openAddSite: creator.openAddSite,
        closeAddSite: onClose,
    });
    return (
        <AddSiteDialog
            open={open}
            site={creator.newSite}
            onInputChange={creator.handleSiteInputChange}
            showPassword={creator.showNewSitePassword}
            onTogglePassword={creator.setShowNewSitePassword}
            creating={creator.creatingSite}
            onFetchIcon={creator.handleFetchNewSiteIcon}
            onCreate={creator.handleCreateSite}
            ai={siteAi}
            onClose={handleCloseAddSiteWithAiReset}
            aiBusy={aiBusy}
            aiMessage={aiMessage}
            aiMessageError={aiMessageError}
            onAiComplete={() => { void handleAiComplete(); }}
        />
    );
}
