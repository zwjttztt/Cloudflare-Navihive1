# 真机 / 故障注入矩阵（第 12 批）：懒块失败 · 离线 · AI 故障 · Slow-4G · WebDAV / 定时任务 · 触屏模拟（2026-12-21）

对象：仓库 `chore/vite-8.4-plugin-2`，基线 v46.1.2（`16dc1b8`），产物为当日干净构建的 `dist/client` 与
`dist-server/entry.mjs`；本批新增两个可复现探针脚本并随 v46.2.0 发布。

演练原则：**能在本机真实跑的跑出证据，跑不了的如实标「未验证」**，不用 jsdom / 静态断言代替真机结论。

## 结论速览

| 矩阵项 | 本机结果 | 证据 / 说明 |
|---|---|---|
| Slow-4G（150ms RTT / 1.6Mbps↓ / 750kbps↑ + CPU 4×，移动视口） | ✅ 通过 | `audit:perf` 冷/热两组均低于预算（见 §2） |
| 懒块下载失败（在线，弹窗层兜底） | ✅ 通过 | 真 Chrome 拦截命令面板块；`role=alert` 兜住，文案给「刷新页面」不给「重试」；卡片与整站不受影响；点刷新真的重载后恢复（见 §3.1） |
| 离线 + 懒块没下载到 | ✅ 通过 | `offline:true` 下 `navigator.onLine=false`；文案切「离线状态下这个功能打不开」且无按钮（见 §3.2） |
| 触屏模拟（媒体查询 / 常显入口） | ✅ 通过 | `hover:none`、`pointer:coarse`、`maxTouchPoints≥1`、`nav-touch`、只常显设置+笔记（见 §3.3、§7） |
| AI 故障注入（默认关 / 500 / 401 / 坏 JSON / 空内容 / 网络抛错 / 真超时重试 / 嵌入失败 / 限流） | ✅ 27/27 通过；**顺带发现并修复 1 个真实缺陷** | 真自托管 Node + SQLite + 上游故障 mock；修复项见 §4.2 |
| WebDAV（mock 网盘真实 socket + wrangler） | ✅ 23/23 通过 | 默认挡内网真的零出站、PUT/MKCOL/PROPFIND/GET/DELETE、UTF-8 Basic、密文、坏口令（见 §5） |
| 定时任务（wrangler `--test-scheduled`） | ✅ 29/29 通过 | 6.5 天门槛、滚动保留 3 份只删自动备份、兜底 PROPFIND（见 §6） |
| 真实浏览器跨组拖拽 | ✅ 通过 | `dnd:e2e` 20 轮真实指针事件无 React #185（见 §7） |
| 真机 Safari（iOS / macOS） | ❌ **未验证** | 本机无 Safari、无 iOS / macOS 真机（Windows 工作站） |
| 火狐 Firefox（真机或桌面） | ❌ **未验证** | 本机未安装 Firefox；现有审计/探针只接 Chrome |
| 真实触屏手势（滑动 / 长按 / 多指缩放） | ❌ **未验证** | 只做了 CDP 触摸模拟；没有真机或带触控屏的设备可测 |

环境：Windows 10.0.26300 工作站（Intel i5-13490F / 16 线程 / 32 GB）、Node v22.23.4、
Google Chrome 159.0.8154.110（headless=new，CDP）、WebDAV 与 AI 上游均为本地 mock（不经外网）。
本机可执行项全部通过；未验证项与补齐方式见 §8。

---

## 1. 环境与可复现入口

| 命令 | 覆盖 | 本次结果 |
|---|---|---|
| `npm run smoke` | 可移植 Chrome 冒烟（地标 / 安全头 / 悬停浮层 / 触屏 / 多视口 / 批量删除撤销…） | 46/46 PASS |
| `npm run dnd:e2e` | 真实 Chrome 20 轮跨组拖拽（Pointer 传感器 + 碰撞） | PASS（20 轮，无 React #185） |
| `npm run audit:perf` | Slow-4G 冷启动 / 回访 FCP·LCP·CLS | PASS（两组均达预算） |
| `npm run e2e:chunk` | 懒块失败（在线 / 离线）+ 刷新恢复 + 触屏模拟 | 14/14 PASS |
| `npm run e2e:ai-fault` | AI 故障注入（真自托管 + 上游故障档位 + 出站计数） | 27/27 PASS |
| `npm run e2e:webdav` | WebDAV 真端到端（wrangler + mock WebDAV） | 23/23 PASS |
| `npm run e2e:cron` | scheduled 事件真端到端（wrangler `--test-scheduled`） | 29/29 PASS |

