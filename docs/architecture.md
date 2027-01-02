# NaviHive 架构说明

这份文档回答三件事：**同一份代码怎么同时跑在 Cloudflare 与自托管两条链路上**、**一次请求从浏览器到数据库经过哪些层**、**构建产物为什么这样分包**。
代码改动后需要同步更新的章节：改路由分发 → §3；改表或迁移步骤 → §4；改 `vite.config.ts` 的分包规则 → §6；改 CI / compose → §7。
端点清单不在这里，见 [`api.md`](./api.md)。

---

## 1. 部署拓扑

同一个仓库、同一份 `worker/` 与 `src/API/`，靠 **`env.ASSETS` 绑定是否存在**区分两条部署链路（`worker/index.ts` 里搜 `env.ASSETS` 的注释写明这条约定）。

```mermaid
flowchart LR
  subgraph Client["浏览器 / PWA"]
    UI["React 19 + MUI<br/>src/App.tsx + components"]
    Client2["src/API<br/>NavigationClient / Mock"]
    UI --> Client2
  end

  subgraph CF["Cloudflare 链路"]
    W["worker/index.ts<br/>Worker fetch 入口"]
    AS["ASSETS 绑定<br/>静态资产 + SPA 回退"]
    D1[("D1<br/>binding: DB")]
    KV[("KV FILES_KV<br/>附件二进制")]
    W --> D1
    W --> KV
    W --> AS
  end

  subgraph SH["自托管链路（VPS）"]
    RP["Nginx / Caddy<br/>TLS 终止"]
    E["server/entry.ts<br/>Node HTTP 服务"]
    SQ[("node:sqlite<br/>/app/data/navihive.db")]
    FS[("附件文件<br/>/app/data/files")]
    RP --> E
    E --> SQ
    E --> FS
  end

  Client2 -- "fetch /api/*<br/>httpOnly cookie" --> W
  Client2 -- "fetch /api/*<br/>同源反代" --> RP
```

两条链路的分工差异（都来自源码，不是推测）：

| 维度 | Cloudflare | 自托管 |
| --- | --- | --- |
| 入口 | `worker/index.ts` 的 `default.fetch` | `server/entry.ts` 的 `createServer` 回调，内部仍调 `handler.fetch` |
| 数据库 | D1（`wrangler.jsonc` 的 `d1_databases`，binding `DB`） | `server/sqlite-d1.ts` 把 `node:sqlite` 包成 D1 形状 |
| 附件 | R2（未开通）→ KV `FILES_KV` 双通道，见 `worker/attachments.ts` | `server/file-kv.ts` + `NAVIHIVE_FILES` 目录 |
| 静态资源 | `assets.run_worker_first: true`，Worker 转发 `env.ASSETS.fetch()` | `server/static.ts` 直接服务 `dist/client`，含 SPA 回退 |
| 定时任务 | `triggers.crons`（仅一条 `0 * * * *`）→ `scheduled()` → `worker/cron.ts` | 进程内定时器，或外部打 `POST /__cron`（`NAVIHIVE_CRON_TOKEN` 校验） |
| 独有端点 | 无 | `POST/GET /api/system/upgrade`、`GET /api/system/slow-queries` |

`server/entry.ts` 里还有一段**进程内自调用**：升级端点先 `handler.fetch(new Request("http://internal/api/auth/me"))` 复用 Worker 的鉴权，确认调用者是 owner 后才动手（`server/entry.ts` 搜「POST 升级」为 POST 升级；GET 升级进度与慢查询同样搜关键字定位）。

---

## 2. 目录职责

