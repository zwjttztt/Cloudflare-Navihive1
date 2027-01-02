# App.tsx 历史决策说明（从源码注释归位）

阶段 1 拆分 `src/App.tsx` 时，把长篇历史决策说明从源码搬到这份文档，
源码里只留一行指针。结论**仍然有效**，改对应行为前请先读这里；
这不是一次性报告，所以放在 §1 长期文档。

## app-note-1 · 弹窗/面板类组件按需加载：首屏用不到它们，拆出去能让主包小一大截

弹窗/面板类组件按需加载：首屏用不到它们，拆出去能让主包小一大截
（命令面板与书签导入已随 OverlayHost 一起搬走；命令条目的类型跟着
 useAppCommands 走，App 这边连类型都不必留）
顶部那一排浮层（滚动进度条 / 维护横幅 / 分组分享 / 断网横幅 / 回到顶部 /
读屏播报区 / 限流倒计时 / 提示条 / 背景装饰层）整块搬到了
components/app/AppOverlays.tsx（2026-11 D6）。
它们全是 fixed / absolute、脱离文档流、与页面骨架没有布局关系，所以能整块搬；
搬的时候一个节点都没动。九个组件的懒加载声明也跟着挂载点走了，别在这里找。

## app-note-2 · 「设置」的统一中心（2026-10-29）：一个弹窗装下原来那一列菜单动作，

「设置」的统一中心（2026-10-29）：一个弹窗装下原来那一列菜单动作，
桌面顶栏按钮与移动端底栏「更多」打开的都是它。九个面板在它内部再分一层 lazy，
只有被选中那一个才会真的下载（tests/navigationCenterLazyGuard.test.ts 盯着）。

⚠️ 统计 / 备份 / 回收站 / 审计这四个**不再有一级挂载点**（T02 已搬进中心的面板），
   所以这里也不再为它们声明 lazy —— 它们的块由中心内部的面板层按需引入，
   dialogChunks 里那几条预取入口指向的还是同一批模块。
中心的 prop 组装器（navCenterDialogProps.ts）与中心外壳（NavigationCenterDialog）
都收进 NavCenterDialogBundle 一块懒加载（外壳的 lazy 声明随之搬进 Bundle）：
组装器若从 App 静态引入，约 2.9 KB 会把首屏 gzip 余量压破 3% 棘轮（2026-11-01 实测）。

## app-note-3 · 加载态直接用 components/Spinner（自带样式，首屏已有），不再单独 lazy 一个骨架屏组件：

加载态直接用 components/Spinner（自带样式，首屏已有），不再单独 lazy 一个骨架屏组件：
那张「假卡片骨架」2026-11-06 按用户反馈退场；2026-12-20 用户明确要求恢复**列表加载骨架**
（components/SiteListSkeleton，静态 import 进首屏 —— loading 正是首屏可能撞上的状态，懒块
会在最该出现时多一次往返）。它只替换下面的列表 loading 分支：index.html 的启动圆环与
LoginScreen 的认证检查态仍用 <Spinner />。
断网提示 / 维护横幅 / 提示条 / 限流条的懒加载与常驻决定，都跟着挂载点搬到了
components/app/AppOverlays.tsx（每条为什么 lazy、为什么常驻，注释一起搬过去了）。
⚠️ 维护横幅那条「别改回 lazy」的结论仍然有效，只是现在写在那边。
登录页是 lazy chunk（见 components/LoginScreen.tsx）：它不进首屏包，但登录页本身
是首屏 —— 所以配合下面的「预热」，让它的 chunk 与认证检查那次请求并行下载：
等 chunk 到位时正好渲染，用户感觉不到多等一次。
（备份面板已收进「设置」中心，不再在此声明一级 lazy；它的块由中心内部面板层按需引入）

## app-note-4 · 整页级转圈：全站只有一个实现（40px 内联 SVG 环，规格是 index.html 文档头那条

整页级转圈：全站只有一个实现（40px 内联 SVG 环，规格是 index.html 文档头那条
`.bs-spinner` —— 全站唯一一处定义，React 侧靠同一个类名复用它）。
是 SVG 描边环、不是 CSS border 环：border 环不被 Chrome 算作内容绘制，会让首屏
FCP 失去锚点（32.4.0 CI 红过一次，理由记在 index.html 的注释里）。
2026-11-06 之前这里用的是 MUI 的
<CircularProgress>（SVG 弧线），跟启动占位那个环是两种观感 ——
用户的原话是「两个转圈不一样统一一下」，别再把 CircularProgress 用回整页加载态。
⚠️ 2026-12-20 起 App 自己**不再直接用 <Spinner />**：列表 loading 分支换回
布局同构骨架 <SiteListSkeleton />（见该文件头注）。整页级转圈的仅存调用点是
LoginScreen（认证检查态 + 懒块兜底），tests/spinnerUnified.test.ts 按这个钉住。

