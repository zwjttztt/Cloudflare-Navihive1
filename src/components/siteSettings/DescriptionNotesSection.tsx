// 网站设置主窗的「描述与备注」区块（阶段 1 从 SiteSettingsModal.tsx 纯提取）：
// 单行描述 + 两行备注与「放大编辑」入口，DOM 与事件保持原样。
import { IconButton, InputAdornment, TextField, Tooltip } from "@mui/material";
import FullscreenIcon from "@mui/icons-material/Fullscreen";
import { Section } from "../dialogSection";

export interface DescriptionNotesSectionProps {
    description: string;
    notes: string;
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
    onExpandNotes: () => void;
}

export default function DescriptionNotesSection({
    description,
    notes,
    onChange,
    onExpandNotes,
}: DescriptionNotesSectionProps) {
    return (
        <Section title='描述与备注'>
            {/* 网站描述：单行，长度与网站名称一致 */}
            <TextField
                id='description'
                name='description'
                label='网站描述'
                fullWidth
                value={description}
                onChange={onChange}
                placeholder='简短的网站描述'
                variant='outlined'
                size='small'
            />

            {/* 备注：放在网站描述下方。右侧放大按钮开大输入框（见 notesExpanded） */}
            <TextField
                id='notes'
                name='notes'
                label='备注'
                multiline
                rows={2}
                fullWidth
                value={notes}
                onChange={onChange}
                placeholder='可选的私人备注'
                variant='outlined'
                size='small'
                slotProps={{
                    input: {
                        endAdornment: (
                            <InputAdornment position='end'>
                                <Tooltip title='放大编辑'>
                                    <span>
                                        <IconButton
                                            size='small'
                                            edge='end'
                                            aria-label='放大编辑备注'
                                            onClick={onExpandNotes}
                                        >
                                            <FullscreenIcon fontSize='small' />
                                        </IconButton>
                                    </span>
                                </Tooltip>
                            </InputAdornment>
                        ),
                    },
                }}
            />
        </Section>
    );
}