| 路径 | 职责 | 说明 |
| --- | --- | --- |
| `worker/` | Cloudflare 侧全部服务端代码 | 入口 `index.ts` + `routes/` 分发 + 各领域模块（`ai.ts`、`attachments.ts`、`icon.ts`、`cron.ts`、`webdav/`…） |
| `worker/routes/` | 路径分发与请求体校验 | 只做「认领路径 + 校验形状 + 调 `api.*`」，业务逻辑不在这里 |
| `server/` | 自托管 Node 服务 | `entry.ts` 组装 HTTP 服务；`sqlite-d1.ts` 是 D1 适配器；`static.ts` 静态资源；`upgradeHealth.ts` / `upgradeAudit.ts` 支撑网页端升级 |
| `shared/` | 两端共用的小模块 | `apiErrorCodes.ts`、`requestId.ts`、`sessionCookie.ts`、`spaRoutes.ts`、`logger.ts`、`maintenance.ts`。**零依赖**，会被打进 worker 与首屏两条产物链 |
| `src/API/` | 前后端共用的业务层 | `navigationApi.ts` 是 `NavigationAPI` 类（两端共用）；其余为浏览器客户端与类型 |
| `src/API/methods/` | `NavigationAPI` 的域方法体 | 建表 SQL、迁移步骤、SQL 都在这里 |
| `src/API/clientMethods/` | `NavigationClient` 的域方法体 | `auth` / `notes` / `sites` / `system` / `vault` |
| `src/components/` | 组件（数量不写在这里，避免腐化） | 弹窗类走 `lazy()`，首屏只有导航骨架 |
| `src/hooks/` | hook（数量见 `docs/state-map.md` 第六节，不在这里写死） | App 的编排几乎全在这里 |
| `src/utils/` | 纯函数与渲染节点 | 含 `MermaidNode.tsx`、`MathNode.tsx`、`errorReporter.ts`、`lazyPrefetch.ts` |
| `src/context/` | 4 个 Context + 2 个外部 store | `AppConfigContext`、`NotifyContext`、`AiContext`、`UIPrefsContext` |
| `init_table.sql` | 历史建表脚本 | 只含 `groups` / `sites` / `configs` 三张表，**当前权威来源是 `src/API/methods/internals.ts`** |
| `docs/` | 文档与历次审计报告（一次性快照在 `docs/archive/`，只读） | **先看 `docs/README.md` 的索引**；技术入口是本文件与 `api.md` |

---

## 3. 一次请求的时序

以 `createSite`（`POST /api/sites`）为例，两条链路在 Worker 内部完全同构 —— 自托管只是把 `env` 换成 `serverEnv`（`DB` 指向 sqlite 适配器）。

```mermaid
sequenceDiagram
    autonumber
    participant C as 浏览器
    participant T as client.ts + transport.ts
    participant W as worker/index.ts
    participant M as routes/middleware.ts
    participant R as routes/data.ts
    participant A as NavigationAPI
    participant DB as D1 / node:sqlite

    C->>T: createSite(payload)
    T->>T: 选超时档 + 重放时挂 Idempotency-Key
    T->>W: fetch POST /api/sites（cookie 自动带）
    W->>W: requestRid + readBoundedBytes 限体积
    W->>R: handlePublicRoutes(ctx)
    R-->>W: null（公开路由不认领）
    W->>M: enforceAuth(ctx, session)
    M->>A: verifyToken + getAccountSessionState
    M-->>W: null（放行，写回 jti / exp）
    W->>M: enforceMaintenance(ctx)
    W->>A: migrate()（同 isolate 内只跑一次）
    W->>R: PROTECTED_ROUTES 依次询问
    R->>R: writeGate 限速 + 字段白名单
    R->>A: createSite(draft)
    A->>DB: batch(INSERT sites + 审计)
    DB-->>A: D1Result
    A-->>R: site
    R-->>W: Response.json(site)
    W->>W: withSecurityHeaders + 回写 x-request-id
    W-->>T: 200 JSON
    T-->>C: 解析响应；非 2xx 抛 ApiError
```

几个**顺序不能动**的点（`worker/index.ts` 文件头与各分支注释都写了原因）：

1. 公开路由在鉴权**之前** —— `<img>` 拉图标、CSP 上报、登录/注册/找回都带不上令牌。
2. 维护模式闸门在迁移**之前** —— 迁库本身也是维护动作，不能让写请求先落到旧结构上。
3. 首次部署强制改密闸门只放行 `auth/credentials`、`auth/recover`、`auth/recovery-status`、`logout` 四条写路径。
4. 具体子资源分支必须排在 `startsWith` 前缀分支之前（`notes/attachments`、`groups/{id}/share` 都踩过这个坑）。

