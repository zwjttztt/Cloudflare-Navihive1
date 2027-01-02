// App 的弹窗 / 全屏页挂载层（阶段 1 从 App.tsx 纯提取）：
// 这里挂的每一个组件本身已是 lazy，外面各自的 <ChunkBoundary when={...}> 与
// 开关条件一字未改 —— 只是把「开关 + 接线」从 App 主渲染树里挪出来，
// 让 App.tsx 只剩首屏骨架与状态编排。
import { lazy, type ComponentProps, type Dispatch, type SetStateAction } from "react";
import type { NavCenterDialogArgsForBundle, SiteSettingsInputs } from "../navCenterDialogProps";
import type { AddSiteDialogGateProps } from "../AddSiteDialogGate";
import ChunkBoundary from "../ChunkBoundary";

const AddSiteDialogGate = lazy(() => import("../AddSiteDialogGate"));
const AccountDialogGate = lazy(() => import("../AccountDialogGate"));
const NavCenterDialogBundle = lazy(() => import("../NavCenterDialogBundle"));
const ImportPreviewDialog = lazy(() => import("../ImportPreviewDialog"));
const EditGroupDialog = lazy(() => import("../EditGroupDialog"));
const DeleteAccountDialog = lazy(() => import("../DeleteAccountDialog"));
const NotesOverlay = lazy(() => import("../NotesOverlay"));
const NotesLoadingFallback = lazy(() => import("../NotesLoadingFallback"));

/** 与 App.tsx 的 aiAssistInputs 共用同一份窄接口类型 */
export type AiAssistInputs = Pick<
    AddSiteDialogGateProps,
    | "ai"
    | "siteAi"
    | "newSite"
    | "setNewSite"
    | "groupNames"
    | "allTags"
    | "openAddSite"
    | "closeAddSite"
>;

// 模块级稳定元素：每次重渲染新建 element 会让 Suspense 的 fallback 每次都换，
// 重新挂起时 zIndex:2000 的纯白骨架就会在笔记界面上重新闪一次（用户实测白块之一）。
const NOTES_LOADING_FALLBACK = <NotesLoadingFallback />;

type AccountProps = ComponentProps<typeof AccountDialogGate>;
type NotesProps = ComponentProps<typeof NotesOverlay>;
type ImportPreviewProps = ComponentProps<typeof ImportPreviewDialog>;
type DeleteAccountProps = ComponentProps<typeof DeleteAccountDialog>;
type AddSiteProps = ComponentProps<typeof AddSiteDialogGate>;

export interface AppDialogsLayerProps {
    api: NotesProps["api"];
    notify: NotesProps["onNotify"];
    handleError: NotesProps["onError"];
    handleLogout: AccountProps["onLogout"];
    closeAll: () => void;
    navCenterArgs: NavCenterDialogArgsForBundle;
    settingsInputs: SiteSettingsInputs;
    aiAssistInputs: AiAssistInputs;

    // 新建分组 / 新建卡片
    openAddGroup: boolean;
    handleCloseAddGroup: () => void;
    handleCreateGroup: (name: string) => unknown;
    openAddSite: boolean;
    onSiteInputChange: AddSiteProps["onInputChange"];
    showNewSitePassword: boolean;
    setShowNewSitePassword: Dispatch<SetStateAction<boolean>>;
    creatingSite: boolean;
    onFetchNewSiteIcon: AddSiteProps["onFetchIcon"];
    onCreateSite: AddSiteProps["onCreate"];

    // 账号管理 / 注销账号
    openAccount: boolean;
    setOpenAccount: Dispatch<SetStateAction<boolean>>;
    allSitesWithCreds: AccountProps["sites"];
    authUsername: string;
    authCurrentPassword: string;
    authNewPassword: string;
    setAuthUsername: Dispatch<SetStateAction<string>>;
    setAuthCurrentPassword: Dispatch<SetStateAction<string>>;
    setAuthNewPassword: Dispatch<SetStateAction<string>>;
    savingAuth: boolean;
    currentUser: AccountProps["currentUser"];
    recoveryConfigured: boolean;
    handleGenerateRecoveryKey: NonNullable<AccountProps["onGenerateRecoveryKey"]>;
    invite: AccountProps["invite"];
    handleCreateInvite: NonNullable<AccountProps["onCreateInvite"]>;
    sessions: AccountProps["sessions"];
    handleRevokeSession: NonNullable<AccountProps["onRevokeSession"]>;
    handleRevokeOthers: NonNullable<AccountProps["onRevokeOthers"]>;
    accountList: AccountProps["accounts"];
    exempt: NonNullable<AccountProps["onExemptUser"]>;
    inactivePolicy: AccountProps["inactivePolicy"] | null;
    handleSaveInactivePolicy: NonNullable<AccountProps["onSaveInactivePolicy"]>;
    handleSweepInactive: NonNullable<AccountProps["onSweepInactive"]>;
    setDeleteAccountOpen: Dispatch<SetStateAction<boolean>>;
    deleteAccountOpen: boolean;
    deleteAccountBusy: boolean;
    deleteAccountPassword: string;
    setDeleteAccountPassword: Dispatch<SetStateAction<string>>;
    deleteAccount: DeleteAccountProps["onConfirm"];

