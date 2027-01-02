// 备注放大编辑弹窗（阶段 1 从 SiteSettingsModal.tsx 纯提取）：
// 放在主 Dialog 外面，关掉大窗不会顺手把设置也关掉；共用 formData.notes，不做第二份状态。
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, TextField } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { dialogActionsSx, dialogContentSx, dialogTitleSx } from "../dialogShell";

export interface NotesExpandedDialogProps {
    open: boolean;
    notes: string;
    paper: object;
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
    onClose: () => void;
    onSave: () => void;
}

export default function NotesExpandedDialog({
    open,
    notes,
    paper,
    onChange,
    onClose,
    onSave,
}: NotesExpandedDialogProps) {
    return (
        <Dialog
            open={open}
            onClose={onClose}
            fullWidth
            maxWidth='sm'
            slotProps={{ paper }}
        >
            <DialogTitle sx={{ ...dialogTitleSx, justifyContent: "space-between" }}>
                备注
                <IconButton
                    aria-label='关闭'
                    onClick={onClose}
                    size='small'
                >
                    <CloseIcon fontSize='small' />
                </IconButton>
            </DialogTitle>
            <DialogContent sx={dialogContentSx}>
                <TextField
                    id='notes-expanded'
                    name='notes'
                    // 故意不给 label：窗口标题已经是「备注」了，再挂一个就成了重复标签，
                    // 而且 autoFocus 时 label 的收缩动画容易和 placeholder 叠字（真踩到过）。
                    // 可见标签由 DialogTitle 承担，这里补 aria-label 保住语义。
                    slotProps={{ htmlInput: { "aria-label": "备注" } }}
                    multiline
                    // 「放大」的实现就是**行数多**，不是把 textarea 硬拉高。
                    // 之前试过给 textarea / InputBase 设 `height: 100%`，结果内容
                    // 垂直居中、光标落在框中间、上下打不了字（用户报过两次）——
                    // 那是硬拉 textarea 的副作用。rows 可预测：框从顶部开始，占多高一目了然。
                    rows={20}
                    // 定高之后输入框要吃掉多出来的那截，否则备注框下面空一大块，
                    // 看起来完全不像「放大」了。
                    // ⚠️ 只写 flex:1 不够 —— 那只能撑开 FormControl，textarea 在
                    // InputBase 内部有自己的高度，必须连它一起设成 100%。
                    fullWidth
                    value={notes}
                    onChange={onChange}
                    placeholder='可选的私人备注'
                    variant='outlined'
                    size='small'
                    // 打开就把光标放进去接着写，不用再点一下
                    autoFocus
                />
            </DialogContent>
            <DialogActions sx={dialogActionsSx}>
                <Button onClick={onSave} variant='contained' color='primary'>
                    保存
                </Button>
            </DialogActions>
        </Dialog>
    );
}
