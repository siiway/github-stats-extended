# 自部署 GitHub Stats Extended

自部署实例有三种方式：Cloudflare Workers、Docker 或 Vercel。推荐 Workers：免费计划足以支撑个人实例，并在同一域名下提供卡片接口、Wizard、文档和账号管理。

## 获取 GitHub 令牌

卡片通过 GitHub Personal Access Token 生成。部署前先创建一个；之后可以添加更多，服务器会轮换使用以分散速率限制。任何以 `PAT_` 开头的变量名都会被识别，所以可以按令牌所属账号命名（`PAT_1`、`PAT_2`、`PAT_wyf9`…）。

### Classic 令牌

1. 打开 [Settings → Developer settings → Personal access tokens → Tokens (classic)](https://github.com/settings/tokens)。
2. 新建 classic 令牌，勾选 `repo` 和 `read:user` 权限。
3. 复制令牌。

### Fine-grained 令牌

Fine-grained 令牌默认只能访问公开仓库，除非显式授予仓库访问权限，因此私有贡献统计会受限。

1. 打开 [Settings → Developer settings → Personal access tokens → Fine-grained tokens](https://github.com/settings/personal-access-tokens)。
2. 新建令牌，选择有效期并选中所有仓库。
3. 为 Commit statuses、Contents、Issues、Metadata 和 Pull requests 授予只读权限。
4. 复制令牌。

### 公开实例

如果部署的所有令牌都只能读取公开数据，设置 `PUBLIC_ONLY_PATS="true"`，即可在访客之间共享公开卡片缓存。能读取私有数据的令牌必须保持未设置，因为私有数据会影响未登录请求的统计结果。

## Cloudflare Workers

一个 Worker 同时提供五个卡片接口、`/frontend/` 的 Wizard、`/frontend/docs/` 的文档和账号管理。它使用 D1 存储账号与可续算状态、Workers Static Assets 托管构建产物、Workers Cache API 缓存公开卡片，不需要 PostgreSQL、KV、队列、Cron Trigger 或外部服务器。

Worker 读取仓库根目录的 `wrangler.jsonc`。该文件指向 `apps/workers/src/index.js`、`apps/workers/build/assets` 和 `apps/workers/migrations`，因此在仓库根目录或 `apps/workers` 下运行 Wrangler 与 Bun 脚本都可以。

### 前置要求

- Node 24.x（见 `.nvmrc`）与 [Bun](https://bun.sh) 1.4.x。
- Cloudflare 账号，免费计划足够个人实例使用。

### 本地运行

在仓库根目录执行：

```sh
bun install --frozen-lockfile
bunx --cwd apps/workers wrangler d1 migrations apply DB --local
bun run --filter=./apps/workers dev
```

打开 Wrangler 打印的地址下的 `/frontend/`。`dev` 会先构建当前 core 与前端，再启动 Wrangler；Worker 源码改动会自动重载。修改 core 或前端后，在另一个终端执行 `bun run --filter=./apps/workers build` 再刷新页面。

访客预览使用内置数据。要展示真实 GitHub 卡片，创建被忽略的 `apps/workers/.dev.vars`：

```sh
PAT_1=ghp_your_token
```

额外令牌使用任意 `PAT_` 前缀即可，例如 `PAT_2`、`PAT_wyf9`。本地 OAuth 需要注册回调为 Wrangler 地址加 `/frontend` 的 GitHub OAuth 应用，并把同一地址填入 `OAUTH_REDIRECT_URI`。

执行 `bun run --filter=./apps/workers test:workers` 运行本地 workerd、D1、缓存和静态资源测试。

### 首次部署

1. 执行 `bunx --cwd apps/workers wrangler login` 登录。在 **Workers & Pages** 中查找或注册你的 `workers.dev` 子域。默认主机名为 `<name>.<account-subdomain>.workers.dev`，`name` 取自 `wrangler.jsonc`。
2. 创建数据库：`bunx --cwd apps/workers wrangler d1 create github-stats-extended`，把返回的 UUID 填入 `wrangler.jsonc` 的 `database_id`。
3. 在 `wrangler.jsonc` 的 vars 中设置正式域名，生产环境要求 HTTPS：

   ```jsonc
   "vars": {
     "SITE_ORIGIN": "https://stats.example.com",
   }
   ```

   推荐使用自定义域名，`workers.dev` 域名也可以。在 **Workers & Pages → 你的 Worker → Settings → Domains & Routes** 中添加域名。

4. 部署前先校验配置：`bun run --filter=./apps/workers dry-run`。它会检查 D1 ID 与域名、构建静态资源并在本地打包 Worker。
5. 执行 `bun run --filter=./apps/workers deploy` 部署。它会重新构建、检查产物、应用尚未执行的 D1 迁移并发布，任一步失败即停止。
6. 令牌用 secret 存储，不要写进 `wrangler.jsonc`：

   ```sh
   bunx --cwd apps/workers wrangler secret put PAT_1
   ```

   额外令牌使用任意 `PAT_` 前缀即可，例如 `PAT_2`、`PAT_wyf9`。

7. 启用账号功能需要注册回调为正式域名加 `/frontend` 的 GitHub OAuth 应用，把客户端 ID 和回调地址写入 `wrangler.jsonc` 的 vars，再存储密钥和令牌加密密钥：

   ```jsonc
   "vars": {
     "SITE_ORIGIN": "https://stats.example.com",
     "OAUTH_CLIENT_ID": "your-client-id",
     "OAUTH_REDIRECT_URI": "https://stats.example.com/frontend",
   }
   ```

   ```sh
   bunx --cwd apps/workers wrangler secret put OAUTH_CLIENT_SECRET
   bunx --cwd apps/workers wrangler secret put TOKEN_ENCRYPTION_KEY
   ```

   用 `openssl rand -base64 32` 生成密钥并保留可恢复副本；丢失后所有用户都需要重新登录。修改 vars 或域名后需要重新部署。

8. 在正式域名上验证 `/api/status/up?type=json`、一张真实卡片、`/frontend/docs/` 和 OAuth 流程。

### 升级已有部署

更新代码后在仓库根目录执行 `bun install --frozen-lockfile`，保留现有的 `database_id`、`SITE_ORIGIN` 和 vars。在 `apps/workers` 下用 `bunx wrangler d1 migrations list DB --remote --config ../../wrangler.jsonc` 查看待执行迁移，再执行 `bun run --filter=./apps/workers deploy` 重新构建、迁移并发布。迁移成功但部署失败可以重试；升级期间旧 Worker 仍在服务，因此新迁移必须与运行中的 Worker 兼容。

### 存储、缓存与超大卡片

D1 存储登录名、加密后的 OAuth 令牌、管理密钥、私有访问标记和授权版本。重新授权会更换管理密钥。浏览器只会收到账号元数据和渲染后的 SVG，GitHub 凭据始终留在服务端。现有 PostgreSQL 数据不会迁移，用户需要重新登录。经所有者授权的 README 聚合卡片仍按用户名工作，响应头为 `private, no-store`。

`caches.default` 在完成校验和账号查询后缓存可公开的响应。公开卡片默认 TTL 为十小时；`cache_seconds` 遵循卡片自身的上限，临时错误缓存十分钟，`CACHE_SECONDS=0` 关闭缓存。携带凭据、账号令牌、未知参数或自定义 WakaTime 主机的请求会绕过共享缓存。命中缓存时不发起任何 GitHub 请求，缓存出错则回退到实时生成。

缓存条目仅存在于单个数据中心，并发未命中的合并也只发生在单个 isolate 内。Workers 上不做主动回放：`POST /api/repeat-recent` 返回 410，也不会记录回放历史。

在正式域名上验证缓存时，用带新 `custom_title` 的可缓存公开卡片，在同一位置请求两次：

```sh
curl -sS -D - -o /dev/null "$CARD_URL"
```

应在 TTL 内先看到 `X-GSE-Cache: MISS`，再看到 `X-GSE-Cache: HIT`。缺少该响应头说明请求绕过了缓存。

超大冷卡片会在多次上游调用之间把进度写入 D1。单次请求最多允许 32 次上游尝试；过大的卡片可能返回 **HTTP 202** 与 `Retry-After: 1`、`no-store`，再次请求同一 URL 即继续计算，永远不会把部分统计当作完整结果发布。进度与参数和授权绑定，闲置六小时后过期，并由后续请求清理。

### 轮换令牌加密密钥

1. 用 Wrangler 的 secret 提示把已部署的 `TOKEN_ENCRYPTION_KEY` 设为 `new-key,old-key`。
2. 用你的 GitHub 账号在生产 Wizard 重新登录一次，确保存在使用新密钥加密的记录。
3. 把 `wrangler.jsonc` 复制为被忽略的 `wrangler.rotation.jsonc`，给 `DB` 绑定设置 `remote: true` 并核对 UUID。
4. 在 `apps/workers` 下运行 CLI，把 `YOUR_LOGIN` 换成刚使用的登录名：

   ```sh
   bun run --filter=./apps/workers rotate-tokens --config wrangler.rotation.jsonc --remote --dry-run --verify-user YOUR_LOGIN
   bun run --filter=./apps/workers rotate-tokens --config wrangler.rotation.jsonc --remote --apply --verify-user YOUR_LOGIN
   bun run --filter=./apps/workers rotate-tokens --config wrangler.rotation.jsonc --remote --dry-run --verify-user YOUR_LOGIN
   ```

5. 最后一次扫描显示零候选、零无法解密的记录后，从已部署的 secret 中删除旧密钥。

CLI 从环境变量或本地开发设置读取 `TOKEN_ENCRYPTION_KEY`，遇到无法用所提供密钥解密的记录会停止写入。不带 `--remote` 时操作本地 D1 数据库，`--apply` 才会写入。

### 免费计划限制

Workers 免费计划为每次请求 10 ms CPU、50 次外部子请求、6 个等待响应头的连接，每天 10 万次 Worker 请求。静态资源请求免费。D1 免费计划为每次调用 50 条查询、每天 500 万行读取和 10 万行写入，每个数据库 500 MB。访问量较大或存在大量未完成的私有卡片时可能耗尽配额。依赖免费计划前，请查看已部署 Worker 在冷启动、预热和登录场景下的 CPU 指标。

## Docker

发布镜像由 `Dockerfile.vercel` 构建，运行带预构建前端的 Express 后端。

```sh
docker run -d \
  -p 9000:80 \
  -e PAT_1=YOUR_PERSONAL_ACCESS_TOKEN \
  ghcr.io/stats-organization/github-stats-extended:latest
```

实例随后位于 `http://localhost:9000`。自行构建可在仓库根目录执行 `docker build -f Dockerfile.vercel .`。

Docker 运行的是旧版 PostgreSQL 目标。未设置 `POSTGRES_URL` 时仍能渲染卡片，但不保存账号、也无法主动刷新缓存卡片。设置后服务器会保存被请求的卡片并刷新它们，此时 `UPDATE_AFTER_HOURS` 与 `DELETE_AFTER_HOURS` 生效。设置 `TOKEN_ENCRYPTION_KEY` 可在数据库中以加密形式保存 GitHub 令牌；已有令牌会在用户下次登录时加密，或在带密钥重新部署后立即执行：

```sh
POSTGRES_URL=… TOKEN_ENCRYPTION_KEY=… bun run --filter=./apps/backend encrypt-access-tokens
```

本地开发时，`bun run dev:backend` 会用 `apps/backend/.env` 启动同一服务器。

## Vercel

1. Fork 本仓库并在 Vercel 中导入为项目。
2. 将 `Root Directory` 设为 `apps/backend`，`Application Preset` 设为 `Container`。
3. 在 **Environment Variables** 中添加 `PAT_1`（以及额外令牌）。
4. 部署后把生产环境跟踪的分支改为你希望跟踪的分支，而不是 `master`。

可选步骤：

- **数据库：** 挂载 PostgreSQL 并设置 `POSTGRES_URL`，以启用卡片存储和主动刷新。
- **令牌加密：** 按 [Docker](#docker) 一节设置 `TOKEN_ENCRYPTION_KEY`。
- **更长函数超时：** 请求量大时 `/api/repeat-recent` 可能超时；Vercel 默认 5 分钟，提高限制需要付费计划。
- **ISR 代理：** `apps/isr-proxy/` 会把卡片缓存到 Vercel 的持久 ISR 缓存。它硬编码了上游域名，需要替换为你实例的域名。再创建一个 Vercel 项目，`Root Directory` 设为 `apps/isr-proxy`，`Application Preset` 设为 `Other`，然后在卡片实例上把 `REPEAT_BASE_URL` 设为代理域名，让主动刷新同时刷新代理缓存。
- **自有 OAuth 应用：** 设置 `OAUTH_CLIENT_ID`、`OAUTH_CLIENT_SECRET` 和 `OAUTH_REDIRECT_URI` 即可使用自己的 GitHub OAuth 应用。

Vercel 上任何环境变量改动都需要重新部署，不会影响之前的部署。

## 环境变量

Workers 目标从 `wrangler.jsonc`（公开 vars）和 Wrangler secrets（敏感值）读取绑定。Docker 与 Vercel 从进程环境读取同名变量。

| 名称                                                           | 作用                                                                                                 | 取值                                            |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `PAT_*`                                                        | 实例用于生成卡片的 GitHub 令牌，任何以 `PAT_` 开头的名字都会生效，如 `PAT_1`、`PAT_wyf9`，按请求轮换 | 有效 GitHub PAT（必需）                         |
| `PUBLIC_ONLY_PATS`                                             | 所有实例令牌都只能读公开数据时允许共享缓存                                                           | `"true"` 或不设置                               |
| `SITE_ORIGIN`                                                  | 构建站点、sitemap 和 OAuth 使用的正式域名，生产要求 HTTPS                                            | 裸域名，如 `https://stats.example.com`          |
| `OAUTH_CLIENT_ID`、`OAUTH_CLIENT_SECRET`、`OAUTH_REDIRECT_URI` | 公开/私有登录、降级与撤销授权。回调为 `SITE_ORIGIN` + `/frontend`                                    | GitHub OAuth 应用设置                           |
| `TOKEN_ENCRYPTION_KEY`                                         | 用 AES-256-GCM 加密存储的令牌。第一个密钥加密，所有密钥都能解密                                      | 一个或多个 32 字节密钥，base64 或 hex，逗号分隔 |
| `WHITELIST`                                                    | 限制可访问实例的 GitHub 用户名                                                                       | 逗号分隔的用户名                                |
| `GIST_WHITELIST`                                               | 限制可请求的 Gist ID                                                                                 | 逗号分隔的 Gist ID                              |
| `EXCLUDE_REPO`                                                 | 从统计与语言卡片中隐藏的仓库                                                                         | 逗号分隔的仓库名                                |
| `FETCH_MULTI_PAGE_STARS`                                       | 抓取全部星标分页（`true`）、指定页数，默认一页                                                       | `true`、`false` 或正整数                        |
| `CACHE_SECONDS`                                                | 覆盖卡片缓存时长，0 关闭缓存                                                                         | 正整数或 `0`                                    |
| `UPSTREAM_TIMEOUT_MS`                                          | 单次上游请求（含重定向）的超时                                                                       | 1–60000 的整数，默认 `15000`                    |
| `PORT`                                                         | 仅 Docker：Express 监听端口。镜像默认 `80`，容器外默认 `9000`                                        | 端口号                                          |
| `POSTGRES_URL`                                                 | 仅 Docker/Vercel：存储卡片的 PostgreSQL 连接串                                                       | `postgres://user:pass@host/db`                  |
| `UPDATE_AFTER_HOURS`                                           | 仅 Docker/Vercel：已存卡片在多少小时后主动刷新，默认 11                                              | 任意数值                                        |
| `DELETE_AFTER_HOURS`                                           | 仅 Docker/Vercel：多少小时无人请求后停止刷新，默认 192（8 天）                                       | 任意数值                                        |
| `REPEAT_BASE_URL`                                              | 仅 Docker/Vercel：卡片请求域名，用于主动刷新，默认 `VERCEL_BRANCH_URL`                               | 主机名                                          |

## 保持 fork 同步

上游仓库为 `stats-organization/github-stats-extended`。可以用 GitHub 的 **Sync fork** 按钮、[pull](https://github.com/wei/pull) 应用或手动方式同步。本 fork 保留了 Workers、D1、Docker 和 Vercel 支持；合并上游改动前请先阅读 [agent 说明](agent/README.zh.md)。