---

## 4. 数据层

### 4.1 表清单

全部来自 `src/API/methods/internals.ts` 的 `CREATE_STATEMENTS` / 各 `*_TABLE_STATEMENTS`：

| 表 | 用途 | 关键约束 |
| --- | --- | --- |
| `groups` | 导航分组 | `order_num` 排序 |
| `sites` | 站点卡片 | `group_id` 外键 `ON DELETE CASCADE`；`password` 加密落库 |
| `configs` | 全站配置 key/value | `key` 主键 |
| `user_configs` | 按账号的个人偏好 | `(user_id, key)` 复合主键 |
| `users` | 账号 | `username` UNIQUE、`role`（`owner` / `user`） |
| `invites` | 邀请码 | `code` 主键、`expires_at` |
| `user_sessions` | 登录设备（jti） | 支持按设备吊销 |
| `token_blacklist` | 已吊销令牌 | `(jti, exp)` |
| `audit_log` | 审计流水 | 唯一持续膨胀的表，按 `created_at` 建索引 |
| `recycle_bin` | 软删除回收站 | `owner_user_id` + `deleted_at` |
| `idempotency_keys` | 幂等记录 | 按 `expires_at` 清理 |
| `notes` | 笔记 | `uuid`、`rev`（乐观并发）、`archived`、`folder_id`、`starred`、`link_count`、`site_id` |
| `note_folder` | 笔记文件夹 | `parent_id`、`icon`、`color` |
| `note_tag` / `note_note_tag` | 标签与关联 | 关联表双向索引 |
| `note_revision` | 版本历史 | 按 `note_id` 取列表 |
| `note_share` | 笔记分享 | `token` UNIQUE、`expires_at`、`password`、`views` |
| `group_share` | 分组分享 | `token` 唯一，按 `user_id` 隔离 |
| `note_tombstone` / `site_tombstone` | 删除墓碑 | 跨设备增量同步用 |
| `attachments` | 附件元数据 | `object_key`、`storage`、`mime`、`size`；二进制在 KV/R2 或文件目录 |
| `vault_keys` | 保险库 KDF 参数与包裹的 DEK | **只存密文** |
| `vault_entries` | 保险库条目 | `ciphertext` + `iv`，服务端不解密 |
| `site_embeddings` | 站点语义向量 | `site_id` 主键、`vec` 存 JSON 数组 |
| `notes_fts` | FTS5 虚拟表 | 契约：行 `rowid` **恒等于** `notes.id` |
| `notes_fts_rebuild` | 重建 FTS 用的普通表 | 迁移辅助 |

### 4.2 迁移机制

- 版本号定义在 `src/API/methods/migration.ts`（搜索 `SCHEMA_VERSION`），存在 `configs` 的 `schema.version` 键。**不要在这里写死数值和行号** —— 迁移版本随功能推进，抄进文档必然过期（2026-11-29 前这里写的是 `28` + `:103`，实际已是 `30` + `:124`）。
- 迁移是**步骤表**而不是一段直叙代码：`MIGRATION_STEPS` 每步有稳定 `stepId`，跑成功的写入 `schema.steps`（JSON 数组），失败的**不进集合**，下次续跑。
- 入闸比的是**派生**版本 `MIGRATION_VERSION`：加一条步骤或一条索引，版本串自动前进一格（`MIGRATION_STEPS.length - STEPS_AT_V28 + INDEX_STATEMENTS.length - INDEXES_AT_V28`）。
- 顺序即依赖顺序：建表 → 补列（`ALTER`）→ 数据搬移 → 索引。索引必须最后，因为 `groups/sites.user_id` 是补列出来的。
- 迁移结果缓存在**模块作用域**，同一 isolate 内只跑一次；自托管是单进程，等于每进程一次。

### 4.3 D1 硬限制与严格模式

数字集中在 `src/API/d1Limits.ts`，两侧共用（业务层拿它切批，适配器拿它报错）：

