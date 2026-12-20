// src/components/settingsWorkspace/WorkspaceStickyTop.tsx
// 设置中心统一的「吸顶顶栏」：页签 / 分段控件 / 锚点条都套这一层，
// 保证位置、底色、描边、高度一致（外观与搜索、统计、备份、数据与维护、账号）。
//
// 为什么必须不透明底 + 下描边：内容从下面滚过时，半透明底会把表单文字叠在
// 页签上；描边则是“顶栏结束、内容开始”的唯一结构线，不能再靠阴影。
import Box from "@mui/material/Box";
import type { SxProps, Theme } from "@mui/material/styles";
import type { ReactNode } from "react";

export interface WorkspaceStickyTopProps {
    children: ReactNode;
    className?: string;
    /** 覆盖默认内边距 / 高度等；数组形式后写覆盖前写 */
    sx?: SxProps<Theme>;
}

export default function WorkspaceStickyTop({ children, className, sx }: WorkspaceStickyTopProps) {
    return (
        <Box
            className={className}
            sx={[
                {
                    position: "sticky",
                    top: 0,
                    zIndex: 3,
                    flexShrink: 0,
                    display: "flex",
                    alignItems: "center",
                    minHeight: 40,
                    px: 2,
                    bgcolor: "background.paper",
                    borderBottom: "1px solid",
                    borderColor: "divider",
                },
                ...(Array.isArray(sx) ? (sx as SxProps<Theme>[]) : sx ? [sx] : []),
            ] as SxProps<Theme>}
        >
            {children}
        </Box>
    );
}

/** 顶栏里的 MUI Tabs 统一规格：占满宽度、40px 高、不加大写 */
export const workspaceTabsSx: SxProps<Theme> = {
    width: "100%",
    minHeight: 40,
    "& .MuiTab-root": {
        minHeight: 40,
        textTransform: "none",
        fontSize: 13.5,
    },
};
