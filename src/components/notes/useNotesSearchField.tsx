// src/components/notes/useNotesSearchField.tsx
// 记事本搜索框（左栏 / tablet 顶栏 / mobile 列表三处复用）的渲染函数。
// 2026-12 大文件拆分：从 useNotesPageModel.tsx 原样搬出，JSX / 文案 / sx 一字未改。
// ⚠️ 这个文件必须在 src/components/notes/ 下：`notesSource()` 全量拼串的守卫
//    （窄列 ⌘K 提示隐身、占位符两字、命名容器 notesnav）按目录扫，搬走会假绿。
import Box from "@mui/material/Box";
import InputAdornment from "@mui/material/InputAdornment";
import SearchIcon from "@mui/icons-material/Search";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useCallback } from "react";
import { HEADER_CONTROL_H, HEADER_RADIUS } from "../../constants";
import type { RemoteSearchState } from "./useNotesFilters";

export interface NotesSearchFieldDeps {
    keyword: string;
    setKeyword: (v: string) => void;
    setView: (v: "all" | "search") => void;
    setActiveFolder: (id: number | null) => void;
    setActiveTag: (id: number | null) => void;
    setMiddleHidden: (v: boolean) => void;
    remoteSearch: RemoteSearchState | null;
}

export function useNotesSearchField({
    keyword,
    setKeyword,
    setView,
    setActiveFolder,
    setActiveTag,
    setMiddleHidden,
    remoteSearch,
}: NotesSearchFieldDeps) {
    const renderSearchField = useCallback((inputRef: React.RefObject<HTMLInputElement | null>) => (
        // 用 TextField + InputAdornment：之前是自己画的绝对定位图标，
        // 那个放大镜飘在框外面右下方，对不齐也很难看。
        <>
            <TextField
                fullWidth
                size='small'
                inputRef={inputRef}
                // 外观与导航页顶栏同一套（2026-10-25）：36px 高、圆角走 --header-radius、
                // 玻璃底 + 细描边。改造前是 MUI 默认外观（40px 高、4px 圆角、全色描边），
                // 和顶栏那排玻璃胶囊完全是两套语言。
                // ⚠️ 用外层 border 而不是 OutlinedInput 的 fieldset：fieldset 在 focused 时
                // 会被 MUI 换成 2px 描边、圆角也跟着变，压不住。
                sx={{
                    "& .MuiOutlinedInput-root": {
                        // 高度走变量：导航列那份由 NotesNavPanel 传 --notes-search-h（30，比顶栏
                        // 小一档，用户反馈「白框太大」）；tablet 顶栏 / mobile 列表不设变量，回落到 36。
                        height: `var(--notes-search-h, ${HEADER_CONTROL_H}px)`,
                        borderRadius: HEADER_RADIUS,
                        // 2026-10-27（参考 inkstone 左栏）：底色从「白胶囊」改成**透明**。
                        // 左栏是浅底，一块白填充加上描边，在 30px 行高里是这一列最重的元素 ——
                        // 和旁边返回箭头、下面选中行叠在一起就是「拥挤」。inkstone 那块搜索框
                        // 只有描边、没有填充，轻一档但仍然是「框」。
                        // ⚠️ 描边仍是 --neutral-border（30% 灰）：v16.0.2 踩过「描边看不见
                        // 就不像输入框」，别退回 --glass-border。
                        bgcolor: "transparent",
                        // 不能用 --glass-border（亮色是 rgba(255,255,255,0.6) 白底白边、
                        // 暗色是 0.12 白，都几乎看不见）—— 左栏是纯浅底，白边会让搜索框
                        // 糊成一根灰条、没有「输入框」的形。改用 --neutral-border（30% 灰），
                        // 正好是 MUI 默认 outlined 输入框的描边强度，亮/暗都读得出。
                        border: "1px solid var(--neutral-border)",
                        transition: "border-color 120ms ease, background-color 120ms ease",
                        "&:hover": {
                            borderColor: "color-mix(in srgb, var(--accent) 35%, var(--glass-border))",
                        },
                        "&.Mui-focused": { borderColor: "var(--accent)" },
                    },
                    "& .MuiOutlinedInput-notchedOutline": { border: "none" },
                }}
                value={keyword}
                onChange={e => {
                    setKeyword(e.target.value);
                    // 打字即进入「全文搜索」视图（inkstone 的做法：搜索框就是
                    // 全文搜索的入口，不再单独占一个导航行）。清空时留在搜索视图，
                    // 给出全部列表（与原来的空关键词回退一致）。
                    setView("search");
                    setActiveFolder(null);
                    setActiveTag(null);
                    setMiddleHidden(false);
                }}
                onFocus={() => {
                    // 点搜索框 = 打开全文搜索中栏（inkstone 同款交互）
                    setView("search");
                    setActiveFolder(null);
                    setActiveTag(null);
                    setMiddleHidden(false);
                }}
                // 2026-10-27（参考 inkstone）：占位符从「搜索标题与内容」缩成「搜索」。
                // 这个字段在三处复用，其中左栏是**可调宽**的（默认 128，最小 104）——
                // 七字占位符在 128px 下连着 ⌘K 胶囊只剩一半，实测被切成「搜」+ 半个「索」，
                // 看起来像渲染坏了。占位符缩到两字后 104px 也不会被切。
                // 语义信息不丢：aria-label 仍是「搜索笔记」，屏幕阅读器读得到。
                placeholder='搜索'
                slotProps={{
                    input: {
                        "aria-label": "搜索笔记",
                        startAdornment: (
                            <InputAdornment position='start'>
                                <SearchIcon fontSize='small' />
                            </InputAdornment>
                        ),
                        // 阶段二：搜索框右侧挂个 ⌘K 提示（⌘/Ctrl+K 会聚焦它）
                        // 2026-10-27（参考 inkstone）：字段本身变成透明底之后，这枚提示反过来
                        // 做成**白底小胶囊** —— inkstone 那块搜索框里也是「字段是平的、快捷键
                        // 是浮起来的白片」。原来的「描边 + 透明」在透明字段上会看不见。
                        endAdornment: (
                            <InputAdornment position='end'>
                                <Box
                                    component='kbd'
                                    aria-hidden='true'
                                    sx={{
                                        fontSize: 10,
                                        lineHeight: 1.4,
                                        px: 0.6,
                                        py: 0.1,
                                        borderRadius: 0.75,
                                        border: "1px solid var(--neutral-hairline)",
                                        bgcolor: "var(--glass-bg-hover)",
                                        // ⚠️ 不能用 text.disabled（38% 黑）：这枚胶囊现在是**白底**，
                                        // 38% 黑压在白底上实测淡到读不出（截图放大后是一团白），
                                        // 快捷键提示就白挂了。用 text.secondary（60% 黑）。
                                        color: "text.secondary",
                                        // ⚠️ 2026-10-27：窄列里这枚提示要**自动隐身**。
                                        // 算过账：字段宽 112（128 列减左右各 8）－ 内部左右各 14
                                        // 的内填充 － 放大镜 20+8 － 本胶囊 26.6+8 ⇒ 输入区只剩
                                        // 19px；16px 字号下连一个字都放不下，占位符被切成半个字。
                                        // 列宽 ≥ 148 时输入区还有 41px 以上，才值得挂这枚提示。
                                        // 容器名 notesnav 只在桌面左栏声明（NotesListPane 的
                                        // data-nav-col）—— tablet 抽屉 / 手机列表里没有这个容器，
                                        // 提示照常显示，不受影响。
                                        "@container notesnav (max-width: 147px)": { display: "none" },
                                    }}
                                >
                                    ⌘K
                                </Box>
                            </InputAdornment>
                        ),
                    },
                }}
            />
            {/* 全文检索降级提示：FTS5 不可用时服务端走 LIKE 全表扫（能搜但慢、且不排序）。
            以前只写在服务端日志里，用户看到的是「搜得越来越慢 / 有些搜不到」，
            却不知道是索引没建起来、也不知道能去「设置 → 数据」重建索引。 */}
            {remoteSearch?.mode === "like" ? (
                <Typography
                    variant='caption'
                    color='text.secondary'
                    sx={{ display: "block", mt: 0.5, px: 0.5 }}
                >
                    当前数据库不支持全文索引，搜索已降级为逐条匹配（结果不排序，笔记多时会变慢）。
                    可在「设置 → 数据」里重建索引试试。
                </Typography>
            ) : null}
        </>
    ), [keyword, setKeyword, setView, setActiveFolder, setActiveTag, setMiddleHidden, remoteSearch]);

    return { renderSearchField };
}