| 常量 | 值 | 来源 |
| --- | --- | --- |
| `D1_MAX_BOUND_PARAMS` | 100 | 官方 limits 页，已核实 |
| `D1_MAX_SQL_LENGTH_BYTES` | 100_000 | 官方 limits 页，已核实 |
| `D1_MAX_BATCH_STATEMENTS` | 1000 | **本仓工程保守值，不是平台限制**（源码已标注） |

`server/sqlite-d1.ts` 的严格模式（`NAVIHIVE_STRICT_D1=1`）在 `prepare` / 运行时检查这三条，并额外拒绝 `:name` / `@name` / `$name` 命名参数 —— D1 只认 `?` 与 `?NNNN`，本机 SQLite 却认，这类缺陷"本机全绿、上线必炸"。默认关闭，因为部分测试就是要喂超大批量。

---

### 4.4 笔记库容量估算（经验公式，待实测校准）

笔记域的存储主要由「正文（含 FTS 全文索引）」与「版本历史快照」两块构成。给业务/运维一个粗略的上限预估（用于判断 D1 容量告警阈值），**系数均为经验估值，待实测校准**：

```text
库体积 ≈ Σ(正文) × 1.15                              # FTS5 索引带来的额外开销（约 15%）
       + Σ(正文) × 0.8 × 平均快照份数                 # 每份快照存一份改动前正文，经验上约为正文的 0.8 倍
       + 附件元数据（文件名 / mime / size / 引用计数）  # 二进制本体在 KV/R2 或文件目录，不计入库体积
```

- `Σ(正文)`：所有笔记正文的字节合计（UTF-8）。
- `平均快照份数`：每张笔记历史上平均保留的 `note_revision` 条数，受 `REVISION_KEEP_PER_NOTE` 与编辑频率共同决定。

**2026-11 审计整改（P2-8）对容量的影响**：`REVISION_KEEP_PER_NOTE` 由 60 降到 **20**，并新增「距上次快照不足 5 分钟则跳过写快照」的节流（`REVISION_MIN_INTERVAL_MS`）。同等可用性（回溯能力仍够用）下，`平均快照份数`约降到原来的 1/3，叠加节流对高频自动保存的进一步抑制，**快照相关存储约降 60%+**，从而整体库体积明显下降。公式里的系数仍待真实负载实测后再校准。

---

## 5. 前端分层

```
App.tsx（编排）
  ├─ use*（业务状态机）
  ├─ components/（弹窗全部 lazy()）
  ├─ context/（4 个 Context + uiPrefsStore / appConfigStore）
  └─ utils/（纯函数、渲染节点、错误上报）
        └─ API/client.ts → transport.ts（fetch / 超时 / 幂等 / 错误翻译）
```

为什么这么分：

- **App 只做编排**：`App.tsx` 里几乎只有 hook 调用与条件渲染，状态机拆到 `hooks/`。单条链路（如拖拽排序 `useSortController`）能独立读、独立测。
- **弹窗与重依赖全部 `lazy()`**：`utils/dialogChunks.ts` 集中声明分块，`utils/lazyPrefetch.ts` 在空闲时预热。首屏只剩导航骨架。
  只被某个弹窗用到的**编排 hook** 也应跟着下沉到该懒块（如 `CommandPaletteGate.tsx` 把 `useAppCommands` / `useCommandPaletteSources` 一起带出首屏），否则弹窗是懒的、命令表却还压在 `index` 里。阶段 1 进一步把 `useSiteSettings` / `useNewSiteAiAssist` / `useBookmarkImport` / `useTagOpsActions` 收进各自的 `*DialogGate.tsx`（`NavCenterDialogBundle` + `AccountDialogGate` 共用 `settingsInputs`），并把整组批量动作（`useBulkActions` + 批量条 + 批量删除确认）收进 `BulkActionsGate.tsx`、删标签与撤销经 `useDeleteTagWithUndo` 供 `TagManagerDialogGate.tsx` 复用；实测首屏 `index` 从 265160 B 降到 254514 B（距 5% 警戒线余量约 8.5 KB）。
  ⚠️ 拆分边界的实测约束：把整棵视图层抽成 `AppView` 并传 288 字段状态对象会让两端各构造一次对象、`index` 涨约 10 KB；把全部 hook 编排塞进单个 `useAppState` 同理。在 `BUDGET_KB=272` 且余量 ≥5 KB 的前提下，`App.tsx` 适合按「窄接口内聚块 + 弹窗专用 hook 下沉」推进，不适合整体大对象搬运。
