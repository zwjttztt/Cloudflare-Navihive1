// 网站设置主窗的「分组与标签」区块（阶段 1 从 SiteSettingsModal.tsx 纯提取）：
// 分组下拉 + 标签输入 / 已加标签 / 现有与推荐候选，DOM、文案、事件顺序保持原样。
import { Box, Chip, FormControl, InputLabel, MenuItem, Select, TextField, Typography } from "@mui/material";
import type { SelectChangeEvent } from "@mui/material";
import type { Group } from "../../API/http";
import { Section } from "../dialogSection";

export interface GroupTagsSectionProps {
    groups: Group[];
    groupId: string;
    onSelectGroup: (e: SelectChangeEvent) => void;
    tagInput: string;
    onTagInputChange: (value: string) => void;
    onCommitTag: () => void;
    siteTags: string[];
    onRemoveTag: (tag: string) => void;
    existingSuggestions: string[];
    recommendedSuggestions: string[];
    onAddTag: (tag: string) => void;
}

export default function GroupTagsSection({
    groups,
    groupId,
    onSelectGroup,
    tagInput,
    onTagInputChange,
    onCommitTag,
    siteTags,
    onRemoveTag,
    existingSuggestions,
    recommendedSuggestions,
    onAddTag,
}: GroupTagsSectionProps) {
    return (
        <Section title='分组与标签'>
            {/* 分组选择 */}
            {groups.length > 0 && (
                <FormControl fullWidth size='small'>
                    <InputLabel id='group-select-label'>所属分组</InputLabel>
                    <Select
                        labelId='group-select-label'
                        id='group_id'
                        name='group_id'
                        value={groupId}
                        label='所属分组'
                        onChange={onSelectGroup}
                    >
                        {groups.map(group => (
                            <MenuItem key={group.id} value={String(group.id)}>
                                {group.name}
                            </MenuItem>
                        ))}
                    </Select>
                </FormControl>
            )}

            {/* 标签：标题同样做成输入框的浮动 label；右边是已加标签 + 现有/推荐候选 */}
            <Box>
                <Box
                    sx={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 0.75,
                        alignItems: "center",
                    }}
                >
                    <TextField
                        value={tagInput}
                        onChange={e => onTagInputChange(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === "Enter" || e.key === ",") {
                                e.preventDefault();
                                onCommitTag();
                            }
                        }}
                        onBlur={onCommitTag}
                        label='标签'
                        placeholder='输入后回车'
                        size='small'
                        sx={{ width: 128, "& .MuiInputBase-input": { fontSize: 13 } }}
                        slotProps={{
                            htmlInput: { "aria-label": "添加标签" },
                            inputLabel: { shrink: true }
                        }} />

                    {siteTags.map(tag => (
                        <Chip
                            key={tag}
                            label={tag}
                            size='small'
                            variant='outlined'
                            className='nav-tag-added'
                            onDelete={() => onRemoveTag(tag)}
                        />
                    ))}

                    {/* 输入框右侧：现有标签 / 推荐标签，点一下就加进标签框 */}
                    {existingSuggestions.length > 0 && (
                        <Box
                            className='nav-tag-suggest-group'
                            data-kind='existing'
                            sx={{
                                display: "flex",
                                flexWrap: "wrap",
                                alignItems: "center",
                                gap: 0.5,
                            }}
                        >
                            <span className='nav-tag-suggest-label'>现有</span>
                            {existingSuggestions.map(tag => (
                                <Chip
                                    key={tag}
                                    label={tag}
                                    size='small'
                                    variant='outlined'
                                    className='nav-tag-suggest'
                                    onClick={() => onAddTag(tag)}
                                    aria-label={`添加标签 ${tag}`}
                                />
                            ))}
                        </Box>
                    )}

                    {recommendedSuggestions.length > 0 && (
                        <Box
                            className='nav-tag-suggest-group'
                            data-kind='recommend'
                            sx={{
                                display: "flex",
                                flexWrap: "wrap",
                                alignItems: "center",
                                gap: 0.5,
                            }}
                        >
                            <span className='nav-tag-suggest-label'>推荐</span>
                            {recommendedSuggestions.map(tag => (
                                <Chip
                                    key={tag}
                                    label={tag}
                                    size='small'
                                    variant='outlined'
                                    className='nav-tag-suggest'
                                    onClick={() => onAddTag(tag)}
                                    aria-label={`添加推荐标签 ${tag}`}
                                />
                            ))}
                        </Box>
                    )}
                </Box>
                <Typography
                    variant='caption'
                    sx={{
                        color: 'text.secondary',
                        display: 'block',
                        mt: 0.5
                    }}>
                    回车即可加标签（可一次输入多个，用逗号分隔），也可以直接点右侧的现有/推荐标签。
                </Typography>
            </Box>
        </Section>
    );
}
