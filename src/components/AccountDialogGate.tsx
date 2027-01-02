// 账号弹窗的懒加载装配层（阶段 1 从 App.tsx 下沉）：
// 「保存管理员账号 / 密码」依赖 useSiteSettings，与设置中心共用同一份 settingsInputs；
// 把写逻辑跟着弹窗一起按需装配，App 首屏就不必常驻这份控制器。
import { lazy, type ComponentProps } from "react";
import { useSiteSettings } from "../hooks/useSiteSettings";
import type { SiteSettingsInputs } from "./navCenterDialogProps";

const AccountDialog = lazy(() => import("./AccountDialog"));

export interface AccountDialogGateProps
    extends Omit<ComponentProps<typeof AccountDialog>, "onSaveAuth"> {
    settingsInputs: SiteSettingsInputs;
    onError: (message: string) => void;
    onLogout: () => void;
}

export default function AccountDialogGate({
    settingsInputs,
    onError,
    onLogout,
    ...props
}: AccountDialogGateProps) {
    const { handleSaveAuthCredentials } = useSiteSettings({
        ...settingsInputs,
        onError,
        onLogout,
    });
    return <AccountDialog {...props} onSaveAuth={() => { void handleSaveAuthCredentials(); }} />;
}
