// src/components/navigationCenter/panels/HygienePanel.tsx
// 「站点整理」面板（2026-12-16 P2）：只做一层转发，业务体是 SiteHygieneDialog 里
// 导出的 SiteHygienePanel（中心内嵌版，无 Dialog 壳）。
// ⚠️ 只允许被 NavigationCenterDialog 用 lazy import 引入，静态 import 会焊进首屏。
import { SiteHygienePanel, type SiteHygienePanelProps } from "../../SiteHygieneDialog";

export type HygieneCenterPanelProps = SiteHygienePanelProps;

export default function HygienePanel(props: HygieneCenterPanelProps) {
    return <SiteHygienePanel {...props} />;
}
