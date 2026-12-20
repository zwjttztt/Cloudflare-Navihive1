# 贡献指南（Contributing）

给想给 NaviHive 加功能 / 修 bug 的人。先读 `docs/README.md` 找到该读的文档，再回来照着做。

## 0. 本地起得来吗

本地开发先配置 `.dev.vars`。`worker/index.ts` 的启动守卫在 `AUTH_ENABLED=true` 且缺少 `AUTH_SECRET` 时返回 503；关闭鉴权时不适用这条守卫。下面生成开发用配置（已有文件请手动合并，避免覆盖）：

```bash
printf 'AUTH_SECRET=%s\nAUTH_USERNAME=root\nAUTH_PASSWORD=dev-only\n' "$(openssl rand -hex 32)" > .dev.vars
```

详见 `README.md` 与 `deploy/selfhost.md`。

### 0.1 两种本地模式：默认演示（Mock） vs 真实联调

`npm run dev` 默认进**演示模式**：`src/App.tsx` 里那个 `isDevEnvironment && !useRealApi` 三元，在开发环境且 `VITE_USE_REAL_API` 不为 `"true"` 时直接使用 `MockNavigationClient`，
`src/API/mock.ts` 的 mock 会忽略密码、任意账号/邀请码都能登录，并固定 owner 身份。**这意味着光跑前端、按 README 建好 `.dev.vars`，认证和注册隔离并不会被真正验证** —— 你只是跑通了 UI。
如果目标是验证真实后端（真实鉴权、账号隔离、备份落库等），必须显式开启真实联调：

1. 给前端设置 `VITE_USE_REAL_API=true`（例如命令行前缀 `VITE_USE_REAL_API=true npm run dev`，或写进 `.env.local`）。
2. 启动后端并让它监听前端约定地址。当前前端在真实模式下请求 `localhost:8788/api`，因此后端需要以对应端口/前缀运行（两种形态的本地真实联调都走 `npm run start:selfhost`，并确认端口与静态资源映射一致）。
3. `.dev.vars` 里的凭据只对 Worker 后端生效；它**不会**自动变成 Vite 前端变量，前端是否走真实 API 只看 `VITE_USE_REAL_API`。

排障时 README 建议删本地 state 重来 —— 那是破坏性操作（会清掉本地真实数据），只在确认要丢弃本地库时才做。

## 1. 架构一句话

- 前端：React + Vite + MUI，`src/`。
- 两个后端共享 `worker/index.ts` 的请求处理与 `worker/routes/` 路由：Cloudflare Worker 使用原生 D1；自托管 Node 的 `server/entry.ts` 通过 `server/sqlite-d1.ts` 将本地 SQLite 适配为 D1 接口。
- API 边界：客户端 `src/API/clientMethods/*`，服务端 `src/API/methods/*`。`tests/apiContract.dom.test.tsx` 检查客户端与 `MockNavigationClient` 的方法覆盖及代表性返回形状；服务端行为通过路由测试与 E2E 验证。
- 日志相关约定以 `shared/logger.ts` 的实际实现和验收结果为准；不要假定某个级别会被生产构建移除。

## 2. 加一个新端点

新增端点需检查下列位置；扩展已有域与新增域的注册工作不同：

1. `src/API/types.ts` —— 请求 / 响应类型。
2. `src/API/clientMethods/<domain>.ts` —— 客户端调用方法。新增域时还须在 `src/API/client.ts` 导入域接口与实现，将接口加入 `NavigationClient` 的同名 interface 声明合并，并把实现加入原型混入列表。
3. `src/API/methods/<domain>.ts` —— 服务端业务实现（跑在 Worker 与 Node 两端）。新增域时还须在 `src/API/navigationApi.ts` 导入域接口与实现，将接口加入 `NavigationAPI` 的同名 interface 声明合并，并把实现加入原型混入列表。
4. `src/API/mock.ts` —— mock 实现（离线 / 开发用）。
5. `worker/routes/<domain>.ts` —— 路由层负责请求解析、鉴权边界与业务调用。导出实际的具名处理器，如 `handleAccountRoutes(ctx)`、`handleDataRoutes(ctx)`，返回 `Promise<Response | null>`：命中返回响应，未命中返回 `null`。新增路由模块还须在 `worker/index.ts` 导入并接入分派流程（公开路由与鉴权后路由的执行位置不同）。JSON 输入按对象、数组或兼容形状选择 `worker/routes/jsonBody.ts` 的 `readJsonBody`、`readJsonArray`、`readJsonValue`，不要裸调用 `request.json()`。
6. `src/API/responses.ts` —— 检查并补充响应类型登记；保证客户端方法、服务端实现与响应类型一致。

