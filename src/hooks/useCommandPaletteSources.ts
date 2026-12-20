// src/hooks/useCommandPaletteSources.ts
// 命令面板的两组条目来源（原 App.tsx 内的两个 effect + 两个 state）：
//   · 最近笔记：只在面板打开时拉一次，不拖首屏；
//   · 分组 / 标签 / 失效命令：打开面板时才从懒块加载（buildJumpCommands）。
//
// 关掉不清理：再次打开直接用缓存，避免每次 Ctrl+K 都发一次请求 / 重复下载。
import { useEffect, useState } from "react";
import type { CommandItem } from "../components/CommandPalette";
import type { JumpCommandInput } from "../utils/jumpCommands";

export interface PaletteNotesApi {
    listNotes(opts?: { summary?: boolean; limit?: number }): Promise<Array<{ id?: number; title?: string }>>;
}

export interface CommandPaletteSourcesArgs {
    commandOpen: boolean;
    api: PaletteNotesApi;
    groups: JumpCommandInput["groups"];
    allTags: JumpCommandInput["allTags"];
    jumpToGroup: JumpCommandInput["jumpToGroup"];
    setActiveTags: JumpCommandInput["setActiveTags"];
    setDeadOnly: JumpCommandInput["setDeadOnly"];
    deadCount: number;
}

export interface CommandPaletteSourcesResult {
    /** 命令面板里的笔记条目 */
    paletteNotes: Array<{ id: number; title: string }>;
    /** 命令面板的分组 / 标签 / 失效命令 */
    paletteJumps: CommandItem[];
}

export function useCommandPaletteSources({
    commandOpen,
    api,
    groups,
    allTags,
    jumpToGroup,
    setActiveTags,
    setDeadOnly,
    deadCount,
}: CommandPaletteSourcesArgs): CommandPaletteSourcesResult {
    /** 命令面板里的笔记条目：只在面板打开时拉一次，不拖首屏 */
    const [paletteNotes, setPaletteNotes] = useState<Array<{ id: number; title: string }>>([]);
    /** 命令面板的分组 / 标签 / 失效命令：打开面板时才从懒块加载 */
    const [paletteJumps, setPaletteJumps] = useState<CommandItem[]>([]);

    // 命令面板打开时才拉最近笔记；站点命令已在 useAppCommands 里。
    // 关掉不清理：再次打开直接用缓存，避免每次 Ctrl+K 都发一次请求。
    useEffect(() => {
        if (!commandOpen) return;
        let cancelled = false;
        void api
            .listNotes({ summary: true, limit: 50 })
            .then((rows) => {
                if (cancelled) return;
                setPaletteNotes(
                    rows
                        .filter(
                            (note): note is typeof note & { id: number } =>
                                typeof note.id === "number"
                        )
                        .map((note) => ({ id: note.id, title: note.title || "无标题笔记" }))
                );
            })
            .catch(() => {
                if (!cancelled) setPaletteNotes([]);
            });
        return () => {
            cancelled = true;
        };
    }, [commandOpen, api]);

    // 分组 / 标签 / 失效命令只在面板打开时加载；首屏不为这组字符串买单。
    useEffect(() => {
        if (!commandOpen) return;
        let cancelled = false;
        void import("../utils/jumpCommands").then(({ buildJumpCommands }) => {
            if (cancelled) return;
            setPaletteJumps(
                buildJumpCommands({
                    groups,
                    allTags,
                    jumpToGroup,
                    setActiveTags,
                    setDeadOnly,
                    deadCount,
                })
            );
        });
        return () => {
            cancelled = true;
        };
    }, [commandOpen, groups, allTags, jumpToGroup, setActiveTags, setDeadOnly, deadCount]);

    return { paletteNotes, paletteJumps };
}
