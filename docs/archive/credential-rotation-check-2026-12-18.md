# 历史明文凭据最终确认（2026-12-18）

> 这是一次性核查快照，记录「仓库历史里曾明文提交的 `AUTH_*` 现在还能不能用」。
> 结论写在下面，**不记录任何密钥值**——只记提交号、值形态、登录结果和书面决定。

## 背景

`wrangler.jsonc` 文件头与 `.gitleaks.toml` 都记着同一件事：仓库早期提交曾把管理员账号密码、
`AUTH_SECRET` 等以明文写进过配置文件/启动脚本。工作区当前没有明文（`wrangler.jsonc` 的 `vars`
只有 `AUTH_ENABLED: "true"`），CI 的 gitleaks 工作区扫描与每周全历史扫描也都在跑。

## 核查范围与方法

- 提交：`git log --all -S AUTH_PASSWORD` 命中的 6 个早期提交（含 2026-09-29 Docker 自托管引入、
  2026-10-14 收尾），只看这些提交里的 `docker-entrypoint.sh` / `Dockerfile` /
  `docker-compose.yml` / `wrangler.jsonc` / `.env*` / `README.md`。
- 候选：从上述文件里提取 `AUTH_USERNAME` / `AUTH_PASSWORD` 赋值，去重后得到 4 个账号候选、
  2 个密码候选。
- **不回显值**：脚本只打印候选数量与登录状态码，不打印任何账号/密码明文。
- 登录探针：用候选值对 `home.zwjttzt.com`、`myhp.zwjttzt.com` 打 `POST /api/login`；
  两站 D1/SQLite 里的真实用户名另行只读核对（`SELECT id, username, role, status`），
  不读取也不回显 `password_hash` 的内容。

## 结果

| 项 | home.zwjttzt.com（自托管） | myhp.zwjttzt.com（Cloudflare） |
| --- | --- | --- |
| 历史密码 × 真实用户名 | 全部 `401` / `success=false`（后续探测触发登录限速 `429`，未出现成功） | 全部 `401` / `success=false`（后续 `429`） |
| 管理员凭据形态 | `users` 表 `password_hash` 为 `pbkdf2$…`，长度 80；容器 env 里的种子密码也已不能登录（`401`） | 3 个账号 `password_hash` 均为 `pbkdf2$100000$…`，长度 80；D1 `auth.password` 同为 `pbkdf2$100000$…` |
| 结论 | **历史明文值已失效** | **历史明文值已失效** |

## 书面决定

**决定：保留 Git 历史，不做 `git filter-repo` / BFG 重写与 force-push。**

理由：

1. 历史明文对应的账号/密钥在生产两站都**已实测不可登录**，凭据本身已完成轮换；
   保留历史不增加可用的登录面。
2. force-push 重写历史会打断所有协作者的工作副本，且 GitHub 对已丢弃的 commit 对象
   不保证立即回收（`.github/workflows/secret-history.yml` 文件头记着同款结论）——
   重写不能保证「彻底清除」，却一定带来协作破坏。
3. 现有防线已覆盖增量：CI 工作区 gitleaks（阻断）+ 每周全历史扫描（只报告）。
4. 若将来确有合规要求必须重写历史，另起一次维护窗口，按 `SECURITY.md` 的轮换 SOP
   先完成所有密钥轮换与通知，再单独执行重写；不要夹在常规发版里做。

## 待办边界

- 这份核查证明「历史值不能用」，**不证明**当前线上密码的强度是 12 位以上随机串
  （哈希不可逆，无法从库里反推）。当前凭据强度由首次改密时执行的
  `validatePasswordStrength` 守卫保证。
- 若需轮换任何服务端密钥，按 [`SECURITY.md`](../SECURITY.md) 的顺序执行：
  先导出独立口令备份 → 换 `AUTH_SECRET` / `DATA_ENCRYPTION_KEY` → 重填加密项 →
  最后改管理员密码。