两道守卫（CI 会卡，少一个就红）：

- **契约守卫** `tests/apiContract.dom.test.tsx`：扫描前端实际调用，并检查 `NavigationClient` 与 `MockNavigationClient` 的方法覆盖和代表性返回形状。客户端与 mock 应同步维护。
- **输入解析守卫** `tests/jsonBodyGuard.test.ts`：递归检查 Worker 源码中直接解析 JSON 的调用。`readJsonBody` 只接受非 null 且非数组的对象、`readJsonArray` 只接受数组、`readJsonValue` 接受对象或数组；非法 JSON 或形状不符返回 400。

## 3. 加一个路由 / 弹窗（lazy 预取三件套）

- 弹窗代码走 `src/utils/dialogChunks.ts` 预取 + `ChunkBoundary` 包裹（调用位置见 `src/App.tsx`）。新增弹窗要在 `dialogChunks` 登记一项，并**禁止** `fallback={null}`——白屏时无处可退。
- 新页面同理：React.lazy + `ChunkBoundary`。

## 4. 三类测试，分别什么时候写

- **行为测试**（多数）：`tests/*.dom.test.tsx` / `*.test.ts`，用真实数据驱动 `waitFor`，验证「做了什么」。优先写这类。
- **静态守卫**：扫源码字符串的测试（如 `jsonBodyGuard`、`hardcodedColorGuard`、`toolchainPin`），钉住「不准这么写」的红线。改了红线逻辑必须同步改守卫。
- **契约测试**：`apiContract` 这类，盯住两个实现必须一致。

注意：静态守卫**不算行覆盖率**，别把它们当成行为覆盖去凑数。

### 4.1 跑测试的内存约定

- `npm run test` 本地默认并发 **2**（CI 显式设 `NAVIHIVE_TEST_CONCURRENCY=6`），测试子进程默认封顶
  `--max-old-space-size=2048`（可用 `NAVIHIVE_TEST_HEAP_MB` 调，或在 `NODE_OPTIONS` 里显式给堆上限覆盖）。
- 一次 jsdom 进程会加载整套 React/MUI，最重的 `notes.dom.test.tsx` 单文件峰值接近 1GB —— 不要在 16GB 机器上
  把并发调回 4+，也不要并行跑 typecheck / lint / build / 测试。
- 覆盖率模式（`npm run check:coverage`）用 `linked` sourcemap + `sourcesContent:false` + c8 `--merge-async`
  控制临时数据体积，本机仍可能吃紧，完整覆盖率以 CI 的 `coverage` job 为准。参数集中在
  `script/testMemoryPlan.mjs`，`tests/testMemoryGuard.test.ts` 守着，改动前先看该测试。
- 详见 `docs/pitfalls.md` 第 21 条。

## 5. 提交与推送

1. 本地先跑 `npm run ci`。具体顺序以 `package.json` 的 `scripts.ci` 为准，包含 typecheck、lint、单测、品牌校验、build、bundle budget、API/分享/cron/WebDAV E2E、smoke、a11y/contrast/perf/visual 审计、覆盖率与边界探测；链条遇错停止。**全绿才推**——没跑过的检查不要说通过。
2. 版本号：`script/bump-version.mjs` 按暂存 diff 机械跳档（patch / minor / major），推送前跑它，并把 `package.json` 一起提交。**每次部署都要有版本号变动**。
3. 推送：`git push`，推送后核对远端分支与 CI 结果。
4. 发布路径见 `.github/workflows/deploy.yml`（Cloudflare Worker）与 `.github/workflows/docker-publish.yml`（自托管镜像）。推送后仍须确认对应工作流和目标环境的部署结果。
5. 改动理由写进 `CHANGELOG.md`（长期文档的改动理由也在 CHANGELOG）。

## 6. 红线（违反会被门禁或 review 拦下）

- 浏览器调试日志应在提交前清理；日志调整遵循仓库 lint 配置与相关测试。
- 零 `any` / `as any` / `@ts-ignore` / `TODO` / `FIXME`。
- 颜色字面量走 `index.css` 的 token 或 `--md-*` 变量（`tests/hardcodedColorGuard.test.ts` 是棘轮，只许降不许升）。
- 图标改了要三件套一起做（`public/favicon.ico` / `index.html` 的 `?v=` / 清残留旧图标）。
- 动作类控件不要只做一个灰色线描图标——要么给文字、要么给实心块。
- `index.css` 里的 transition 时长走 `var(--dur-fast/base/slow)`，写死 `0.15s` 会被 `tests/motionTokenGuard` 判红。
