# Cloudflare Zone 缓存基线

记录 NaviHive 所用 Cloudflare Zone 的缓存基线，避免「代码里写了 max-age=0，边缘还是缓存 4 小时」这类环境差异再次发生。

## Zone

- 域名：`zwjttzt.com`
- Zone ID：`a625748d88d37682ddc27feeea72b1cd`
- 相关主机：`home.zwjttzt.com`（自托管 nginx 源站）、`myhp.zwjttzt.com`（Cloudflare Worker 自定义域）

## 2026-12-19 第 7 批变更

将 Zone 级 `browser_cache_ttl` 从 `14400`（4 小时）改为 `0`，即 Cloudflare 的 **Respect Existing Headers**。

变更前的实测证据：

- `GET /sw.js` 在 `home.zwjttzt.com` 返回 `Cache-Control: public, max-age=14400, must-revalidate`，而源站 `public/_headers` 写的是 `max-age=0`；
- `myhp.zwjttzt.com` 走 Worker 资产路径，未出现覆盖，仍是 `public, max-age=0, must-revalidate`。

变更后的实测结果（带随机查询串强制新缓存键）：

| 路径 | 主机 | 期望响应头 |
| --- | --- | --- |
| `/sw.js?v=<随机串>` | home / myhp | `Cache-Control: public, max-age=0, must-revalidate` |
| `/?v=<随机串>` | home / myhp | `Cache-Control: public, max-age=60, stale-while-revalidate=60` |
| `/precache-manifest.json?v=<随机串>` | myhp | `Cache-Control: public, max-age=60` |

这说明 Browser TTL 已按源站 `Cache-Control` 走：`/sw.js` 不再被延长到 4 小时，HTML 与清单仍保留各自的短缓存。

## 为什么改 Zone 设置，而不是加 Page Rule / Cache Rule

- 当前 API 令牌有 `zone_settings:edit`，但没有 `page_rules` / `rulesets` 读写权限；为了不在缺少可见性的情况下盲建规则，先改可读可回退的 Zone 设置。
- `browser_cache_ttl=0` 的语义是尊重源站头，不是禁用缓存。源站已经为 `/assets/*`、favicon、`/api/*`、`/sw.js`、HTML 分别声明了缓存策略，改完后这些策略才真正生效。
- URL 版本化（启动脚本 `?v=<发布版本>`、Service Worker `/sw.js?v=<构建号>`）继续保留，作为纵深防御；即使 Zone 配置被误改回 14400，新发布仍会换缓存键。

## 复核命令

```bash
ZONE=a625748d88d37682ddc27feeea72b1cd

# 期望：value = 0
npx cf zones settings get browser_cache_ttl -z "$ZONE"

# 强制新缓存键复核 /sw.js
R=$(date +%s)
curl -sSI "https://home.zwjttzt.com/sw.js?v=zonecheck-$R" | grep -iE '^(HTTP/|cache-control:|cf-cache-status:)'
curl -sSI "https://myhp.zwjttzt.com/sw.js?v=zonecheck-$R" | grep -iE '^(HTTP/|cache-control:|cf-cache-status:)'
```

线上只读冒烟 `npm run smoke:prod -- <url>` 也已把 `/sw.js` 断言收紧为同时要求 `max-age=0` 与 `must-revalidate`，Zone TTL 回退会直接红。

## 回滚

不建议回滚。若必须临时恢复旧行为：

```bash
npx cf zones settings edit browser_cache_ttl --body '{"value":14400}' -z a625748d88d37682ddc27feeea72b1cd
```

回滚后 `/sw.js` 会重新被浏览器缓存 4 小时，只能靠 URL 版本化绕开；同时 `prod-smoke` 会失败。

## 后续注意

- 如果同一 Zone 新增了不带 `Cache-Control` / `Expires` 的主机，浏览器缓存行为会按默认启发式规则处理，而不是统一 4 小时；新增主机时请重新评估这条 Zone 基线。
- 需要按路径精细化缓存时，先给 API 令牌补 `Page Rules` 或 `Rulesets` 权限，再考虑为 `/sw.js` 单列 Cache Rule；不要放宽 `/api/*` 或 HTML 的缓存。