- **传输层与业务方法分离**：`client.ts` 只保留 `request()`、实例字段与 mixin 装配；域方法体在 `clientMethods/*.ts`，用 `this: ClientThis` 声明（不是 `NavigationClient`，否则 Mock 与真客户端任何签名差异都会让所有调用点一起红）。
- **Mock 是同形的第二实现**：`src/API/mock.ts` 实现同一套接口，`tests/clientSurface.test.ts` 在运行时逐方法比对。这保证了演示模式与真后端不会漂移。
- **离线队列在 API 层，不在 UI 层**：`src/API/offlineQueue.ts` 只存「方法名 + 参数」，重放时挂上同一条 `Idempotency-Key`，服务端 `idempotency_keys` 认出重复。

### 5.1 浏览器最低支持基线

与 `package.json` 的 `browserslist` **同一份真话**（改一处就要改另一处，`tests/safariApiGuard.test.ts` 会对两条都做断言）：

| 浏览器 | 最低版本 |
| --- | --- |
| Chrome | chrome >= 111 |
| Edge | edge >= 111 |
| Firefox | firefox >= 113 |
| Safari | safari >= 16.4 |

**验证方式与它的边界**：CI 里的浏览器环节（`smoke` / `a11y` / `contrast` / `perf` / `visual`）全部是
**自研 CDP 驱动本机 Chrome**，没有 Playwright，也**没有真机 Safari / WebKit 验证**。
WebKit 的差异靠静态守卫兜底：`tests/safariApiGuard.test.ts` 扫 `src/ worker/ server/ shared/`，
把「超出上表基线」的 API（`toSorted` / `Object.groupBy` / `Array.fromAsync` / `URL.canParse` /
`Promise.withResolvers` / `popover` / `requestIdleCallback` …）列成清单，**出现即要求伴随特性探测**，
否则 CI 红。所以在写这类调用时，要么换成基线内写法，要么写 `typeof x === "function"` 探测 + 降级分支。

尚未覆盖的部分（真机 WebKit 专项）：真实 Safari 的触摸/滚动行为、`-webkit-` 前缀的渲染差异、
iOS 上的存储配额表现 —— 这些只能靠真机，静态扫描管不到。

### 5.2 CSS 特性：`:has()` 必须显式降级，`color-mix()` 已在基线内

JS 侧靠 `safariApiGuard` 拦，CSS 侧按「是否超出基线」逐个管理：

| 特性 | Chrome | Firefox | Safari | 与基线的关系 |
| --- | --- | --- | --- | --- |
| `:has()` | 105 | **121** | 15.4 | `firefox >= 113` 里的 113–120（含 ESR115）**不支持** |
| `color-mix()` | 111 | 113 | 16.2 | 基线自 2026-12-17 起是 `firefox >= 113`，**全段支持**，无需兜底 |

**`:has()` 的坑比「这条不生效」严重得多**：CSS 的普通选择器列表**不是 forgiving 的** ——

```css
.a:hover .x,
.b:has(:focus-visible) { opacity: 1 }
```

老浏览器认不出 `:has()`，会把**整条规则**丢掉，连那条完全兼容的 `.a:hover .x` 也一起失效。
功能静默坏掉，而 CI 只有 Chromium，永远发现不了。

所以本仓库固定用两段式写法（老浏览器走兜底，新浏览器精修）：

```css
/* ① 所有浏览器都能走的兜底 —— 老浏览器唯一路径 */
.nav-card-in:focus-within { outline: 2px solid var(--accent); outline-offset: 3px; }

/* ② 支持 :has() 时才收紧成「只有键盘焦点画环」 */
@supports selector(:has(*)) {
    .nav-card-in:focus-within:not(:has(:focus-visible)) { outline: none; }
    .nav-card-in:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 3px; }
}
```

