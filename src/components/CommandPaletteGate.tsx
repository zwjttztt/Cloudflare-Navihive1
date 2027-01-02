// 命令面板的懒加载装配层（阶段 1 从 App.tsx 下沉）：
// 命令条目（useAppCommands，324 行）与面板专属数据源（useCommandPaletteSources）只在打开
// Ctrl/Cmd + K 时才需要，原来却在首屏每次渲染都算一遍。整块收进本懒块之后，App 只把动作
// 传进来，命令表与笔记/跳转来源都跟着 CommandPalette 一起按需要下载。
import { lazy, useMemo } from "react";
import { useAppCommands, type AppCommandsInput } from "../hooks/useAppCommands";
import {
    useCommandPaletteSources,
    type CommandPaletteSourcesArgs,
} from "../hooks/useCommandPaletteSources";
import type { CommandItem } from "./CommandPalette";

const CommandPalette = lazy(() => import("./CommandPalette"));

export interface CommandPaletteGateProps
    extends AppCommandsInput,
        Omit<CommandPaletteSourcesArgs, "commandOpen" | "groups"> {
    open: boolean;
    onClose: () => void;
    setNotesFocusId: (id: number | null) => void;
    setNotesOpen: (open: boolean) => void;
}

export default function CommandPaletteGate(props: CommandPaletteGateProps) {
    const { open, onClose, setNotesFocusId, setNotesOpen } = props;
    const commands = useAppCommands(props);
    const { paletteNotes, paletteJumps } = useCommandPaletteSources({
        ...props,
        commandOpen: open,
    });
    const commandsWithNotes = useMemo<CommandItem[]>(
        () => [
            // 跳转命令（分组/标签/失效）与笔记都放前面：默认 9 行、最多 18 行，
            // 站点+动作很容易把它们挤出首屏；按标题搜时 rankCommands 会重排。
            ...paletteJumps,
            ...paletteNotes.map(note => ({
                id: `note-${note.id}`,
                label: note.title,
                hint: "笔记",
                section: "笔记",
                keywords: "note 笔记",
                run: () => {
                    onClose();
                    setNotesFocusId(note.id);
                    setNotesOpen(true);
                },
            })),
            ...commands,
        ],
        [commands, paletteJumps, paletteNotes, onClose, setNotesFocusId, setNotesOpen]
    );
    return <CommandPalette open={open} onClose={onClose} commands={commandsWithNotes} />;
}