新增脚本：`script/chunk-offline-e2e.mjs`、`script/ai-fault-e2e.mjs`、`script/ai-fault-preload.mjs`
（后两个一组：预加载只在测试 spawn 的自托管子进程里生效，不绕过 safeFetch / SSRF 校验）。

## 2. Slow-4G（移动端体感审计）

口径：视口 390×844 @DPR3、Slow-4G（latency 150ms、下行 1.6Mbps、上行 750kbps）、CPU 节流 4×；
冷启动每组 3 轮全部计入中位数，回访 4 轮（首轮预热剔除后 3 轮计入）；静态服务按线上口径 gzip。

| 组 | FCP | LCP | CLS（各轮最大值） | 预算 | 参考 |
|---|---|---|---|---|---|
| 冷启动 | 812ms（区间 720–820） | 3068ms（2856–3240） | 0.02（最差第 1 轮） | ≤3400 / ≤5800 / ≤0.1 | 首屏传输 313 KB / 102 请求；TTFB 153ms |
| 回访 | 112ms（100–124） | 1044ms（844–1112） | 0.02（最差第 1 轮） | ≤500 / ≤1700 / ≤0.1 | 传输 9 KB / 101 请求；TTFB 19ms |

结论：两组三个指标全部低于预算，输出「首屏体感审计通过」。

## 3. 懒块失败 / 离线 / 触屏模拟（`script/chunk-offline-e2e.mjs`）

真实 Chrome + `dist/client` 静态服务 + CDP 网络拦截；`Network.setBlockedURLs(["*CommandPalette-*"])`
拦命名匹配的动态块，按 Ctrl+K 的同一个 `window keydown` 监听触发命令面板懒加载。

### 3.1 在线失败（整页不受影响 → 刷新真的恢复）

- 拦截后触发：`[role=alert]` 内容为
  `这个功能没能加载出来 / 多半是站点刚更新、你打开的还是上一版页面。点下面的按钮会清掉缓存、刷新页面后重新加载。/ [刷新页面]`。
- 断言通过：错误边界在弹窗层兜住（页面正文不含根 ErrorBoundary 的「页面出了点问题」）；
  卡片仍为 3 张（整站不受影响）；按钮只有 1 个且文案是「刷新页面」，全文不含「重试」。
- 恢复闭环：清掉拦截后点「刷新页面」→ `performance.timeOrigin` 变化（页面真的重载）→
  错误面板消失、卡片重新渲染 → 再触发 Ctrl+K，`[aria-label="命令面板"]` 正常打开。
- 控制台只留下被拦动态块的 `TypeError: Failed to fetch dynamically imported module: …/assets/CommandPalette-*.js`（预期故障）。

### 3.2 离线失败（`navigator.onLine === false`）

- `Network.emulateNetworkConditions({offline:true})` 后 `navigator.onLine` 实测 `false`；再触发懒加载。
- 注意：离线时页面另有「网络已断开：改动已暂存本地…」的提示条也带 `role=alert`，
  探针按 ChunkBoundary 文案精确择取，不误抓提示条。
- `ChunkBoundary` 文案：`离线状态下这个功能打不开 / 它的代码还没下载到本机，联网后自动就能用。已经做过的改动都存好了，联网后会继续同步。`，
  **没有任何按钮**（离线重试/刷新无用）；卡片仍为 3 张、无根错误。

### 3.3 触屏模拟

`Emulation.setTouchEmulationEnabled({enabled:true,maxTouchPoints:1})` 后加载页面：

- `matchMedia("(hover: none)").matches === true`、`matchMedia("(pointer: coarse)").matches === true`；
- `navigator.maxTouchPoints === 1`、`<html>` 带 `nav-touch`；
- 卡片浮层：设置按钮 opacity 1、笔记按钮 opacity 1、星标按钮 opacity 0；
  复制快捷条未渲染（`null`：无账号密码的卡片本来就不渲染该元素，与隐藏等价）。

边界：验证的是浏览器触摸模拟的媒体查询与常显入口，**不是真机多点触控手势**（见 §8）。

## 4. AI 故障注入（`script/ai-fault-e2e.mjs` + `script/ai-fault-preload.mjs`）

真自托管进程（`dist-server/entry.mjs` + Node + SQLite）启动后：初始密码登录 → 强制改密 →
新密码重登 → 经 `/api/configs/batch` 写 `ai.*` 配置；上游模型由预加载 mock 在 undici fetch 层接住，
按配置里的模型名切档位，并逐次追加出站日志供测试脚本计数。

### 4.1 9 组故障场景（27 项断言全过）