## app-note-5 · ---- 「设置」统一中心的入参（2026-11 D6）----

---- 「设置」统一中心的入参（2026-11 D6）----
80 个字段全是本组件里的名字。原先这坨字面量内联在
  <NavCenterDialogBundle args={{ … }} />
里面，把那段 JSX 的结构（ChunkBoundary 套 Bundle）整个埋掉了 —— 现在在 return
之前一次组装好，JSX 里只留 args={navCenterArgs}。

显式标注 NavCenterDialogArgs：少一个字段 / 多一个字段 / 拼错一个名字，都在这里
报错，而不是等到用户点开中心（那会儿已经在懒块里了）才发现。

⚠️ 刻意是**普通 const**，不许换成 useMemo、也不许提到模块级：
   它现在是每次渲染新建的对象，引用恒变。加上记忆化会改变 NavCenterDialogBundle
   的渲染时机（内部若有 React.memo，或依赖引用相等的 effect，就是行为变更）。
普通函数，不用 useCallback：它位于登录页早返回之后，加 Hook 会改变 Hook 顺序。

## app-note-6 · 左右对称：主行宽度 = 100% - 2×侧槽；margin auto 让它居中。

左右对称：主行宽度 = 100% - 2×侧槽；margin auto 让它居中。
右侧栏在行内，右侧留白 = 56 + gap 24 + 栏 208；左侧同样 56 槽。
1480–1591：左槽从 162 线性增到 227，保证 1480 起就能容下
紧凑展开的左栏（left 10 + 栏 140 + 间隙 12 = 162）。之前用
「居中 + 总宽缩 200→441.8」的写法，左槽到 1533 才够 162；
1920@125% 一扣经典滚动条只剩 ~1519，左栏只能退回圆点条。
右留白保持原来的 95→215.9 不变（右栏位置不动），只把省出来
的空间从左侧让给展开栏：左 162+0.5803571/px，右 95+1.0892857/px，
故 width = 100% - 257px - (100vw - 1480px) * 1.6696428。

## app-note-7 · 列表加载态：**布局同构骨架**（2026-12-20 按用户明确要求恢复）。

列表加载态：**布局同构骨架**（2026-12-20 按用户明确要求恢复）。
2026-11-06 曾因「假卡片 → 转圈 → 骨架 → 真卡片」多次形态跳变把
骨架一律拿掉、这里只留转圈；现在只把这**一段**换回来 ——
占位画的是与真实列表同构的分组标题 + 卡片网格（列宽断点同
GroupCard），数据到位是「同构占位 → 真卡片」的一次替换。
index.html 的启动占位（静态圆环）与 LoginScreen 的认证检查态
（不是列表）仍是 <Spinner />，那两处不动。
⚠️ 别再改成 MUI <Skeleton> 或另起一个「假卡片」组件：骨架自身
   role=status + aria-label 给读屏一句话，内部占位 aria-hidden；
   常驻会让人误以为一直在加载，所以只在 loading 期间挂载。

## app-note-8 · 记事本整页级懒块：弱网真会等几秒，挂骨架当加载信号

记事本整页级懒块：弱网真会等几秒，挂骨架当加载信号
（ChunkBoundary 的 loadingFallback，默认仍是 null）。
原本内层那个 <Suspense fallback={null}> 是冗余的 ——
ChunkBoundary 自带 Suspense，删掉让骨架直接由它兜住。

⚠️ 外层 `{notesOpen && ...}` 必须保留：NotesOverlay 是全屏普通 div，
没有 MUI 退出过渡，点关闭就该立刻消失；若改成常驻 ChunkBoundary
只靠 when 控制，UNMOUNT_DELAY_MS=320 会让笔记层在关闭后多留 320ms。
`when={notesOpen}` 只显式声明挂载条件（state.mounted 初始即 true），
**不用于清空任何状态**：这条链上没有「靠重挂载 / 换 key 顺手甩掉隐藏状态」
这种修法，useRef / useState 的生命周期不受 App 重渲染影响。
loadingFallback 用模块级常量，App 重渲染时不再换 fallback 引用。

