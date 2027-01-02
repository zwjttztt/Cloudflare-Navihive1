// 登录后的懒弹窗块空闲预取（2026-10-17 首开延迟排查，2026-12/阶段 1 从 App.tsx 纯提取）。
// 首屏渲染完、浏览器空闲时按「常用优先」把各弹窗的块逐个备齐 ——
// 用户第一次点击任何按键都不用再现场等块下载（详见 utils/lazyPrefetch.ts 头注）。
// 只在登录后跑：访客视图用不到管理弹窗，白下载。
import { useEffect } from "react";
import { prefetchOnIdle } from "../utils/lazyPrefetch";
import { dialogChunks } from "../utils/dialogChunks";

export function useAppIdlePrefetch(isAuthenticated: boolean): void {
    useEffect(() => {
        if (!isAuthenticated) return;
        prefetchOnIdle([
            ["navigationCenter", dialogChunks.navigationCenter],
            ["siteCardContextMenu", dialogChunks.siteCardContextMenu],
            ["addSite", dialogChunks.addSite],
            ["siteSettings", dialogChunks.siteSettings],
            ["settings", dialogChunks.settings],
            ["stats", dialogChunks.stats],
            ["backup", dialogChunks.backup],
            ["recycle", dialogChunks.recycle],
            ["shortcuts", dialogChunks.shortcuts],
            ["editGroup", dialogChunks.editGroup],
            ["account", dialogChunks.account],
            ["audit", dialogChunks.audit],
            ["aiAssistant", dialogChunks.aiAssistant],
            ["tagManager", dialogChunks.tagManager],
            ["groupShare", dialogChunks.groupShare],
            ["bookmarkImport", dialogChunks.bookmarkImport],
            ["importPreview", dialogChunks.importPreview],
            ["commandPalette", dialogChunks.commandPalette],
            // 第二轮排查补进的小件：首次触发（删除确认 / 首个 toast / 多选 / AI 建议 /
            // 注销账号 / 标签栏）原本要现场等 1 个 RTT，登录后错峰备齐即 0 请求。
            ["confirm", dialogChunks.confirm],
            ["snackbar", dialogChunks.snackbar],
            ["bulk", dialogChunks.bulk],
            ["aiSuggest", dialogChunks.aiSuggest],
            ["deleteAccount", dialogChunks.deleteAccount],
            ["tagBar", dialogChunks.tagBar],
            // 记事本整块最贵（357KB + 编辑器 + markdown），刻意排最尾：
            // 只在前面那些常用小件都备齐、且浏览器确实闲下来之后才取，不跟首屏抢带宽；
            // 桌面 hover 笔记按钮已能提前取，这里兜底「开了页面没碰过按钮」的路径。
            ["notesOverlay", dialogChunks.notesOverlay],
        ]);
    }, [isAuthenticated]);
}
