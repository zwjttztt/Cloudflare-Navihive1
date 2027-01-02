/**
 * 「设置」统一中心的懒加载包装：把「prop 组装 + 中心外壳」整体挪出首屏包。
 *
 * 背景（2026-11-01，A1 拆分）：原先 NavigationCenterDialog 的九面板 props 是一大坨
 * 内联对象摊在 App.tsx 的 return 里。抽成 navCenterDialogProps.ts 纯函数后，
 * 该模块（约 2.9 KB）进了首屏包，把首屏预算的 gzip 余量从 3.0% 压到 2.8%（棘轮红线 3%）。
 * 按预算用例自己给的方向（「把只在触发后才出现的组件改成 lazy」），这里再包一层
 * lazy 组件：App 只传 args，组装函数与外壳一起「打开中心才下载」。
 *
 * ⚠️ 必须经 ChunkBoundary when={navCenterOpen} 挂载 —— 关着时不下载任何一块。
 *
 * 39.3.2 起备份控制器也在这里挂载（原先挂在首屏 App 上）：实测它连同导出 / 加解密 /
 * 网盘导入依赖占 **14 KB** 首屏字节，而它服务的功能全在设置中心里。
 * 启动时的 cron 失败提示不能跟着懒加载 —— 那一小段拆到了首屏的 `useCronErrorNotice`。
 */
import NavigationCenterDialog from "./NavigationCenterDialog";
import {
    buildNavCenterDialogProps,
    type NavCenterDialogArgsForBundle,
} from "./navCenterDialogProps";
import { useBackupController } from "../hooks/useBackupController";
import { useSiteSettings } from "../hooks/useSiteSettings";

export default function NavCenterDialogBundle({ args }: { args: NavCenterDialogArgsForBundle }) {
    const backup = useBackupController(args.backupDeps);
    // 「网站设置 / 管理员凭据」的写逻辑只在中心打开时才装配（阶段 1 从 App.tsx 下沉）：
    // onError / onLogout 复用中心已有的控制器入口，App 不必把七个回调逐条传来传去。
    const settings = useSiteSettings({
        ...args.settingsInputs,
        onError: args.backupDeps.handleError,
        onLogout: args.handleLogout,
    });
    return (
        <NavigationCenterDialog {...buildNavCenterDialogProps({ ...args, ...settings, backup })} />
    );
}
