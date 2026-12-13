// src/components/navigationCenter/panels/DataSafetyPanel.tsx
// 中心里的「备份与恢复」面板（2026-12-13 用户定案 A）：只留「备份与恢复」。
//
// 回收站与保留策略已迁到「数据与维护」：它们属于「清理/维护」一侧，
// 且那一屏本来就有保存按钮，顺带修掉保留策略“改完没处存”的缺陷。
// id 仍是 backup，外部深链（打开备份）不用改。
//
// ⚠️ 懒加载面板块：只能被 NavigationCenterDialog 用 lazy(() => import(...)) 引入。
import Box from "@mui/material/Box";
import BackupBody from "./BackupPanel";
import { SectionHeading } from "../../dialogSection";
import type { BackupCenterPanelProps } from "./BackupPanel";

export interface DataSafetyPanelProps {
    backup: BackupCenterPanelProps;
}

export default function DataSafetyPanel({ backup }: DataSafetyPanelProps) {
    return (
        <Box>
            <SectionHeading title='备份与恢复' sx={{ mb: 1.5 }} />
            <BackupBody {...backup} />
        </Box>
    );
}