    // 导入预览 / 记事本
    importPreview: { data: ImportPreviewProps["data"]; overwrite?: boolean } | null;
    groups: ImportPreviewProps["current"];
    closeImportPreview: (data: ImportPreviewProps["data"]) => void;
    notesOpen: boolean;
    notesFocusId: number | null;
    notesSiteLinkApi: NotesProps["siteLinkApi"];
    setNotesOpen: Dispatch<SetStateAction<boolean>>;
    setNotesFocusId: Dispatch<SetStateAction<number | null>>;
    setNotesCount: NotesProps["onCountChange"];
}

export default function AppDialogsLayer({
    api,
    notify,
    handleError,
    handleLogout,
    closeAll,
    navCenterArgs,
    settingsInputs,
    aiAssistInputs,
    openAddGroup,
    handleCloseAddGroup,
    handleCreateGroup,
    openAddSite,
    onSiteInputChange,
    showNewSitePassword,
    setShowNewSitePassword,
    creatingSite,
    onFetchNewSiteIcon,
    onCreateSite,
    openAccount,
    setOpenAccount,
    allSitesWithCreds,
    authUsername,
    authCurrentPassword,
    authNewPassword,
    setAuthUsername,
    setAuthCurrentPassword,
    setAuthNewPassword,
    savingAuth,
    currentUser,
    recoveryConfigured,
    handleGenerateRecoveryKey,
    invite,
    handleCreateInvite,
    sessions,
    handleRevokeSession,
    handleRevokeOthers,
    accountList,
    exempt,
    inactivePolicy,
    handleSaveInactivePolicy,
    handleSweepInactive,
    setDeleteAccountOpen,
    deleteAccountOpen,
    deleteAccountBusy,
    deleteAccountPassword,
    setDeleteAccountPassword,
    deleteAccount,
    importPreview,
    groups,
    closeImportPreview,
    notesOpen,
    notesFocusId,
    notesSiteLinkApi,
    setNotesOpen,
    setNotesFocusId,
    setNotesCount,
}: AppDialogsLayerProps) {
    return (
        <>
            {/* 新增分组 / 新增站点：两个 lazy 弹窗各挂各的 ChunkBoundary。
                ⚠️ 原来挤在同一个 `when={openAddGroup || openAddSite}` / 同一个 Suspense 下：
                关掉其中一个时另一个仍被挂载，MUI Dialog 的退出过渡（~195ms）与
                ChunkBoundary 的 320ms 延迟卸载叠在一起，会在屏幕上留下一块
                MuiDialog-paper 的白色残影（用户实测「弹窗中部被大白块盖住」）。
                拆开之后 `when` 各自只认自己的开关，互不留残影。
                UNMOUNT_DELAY_MS 的语义不动。 */}
            <ChunkBoundary when={openAddGroup}>
                <EditGroupDialog
                    open={openAddGroup}
                    group={null}
                    mode='create'
                    onClose={handleCloseAddGroup}
                    onSave={group => { void handleCreateGroup(group.name); }}
                />
            </ChunkBoundary>

            <ChunkBoundary when={openAddSite}>
                <AddSiteDialogGate
                    open={openAddSite}
                    site={aiAssistInputs.newSite}
                    onInputChange={onSiteInputChange}
                    showPassword={showNewSitePassword}
                    onTogglePassword={setShowNewSitePassword}
                    creating={creatingSite}
                    onFetchIcon={onFetchNewSiteIcon}
                    onCreate={onCreateSite}
                    {...aiAssistInputs}
                />
            </ChunkBoundary>

            {/* 「设置」统一中心（2026-10-29）：桌面顶栏按钮与移动端底栏
                「更多」都开它。九个业务面板在它内部再分一层 lazy，所以这里
                只在 open 时挂载 —— 关着的时候连外壳那块都不下。 */}
            <ChunkBoundary when={navCenterArgs.open}>
                <NavCenterDialogBundle args={navCenterArgs} />
            </ChunkBoundary>

            {/* 账号管理：改账号密码 / 恢复密钥 / 邀请码 / 登录设备 / 注销。
                「注销当前账号」只给普通账号（2026-10-17 用户要求：站点所有者
                本人不提供该入口，后端 deleteAccount 对 owner 也一律拒绝）；
                「不活跃停用」同样对所有者不开放（后端扫描本就跳过 owner），
                普通账号仍会被自动治理。 */}
            <ChunkBoundary when={openAccount}>
                <AccountDialogGate
                    open={openAccount}
                    settingsInputs={settingsInputs}
                    onError={handleError}
                    onLogout={handleLogout}
                    onClose={() => setOpenAccount(false)}
                    sites={allSitesWithCreds}
                    auth={{
                        username: authUsername,
                        currentPassword: authCurrentPassword,
                        newPassword: authNewPassword,
                    }}
                    onAuthChange={(field, value) => {
                        if (field === "username") setAuthUsername(value);
                        else if (field === "currentPassword") setAuthCurrentPassword(value);
                        else setAuthNewPassword(value);
                    }}
                    saving={savingAuth}
                    currentUser={currentUser}
                    recoveryKeyConfigured={recoveryConfigured}
                    onGenerateRecoveryKey={handleGenerateRecoveryKey}
                    invite={invite}
                    onCreateInvite={handleCreateInvite}
                    sessions={sessions}
                    onRevokeSession={jti => void handleRevokeSession(jti)}
                    onRevokeOthers={() => void handleRevokeOthers()}
                    accounts={accountList}
                    onExemptUser={uid => void exempt(uid)}
                    inactivePolicy={inactivePolicy ?? undefined}
                    onSaveInactivePolicy={handleSaveInactivePolicy}
                    onSweepInactive={handleSweepInactive}
                    onDeleteAccount={
                        currentUser && currentUser.role !== "owner"
                            ? () => {
                                  closeAll();
                                  setOpenAccount(false);
                                  setDeleteAccountOpen(true);
                              }
                            : undefined
                    }
                />
            </ChunkBoundary>

            {/* 注销账号：二次确认 + 当前密码（入口在「账号与安全」，仅普通账号） */}
            <ChunkBoundary when={deleteAccountOpen}>
                <DeleteAccountDialog
                    open={deleteAccountOpen}
                    username={currentUser?.username}
                    busy={deleteAccountBusy}
                    password={deleteAccountPassword}
                    onPasswordChange={setDeleteAccountPassword}
                    onConfirm={() => void deleteAccount()}
                    onClose={() => {
                        if (deleteAccountBusy) return;
                        setDeleteAccountOpen(false);
                        setDeleteAccountPassword("");
                    }}
                />
            </ChunkBoundary>

            {/* 导入预览：恢复前先给用户看差异，勾选后才会真的写库 */}
            <ChunkBoundary when={importPreview !== null}>
                <ImportPreviewDialog
                    open={importPreview !== null}
                    data={importPreview?.data ?? null}
                    current={groups}
                    overwrite={importPreview?.overwrite ?? false}
                    onCancel={() => closeImportPreview(null)}
                    onConfirm={data => closeImportPreview(data)}
                />
            </ChunkBoundary>

            {/* 记事本：全屏独立页面（不是右侧抽屉），lazy 引入。
                ⚠️ 懒的是 **NotesOverlay** 而不是 NotesPage ——
                里面同时装着 useNotes 这个 hook 与视图，两者一起出首屏。 */}
            {notesOpen && (
                // 历史决策说明见 docs/app-design-notes.md#app-note-8
                <ChunkBoundary
                    when={notesOpen}
                    loadingFallback={NOTES_LOADING_FALLBACK}
                >
                    <NotesOverlay
                        api={api}
                        focusNoteId={notesFocusId ?? undefined}
                        siteLinkApi={notesSiteLinkApi}
                        onClose={() => {
                            setNotesOpen(false);
                            setNotesFocusId(null);
                        }}
                        onError={handleError}
                        onNotify={notify}
                        onCountChange={setNotesCount}
                        accountName={currentUser?.username}
                    />
                </ChunkBoundary>
            )}

        </>
    );
}
