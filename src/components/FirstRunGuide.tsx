// src/components/FirstRunGuide.tsx
// 首运行向导：登录后、库里还没有任何分组时弹一次。
//
// 为什么只做「导入 / 新建分组 / 备份提示」三件事：新用户第一步不是「逛功能」，
// 而是「把已有书签搬进来」。按钮直接复用现有入口，不在这里复制表单。
//
// 不自动弹第二遍：关闭/操作后写 localStorage 标记；即使以后把分组删空，
// 也不该再被当成第一次使用（否则清理数据会被弹窗打断）。
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from "@mui/material";
import DialogCloseButton from "./DialogCloseButton";
import { dialogActionsSx, dialogContentSx, dialogTitleSx } from "./dialogShell";

export interface FirstRunGuideProps {
    open: boolean;
    /** 打开现有的书签导入弹窗 */
    onImport: () => void;
    /** 打开现有的「新建分组」弹窗 */
    onAddGroup: () => void;
    /** 关闭并写一次性标记 */
    onDismiss: () => void;
}

const STEPS = [
    { n: 1, title: "导入浏览器书签", desc: "支持 Chrome / Edge / Safari 导出的 HTML，自动按文件夹建分组。" },
    { n: 2, title: "建一个自己的分组", desc: "从空白开始也行：先建分组，再往里加网站。" },
    { n: 3, title: "设置备份", desc: "在「更多 → 备份」里配置 WebDAV，笔记和导航一起备份。" },
];

export default function FirstRunGuide({ open, onImport, onAddGroup, onDismiss }: FirstRunGuideProps) {
    return (
        <Dialog open={open} onClose={onDismiss} maxWidth='sm' fullWidth aria-labelledby='first-run-title'>
            <DialogTitle id='first-run-title' sx={dialogTitleSx}>
                三步搭好你的导航页
                <DialogCloseButton onClose={onDismiss} />
            </DialogTitle>
            <DialogContent sx={dialogContentSx}>
                <Stack spacing={1.75} sx={{ pt: 0.5 }}>
                    {STEPS.map(step => (
                        <Box key={step.n} sx={{ display: "flex", gap: 1.5, alignItems: "flex-start" }}>
                            <Box
                                aria-hidden
                                sx={{
                                    width: 24,
                                    height: 24,
                                    borderRadius: "50%",
                                    flexShrink: 0,
                                    display: "grid",
                                    placeItems: "center",
                                    fontSize: 12,
                                    fontWeight: 600,
                                    bgcolor: "action.selected",
                                    color: "text.primary",
                                }}
                            >
                                {step.n}
                            </Box>
                            <Box sx={{ minWidth: 0 }}>
                                <Typography variant='body2' sx={{ fontWeight: 600 }}>
                                    {step.title}
                                </Typography>
                                <Typography variant='caption' color='text.secondary'>
                                    {step.desc}
                                </Typography>
                            </Box>
                        </Box>
                    ))}
                </Stack>
            </DialogContent>
            <DialogActions sx={{ ...dialogActionsSx, flexWrap: "wrap", gap: 1 }}>
                <Button onClick={onDismiss} color='inherit'>
                    稍后再说
                </Button>
                <Button onClick={onAddGroup} variant='outlined'>
                    新建分组
                </Button>
                <Button onClick={onImport} variant='contained'>
                    导入书签
                </Button>
            </DialogActions>
        </Dialog>
    );
}
