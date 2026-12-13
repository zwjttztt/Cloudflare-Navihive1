// src/components/navigationCenter/panels/DataSafetyPanel.tsx
// 中心里的「备份与恢复」面板（2026-12-13 用户定案 A）：只留「备份与恢复」。
//
// 回收站与保留策略已迁到「数据与维护」：它们属于「清理/维护」一侧，
// 且那一屏本来就有保存按钮，顺带修掉保留策略“改完没处存”的缺陷。
// id 仍是 backup，外部深链（打开备份）不用改。
//
// 2026-12-13（用户反馈）：删掉面板内的重复小节标题 —— 外壳已经渲染了
// 「备份与恢复」主标题，面板里再画一行同名的 SectionHeading 是纯重复；
// 面板描述行也一并去掉（model.ts 里该屏 description 置空），正文直接从页签开始。
//
// ⚠️ 懒加载面板块：只能被 NavigationCenterDialog 用 lazy(() => import(...)) 引入。
import BackupBody from "./BackupPanel";
import type { BackupCenterPanelProps } from "./BackupPanel";

export interface DataSafetyPanelProps {
    backup: BackupCenterPanelProps;
}

export default function DataSafetyPanel({ backup }: DataSafetyPanelProps) {
    return <BackupBody {...backup} />;
}