判据由 `tests/cssBaselineGuard.test.ts` 钉住：**`:has()` 出现在 `@supports selector(:has(*))`
之外即 CI 红**；`@supports not selector(:has(*))` 块里写 `:has()` 同样判红（逻辑自相矛盾）。

**`color-mix()` 的兼容取舍已经收口**（历史上曾有意不做兜底，2026-12-17 随基线提升消解）：

- 2026-12-17 之前基线是 `firefox >= 111`，而 `color-mix()` 要 Firefox 113；
  当时评估后**有意不补兜底**：受影响的只有 Firefox 111–112 两个过期补丁版本，后果只是
  「少一层淡底 / 淡边」；自定义属性里的未知函数要到 `var()` 展开才失效，
  「同一个 token 写两遍声明」的旧 fallback 手法对 `--accent-wash` 这类 token 不管用，
  只能靠 `@supports` 换值；而当时首屏 gzip 预算贴线，给两个补丁版本加 `@supports` 会顶破门禁。
- P3 审查把基线统一到 `firefox >= 113`（与 Chrome 111、Safari 16.4 同代，覆盖 ESR115），
  全文件 30 余处 `color-mix()` 因此全部落在基线内，不再需要任何降级分支；
  `@supports` 继续只用于 `:has()`（以及将来真正超出基线的特性）。

所以两条特性的处理策略是分开的：**`:has()` 兜底**（缺 8 个版本，且会连带丢弃整组规则，
杀伤面完全不同），**`color-mix()` 随基线提升收口**（已无降级窗口）。

知道了这个边界之后，还有一条经验值得记住：**能不改用新特性就别改**。
`.nav-card-actions` 的浮层显隐原来写的是 `.nav-card-in:focus-within`（祖先选择器，
鼠标点卡片也会亮 → 常驻不消失），后来被改成 `:has(:focus-visible)` 来绕开。
但真正的病根是**选择器范围太大**：浮层按钮早就不在 `<a>` 里了，写成
`.nav-card-actions:focus-within` 就精确命中「焦点落进浮层内部」，`opacity` 不会误亮 ——
一个 CSS3 老特性就够了，不需要 `:has()`。同类地，`.nav-group-tools:has(:focus-visible)`
从来没独立起过作用（工具条是 panel 的后代，`:focus-within` 早已覆盖），2026-11 直接删掉。
现在整份 `index.css` 只剩**一处** `:has()`（卡片焦点环，那里非它不可）。

---

## 6. 构建与分包

`vite.config.ts` 的关键决策：

| 项 | 值 / 做法 | 理由 |
| --- | --- | --- |
| `build.target` | `es2022` | 不让 Vite/rolldown 升级时默认值悄悄漂移；与 `package.json` 的 browserslist（chrome/edge ≥ 111、firefox ≥ 113、safari ≥ 16.4）对齐 |
| 入口 | `index.html` + `mermaid-sandbox.html` | 后者是独立入口，只在 iframe 里跑 |
| `react` 块 | `react` / `react-dom` / `scheduler` | 最稳定，业务改动不必重下 |
| `mui-core` 块 | `scanFirstScreenMui()` 源码级闭包扫描的结果 | 见下 |
| 其它 MUI | 交回 rolldown 自然分包 | 弹窗专用组件只被动态 import，不进 `index.html` 的 modulepreload |
| `katex` / `markdown` / `note-editor` | 各自成块 | 兜底 `vendor` 是首屏块，不显式分流就会把 254 KB 的 KaTeX 塞进首屏 |
| 兜底 | `vendor` | 其余 `node_modules` |
| `chunkSizeWarningLimit` | 600 | — |