| 场景 | 上游模型档位 | 实测结果 | 上游出站次数 |
|---|---|---|---|
| 默认关 | 未配置 | `/api/ai/status`：`enabled=false`、`problem=AI 助手没开（设置 → AI 设置）`；`POST /api/ai/site-meta` → 400 同文案 | **0** |
| 正常对照 | `mock-ok` | `enabled=true`、`problem=null`；site-meta → 200 + suggestion（`正常路径补全`） | 1 |
| 上游 500 | `mock-http-500` | `POST /api/ai/site-meta` → 502 `目标返回 500` | 1（**不重试**） |
| 上游 401 | `mock-http-401` | → 502 `目标返回 401` | 1（不重试） |
| 坏 JSON | `mock-bad-json` | → 502 `模型返回的不是 JSON` | 1（不重试） |
| 空内容 | `mock-empty` | → 502 `模型没给出内容` | 1（不重试） |
| 网络层抛错 | `mock-net-throw`（fetch 抛 TypeError） | `POST /api/ai/suggest-tags` → 502 `抓取失败` | 1（该端点无重试） |
| 真超时 | `mock-hang`（挂到 AbortSignal 超时） | `site-meta` → 502 `抓取超时`，耗时 **24007ms**（12s 单跳 × 2） | **2（恰好重试一次）** |
| 嵌入失败 | `mock-http-500`（仅嵌入模型） | `POST /api/ai/test` → 200 `success:false`、`文本模型通了，但嵌入模型没通（语义搜索会不可用）`、`embed.message=目标返回 500` | 2（文本 1 + 嵌入 1） |
| 故障后站点读写 | 恢复正常档 | 新增分组 200、分组列表含之、新增站点 200、站点列表 200、审计接口 200 | — |
| 文本端点限流 | 循环调用 site-meta | 第 13 次（此前同窗口已用 8 次文本额度）返回 429 `刚用了太多次 AI，歇一分钟再试` | 429 那次 **0**（限流先于出站） |

### 4.2 发现并修复的缺陷：配置写闸门误伤排在其后的写端点（AI 限流被遮蔽）

**故障注入首次实跑现象**：在限流循环里，第 13 次 `POST /api/ai/site-meta` 收到的 429 是
`配置修改过于频繁，请 30 秒后再试`（`rate_limited`），而不是 AI 路由自己的
`刚用了太多次 AI，歇一分钟再试`。计次也对不上：当时配置写 8 次 + AI 写 9 次 + 循环 12 次 = 累计第 30 次写入。

**根因**：`worker/routes/config.ts` 的 `handleConfigRoutes` 把「写方法先过配置写闸门（30 次/60s）」
放在路径匹配之前，而它在 `PROTECTED_ROUTES` 里排在 AI 路由之前（数据路由在它之前所以不受影响）。
于是所有走到配置路由但并非 `configs` 的写请求（当前是 `POST /api/ai/*`）都消耗配置写配额，
累计 30 次后先被配置锁拦下，AI 的五端点各自的 20/10/30 次内存限流成了不可达文案。

**修复**：闸门只在 `path === "configs" || path.startsWith("configs/")` 时执行，其余路径直接返回 `null`
交给后面的路由；`tests/configRoutes.test.ts` 新增回归用例
「非 configs 路径的写请求不被配置写闸门误伤」（`limitWrites:true` 下 `POST ai/site-meta` 必须返回 `null` 且不回写计数）。

**变异验证**：把条件临时改回旧的 `if (WRITE_METHODS.has(method))` → 该用例失败
（`not ok 23 …`，23 条中 22 过 1 挂）；恢复后 23/23 通过，整套 `e2e:ai-fault` 27/27 通过且 429 文案变为
`刚用了太多次 AI，歇一分钟再试`、出站 0。

## 5. WebDAV 真实端到端（`npm run e2e:webdav`）

wrangler dev + workerd + 本地 mock WebDAV（真实 socket）：**23/23 通过**。要点证据：

- 默认挡内网：未开 `webdav.allowPrivateNetwork` 时指向 `127.0.0.1` 的上传被拒，报
  `WebDAV 服务器地址不允许指向内网或本机…`，且 mock 网盘**一条请求都没收到**（不是发完再报错）；
- 上传成功：`navihive-backup-YYYYMMDD-HHMMSS-mmm.json.gz` 真落到 mock 网盘；Basic 凭据按 UTF-8 正确编码
  （中文口令实测期望值与收到值一致）；目录已存在只发 PUT，不做多余预检；
- 目录不存在（PUT 409）→ 补发 MKCOL 后重试 PUT 成功；列目录 PROPFIND 能列出并下载回原分组与站点；
- 网盘上文件是密文（看不到站点名明文）；口令错报 `badPassword` 且尝试 2 个候选；
- 删除后 mock 网盘上确实消失。

## 6. 定时任务真实端到端（`npm run e2e:cron`）

