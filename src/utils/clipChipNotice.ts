// src/utils/clipChipNotice.ts
// 行内复制胶囊的「复制失败」提示通道（2026-11-29）。
//
// 为什么不是 React Context：
//   胶囊的渲染体由 `markdownToReact` 这个**纯函数**产出，还会被 CodeMirror 的
//   即时渲染 widget 挂到**另一个 React root**（`createRoot`）里 —— 独立 root
//   不继承父树 Context，Context 方案在编辑区预览里恒为 noop。
//
// 为什么不是全局 `notify` 直连：
//   `ClipChipNode` 同时服务**公开分享页**（无登录、无 Snackbar）。直接依赖提示条
//   会让分享页一点就报错。所以这里只留一个可为空的回调：谁有提示能力谁注册，
//   没人注册就静默 —— 分享页天然是静默的。
//
// 生命周期：App 挂载时注册、卸载时注销（见 App.tsx 里那个 effect）。
// 单独一个模块而**不是**塞进 ClipChipNode：那样 App 会把整个胶囊组件（含样式常量
// 与剪贴板依赖）拖进首屏包，而这个通道只要几十字节。

/** 提示回调。约定只传一句人话，不说「请稍后重试」这种空话 */
export type ClipChipNotice = (message: string) => void;

let sink: ClipChipNotice | null = null;

/** 注册提示能力；传 null 注销（测试也用它复位） */
export function setClipChipNotice(next: ClipChipNotice | null): void {
    sink = next;
}

/** 发一条胶囊相关提示；没有注册者时什么都不做（分享页就是这一档） */
export function notifyClipChip(message: string): void {
    sink?.(message);
}