**mui-core 的归桶规则**：不在 `manualChunks` 回调里沿模块图上溯判首屏（rolldown 回调期给的 `importers` 混着动态导入边，上一版因此把 `Button` / `Typography` 判进懒加载块，`index.html` 白背 417 KB）。改成从 `main.tsx` 出发**只沿静态 import** 走源码，遇到 `@mui/material` 就把对应文件及其相对依赖闭包逐文件记下来；集合内并成 `mui-core`，集合外交回 rolldown。归错也无害，只是多几个 KB 进预加载。

**mermaid 的处理**：主包**不 import mermaid**。`src/utils/MermaidNode.tsx` 只渲染 `<iframe src="/mermaid-sandbox.html" sandbox="allow-scripts">`，由 `src/mermaidSandbox.ts` 在 opaque origin 里 `mermaid.render()`，渲染后剥掉 `script / foreignObject / image / a / use` 与所有 `on*` / `href*` 属性。mermaid 13 起：限额走 `limits: { maxSourceLength: 30 000, maxEdges: 300 }`（`maxTextSize` 的替代），`theme` 用 `classic` / `classic-dark` 保持 v12 配色（13 的 `default` / `dark` 是新主题），`flowchart.curve` 钉回 `basis`（13 默认改成 `rounded`），`htmlLabels` 配置项已移除（默认包只画 SVG `<text>`，HTML 标签是独立插件）。

> 关于图表大块的懒加载（mermaid 13 口径）：mermaid 13 把图表类型 / 主题 / 布局引擎拆成独立包
> （`@mermaid-js/diagram-*` 等），默认包**不再带 elk 布局**（`@mermaid-js/layout-elk` 是可选插件），
> 产物里没有 `elk-*.js`。产物侧实测：`mermaidSandbox-*.js` 只静态依赖十余个 <10 KB 的核心块
> （合计 < 20 KB），图表 / 主题 / 布局 / swimlane 块（如 `diagram-*.js`、`layout-*.js`、
> `swimlane-*.js`、`dist-*.js`）全部走 Vite 的 `__vite__mapDeps` 动态依赖表按需加载，
> 既不在 `index.html` 首屏清单里，也不是沙箱入口的静态依赖。这条结论由
> `tests/elkChunkGuard.test.ts` 钉住 —— 一旦有人把大块改成静态 import，或换回带 elk 的整合包
> （`@mermaid-js/mermaid-max` / `@mermaid-js/layout-elk`），1.46 MB 级的大块就会回到沙箱入口的
> 路径上，而**体积预算拦不住它**（沙箱不在首屏清单里），所以必须靠这条守卫。

**首屏清单口径**（本机构建实测，2026-10-30）：总计 **882.6 KB / gzip 289.6 KB / 6 个文件**
`mui-core 328.8 + index 250.1 + react 201.9 + vendor 75.3 + css 23.3 + preload-helper 3.2`（KB，未压缩）。

---

## 7. 部署与升级

### 7.1 Cloudflare

- 常态路径：**Cloudflare Workers Builds** 连着 GitHub，push 即构建部署。这条线在 2027-01-01 阶段 0 起带部分 CI 门禁：构建命令含 typecheck / lint / 契约与品牌守卫 / 单测 / 构建 / 首屏体积预算，但仍**不等 GitHub CI 全量结论**（e2e、审计等更长链条只在 CI 里）。`deploy.yml` 文件头有说明。
- **Builds 配置基线**（配置在 Cloudflare 侧，不在仓库里；重建 Worker / 换账号时按此表恢复，2027-01-01 快照）：
  - Worker 名与 `wrangler.jsonc` 的 `name` 一致：`cloudflare-navihive1`；分支 `main`；根目录 `/`。
  - Build command：`npm ci && npm run typecheck && npm run lint && npm run check:api && npm run check:brand && node script/unit-tests.mjs && npm run build && npm run check:budget`。
  - Deploy command：`npx cf deploy --prebuilt`；Preview command：`npx cf previews deploy`
    （产物在 `.cloudflare/output`，直接用 `wrangler deploy` 会被拒绝：`Please run cf deploy instead`）。
  - 排障时看构建记录的 `build_trigger_metadata.deploy_command`（当时的快照），不要看
    `trigger.deploy_command`（会随配置更新而变化）。
  - 核对命令：`npx cf workers get cloudflare-navihive1` 取到 script tag →
    `npx cf builds list --worker <script-tag> --per-page 3` 看最近构建的 `build_outcome`；
    `npx cf builds workers get <script-tag>` 看当前配置。
