// src/components/navigationCenter/panels/ConfigPanel.tsx
// 「全站设置」两个面板（懒加载面板块）：只做一层转发，业务体在 ConfigPanelBody。
// ⚠️ 只允许被 NavigationCenterDialog 用 lazy import 引入，静态 import 会把它焊进首屏。
//
// 业务本体现在**只做内嵌面板**（section 必填、无自带 Dialog 外壳），所以这里只按
// section 分叉即可 —— 独立弹窗那条路径已删除，不再需要 withDialog 压制。
//
// 为什么两个面板挤在同一个文件：它们共用同一份业务体（ConfigPanelBody 的
// ConfigPanel），只在 `section` 上分叉。两个 lazy 入口指向**同一个模块**，
// 打包器只会出**一个** chunk —— 拆成两个文件会把这个大块复制两份进两个 chunk，
// 首屏预算经不起这种手滑。
import Box from "@mui/material/Box";
import { ConfigPanel as ConfigPanelBody, type ConfigPanelProps } from "../../ConfigPanelBody";
import { useClientErrorAlert } from "../../../hooks/useClientErrorAlert";
import RecycleBody from "./RecyclePanel";
import RetentionPolicySection from "../../RetentionPolicySection";
import { SectionHeading } from "../../dialogSection";
import type { RecycleCenterPanelProps } from "./RecyclePanel";
/** 中心侧传入的 props：section 由下面两个转发件各自补上，所以这里去掉它 */
export type ConfigCenterPanelProps = Omit<ConfigPanelProps, "section">;

/** 外观与搜索（原「全站设置」第一张 Tab） */
export function ConfigAppearancePanel(props: ConfigCenterPanelProps) {
    return <ConfigPanelBody {...props} section='appearance' />;
}

/** 数据与维护（离线 / 同步 / 维护 + 回收站 + 保留策略 + 版本升级） */
export type ConfigDataPanelProps = ConfigCenterPanelProps & {
    /** 回收站（2026-12-13 从「数据安全」迁入；不传则不渲染这一节） */
    recycle?: RecycleCenterPanelProps;
};

export function ConfigDataPanel({ api, isSiteOwner = true, recycle, ...rest }: ConfigDataPanelProps) {
    // 「前端错误提醒」的拉取放在这一层（39.4.0）：只在这个面板里显示的东西，
    // 挂在 App 上等于让首屏白背一个 hook + 判定函数；放这儿就跟着面板一起懒加载。
    const alert = useClientErrorAlert(api!, Boolean(api) && isSiteOwner);
    // 回收站 + 保留策略：都插在保存条之前，和「数据与维护」共用同一份草稿与提交入口。
    const afterSections = (
        <>
            {recycle && (
                <Box id='cfg-recycle'>
                    <SectionHeading title='回收站' sx={{ mb: 1.5 }} />
                    <RecycleBody {...recycle} />
                </Box>
            )}
            <RetentionPolicySection
                tempConfigs={rest.tempConfigs}
                onConfigInputChange={rest.onConfigInputChange}
                isSiteOwner={isSiteOwner}
            />
        </>
    );
    return (
        <ConfigPanelBody
            {...rest}
            api={api}
            isSiteOwner={isSiteOwner}
            clientErrorAlert={alert}
            afterSections={afterSections}
            section='data'
        />
    );
}