wrangler dev `--test-scheduled` 真实派发 scheduled 事件：**29/29 通过**。要点证据：

- `/__scheduled` 触发后自动备份真的发生：网盘出现 `navihive-backup-auto-*.json.gz`；
- 库里记下 `webdav.lastAutoBackup` 文件名与 `lastAutoBackupAt` 时间；
- 6.5 天门槛：未满再触发只 PUT 1 次、且不改写上次成功时间；把时间拨回 8 天前触发会补上一份；
- 滚动保留：第 4 份自动备份上传后删掉最老一份，自动备份只剩 3 份；
- 手动备份不被清理（含删掉 `lastAutoBackup` 记录后走 PROPFIND 列目录兜底的清理路径）；
- 兜底分支确实发了 PROPFIND（先证明不是「测空气」）。

## 7. 真实浏览器交互（`npm run smoke` / `npm run dnd:e2e`）

- `smoke` 46/46：渲染/地标/安全头、悬停浮层显隐、触摸模拟常显入口（设置+笔记，星标与快捷条隐藏）、
  5 档视口（1440 / 1200 / 1000 / 900 / 420）导航可达且无横向溢出、批量删除与撤销等。
- `dnd:e2e`：真实 `Input.dispatchMouseEvent` 20 轮同组/跨组拖拽，无 React #185；
  取消回滚、保存后退出排序模式均正常。

## 8. 未验证项（如实记录，不用模拟当覆盖）

| 项 | 状态 | 原因 | 补齐所需 |
|---|---|---|---|
| 真机 Safari（iOS / macOS） | ❌ 未验证 | 本机为 Windows，未安装 Safari，无 Apple 真机 | macOS / iOS 真机 + WebDriver/Playwright WebKit；重点复跑 mermaid 沙箱 iframe（`sandbox="allow-scripts"` + module script）、`:has()` / `@supports` 分支、PWA 安装与 Cache Storage 清理、懒块失败与刷新恢复 |
| Firefox（真机 / 桌面） | ❌ 未验证 | 本机未安装 Firefox；现有探针只接 Chrome（`findChrome` / `CHROME_PATH`） | 安装 Firefox 或 CI 加 Playwright Firefox；至少复跑 smoke / dnd / e2e:chunk（`Network.setBlockedURLs` 换成 Playwright route 拦截） |
| 真机触屏手势（滑动 / 长按 / 多指缩放 / 拖拽排序） | ❌ 未验证 | 只有 CDP `Emulation.setTouchEmulationEnabled` 的媒体查询与显隐验证，没有触控设备 | Android Chrome 与 iOS Safari 真机手动或 Appium 用例；覆盖卡片长按菜单、分组拖拽排序、记事本手势 |
| 真实 Slow-4G 蜂窝网络 | ⚠️ 仅模拟 | CDP 网络 + CPU 节流，不是运营商链路 | 真机 4G 弱网（弱信号/地铁）用 WebPageTest 或真机抓 PerformanceObserver |
| 真实 CDN 缺块 / 版本错配 | ⚠️ 仅模拟 | 用 `Network.setBlockedURLs` 拦懒块，未走「线上发版后旧 index 引用旧 chunk」真实链路 | 预发环境部署两版资源后保留旧页点击弹窗复现 |
| 真实外部模型故障 | ⚠️ 仅模拟 | 预加载 mock 在 undici fetch 层注入故障，**仍经 safeFetch 校验**，但没打真实外部模型 | 预发用无效密钥 / 黑洞地址各跑一次；本机已覆盖超时/5xx/坏响应/网络错/嵌入故障 |
| 真实 NAS WebDAV | ⚠️ 仅 mock | mock WebDAV 真实 socket，不是真网盘/群晖 | 用一台内网 NAS 开 `allowPrivateNetwork` 往返一次上传/下载/恢复 |

## 9. 小结

- 本机可执行的真浏览器 / 真进程 / 真网络模拟矩阵项 **全部通过**：
  `smoke` 46/46、`dnd:e2e`、`audit:perf`（冷热三指标达标）、`e2e:chunk` 14/14、`e2e:ai-fault` 27/27、
  `e2e:webdav` 23/23、`e2e:cron` 29/29。
- 故障注入真实发现并修复 1 个产品缺陷：配置写闸门误伤后置写端点，导致 AI 端点自己的限流被配置锁遮蔽；
  已修（闸门限定 configs 路径）+ 回归用例 + 变异验证。
- 真机 Safari / Firefox、真实触屏手势、真实蜂窝网络 / 真实 CDN 缺块 / 真实外部模型 / 真实 NAS
  仍为未验证项，需对应真机或外部环境补齐；不得用本报告的模拟结果替代这些结论。