- 应急路径：`.github/workflows/deploy.yml` 仅 `workflow_dispatch`，**必须填 `ci_run_id`**，流水线自己去 `gh run view` 查那场 CI 的结论；不是 success / 不是 main / 不是 `CI` 这个 workflow 一律不部署。
- 配置在 `wrangler.jsonc`：`main: worker/index.ts`、`assets.run_worker_first: true`、`d1_databases`（binding `DB`）、`kv_namespaces`（`FILES_KV`）、`triggers.crons` 只有一条 `0 * * * *`（免费版全账号只有 5 个 cron 触发器）。敏感值一律 `wrangler secret put`。

### 7.2 自托管

```mermaid
flowchart LR
  P["push main"] --> CI["CI（ci.yml）"]
  CI -- "conclusion=success" --> PUB["docker-publish.yml<br/>ghcr.io/zwjttztt/navihive:latest"]
  PUB --> HOST["VPS: docker compose"]
  HOST --> APP["navihive 容器<br/>非 root, /app/data"]
  APP -- "/spool/request" --> UPG["upgrader 容器<br/>持 docker.sock"]
  UPG --> HC{"重建后 healthy?"}
  HC -- "是" --> DONE["升级完成"]
  HC -- "否 / 超时" --> RB["回滚 navihive:previous"]
```

- 镜像：`Dockerfile` 多阶段构建，runtime 只带 `dist/client/` 与 `dist-server/entry.mjs`（esbuild 自包含单文件），**不含 node_modules 与源码**。
- 多架构：`docker-publish.yml` 用 amd64（`ubuntu-24.04`）与 arm64（`ubuntu-24.04-arm`）**各自原生构建**，最后 `docker buildx imagetools create` 合并 manifest —— 避免 QEMU 下重跑一遍 `tsc -b` + `vite build`。
- compose 两个服务：`navihive`（业务，只绑 `127.0.0.1:8787`，`replicas: 1`，SQLite 单写者）+ `upgrader`（`docker:27-cli`，持 sock，不开端口、不跑业务代码）。
- **升级流程**：网页端 `POST /api/system/upgrade`（owner）→ 只写 `/spool/request` → upgrader 轮询消费 → `docker pull` → 给**当前** ImageID 打 `navihive:previous` 锚点 → `compose up -d --force-recreate --no-deps navihive`。
- **健康门禁**：重建后轮询 `docker inspect --format '{{.State.Health.Status}}'`，3 秒一次最多 40 次（120 秒，覆盖 `start-period 15s + retries 3 × interval 30s`）；`healthy` 才算过关，`unhealthy` 或一直 `starting` 都回滚到 `navihive:previous`（`server/upgradeHealth.ts`）。
- 探活端点：容器 `HEALTHCHECK` 打 `GET /api/readyz`（公开、跑一条 `SELECT 1`，库打不开回 503），任何 2xx/3xx 算健康。不碰库的 liveness 另有一个 `GET /api/healthz`（恒 200 + `{ok:true}`）——**`HEALTHCHECK` 刻意不用它**：零 DB 的探针会把「数据库打不开」的镜像判成 healthy，自动回滚就永远不触发。
- 审计：升级的每次判定都落 `audit_log`（`system-upgrade` / `.failed` / `.denied`），且**在响应之前** `await` 写完 —— 因为容器随时会被换掉。

---

## 8. 本文档未覆盖 / 未确认

- 各端点的请求与响应字段：见 `api.md`；字段形状以 `src/API/types.ts` 为准，本文不复述。
- WebDAV 客户端的协议细节（`worker/webdav/`）：未在本文展开。
- mermaid 13 默认包不再带 elk 布局；图表 / 主题 / 布局块以独立懒加载块存在（走 `__vite__mapDeps`），由 `tests/elkChunkGuard.test.ts` 钉住，见 §6。
