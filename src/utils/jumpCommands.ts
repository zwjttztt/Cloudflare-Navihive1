// src/utils/jumpCommands.ts
// 命令面板的「跳转」命令：分组 / 标签 / 只看失效。
//
// 单独成块的原因与批量维护相同：只有打开命令面板才用得到，不能把这一组
// 字符串和回调跟着首屏入口一起背。App 在 commandOpen 时动态 import。
import type { CommandItem } from "../components/CommandPalette";
import type { GroupWithSites } from "../types";

export interface JumpCommandInput {
    groups: GroupWithSites[];
    allTags: string[];
    jumpToGroup: (groupId: number) => void;
    setActiveTags: (tags: string[]) => void;
    setDeadOnly: (only: boolean) => void;
    deadCount: number;
}

export function buildJumpCommands({
    groups,
    allTags,
    jumpToGroup,
    setActiveTags,
    setDeadOnly,
    deadCount,
}: JumpCommandInput): CommandItem[] {
    const groupCommands: CommandItem[] = groups
        .filter((group): group is GroupWithSites & { id: number } => group.id != null)
        .slice(0, 80)
        .map(group => ({
            id: `cmd-group-${group.id}`,
            label: group.name,
            hint: "分组",
            section: "跳转分组",
            keywords: (group.sites || []).map(site => site.name).join(" "),
            run: () => jumpToGroup(group.id),
        }));

    const tagCommands: CommandItem[] = allTags.slice(0, 60).map(tag => ({
        id: `cmd-tag-${tag}`,
        label: tag,
        hint: "标签筛选",
        section: "标签",
        keywords: "标签 tag",
        run: () => setActiveTags([tag]),
    }));

    const deadCommands: CommandItem[] =
        deadCount > 0
            ? [
                  {
                      id: "cmd-dead-only",
                      label: `只看失效站点（${deadCount}）`,
                      section: "筛选",
                      keywords: "失效 死链 dead",
                      run: () => setDeadOnly(true),
                  },
              ]
            : [];

    return [...groupCommands, ...tagCommands, ...deadCommands];
}
