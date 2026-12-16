# NoteBox 服务端 API

Base URL：`http://<host>:8787`
交互式文档：`/api/docs`（Swagger UI）、`/api/openapi.json`（OpenAPI 规范）

除 `/api/health`、`/`、`/api/auth/register`、`/api/auth/login` 外，
所有接口都需要请求头：

```
Authorization: Bearer <token>
```

---

## 鉴权

### POST /api/auth/register

注册账号。**仅在系统尚无任何账号时开放**；后续注册需管理员在请求头附带
`X-Admin-Token: <NOTEBOX_ADMIN_TOKEN>`。

```json
{ "username": "admin", "password": "your-password" }
```

约束：用户名 ≥ 3 字符，密码 ≥ 6 位。

响应：

```json
{
  "token": "eyJleHAi...",
  "expiresAt": 1799820555000,
  "username": "admin",
  "isAdmin": true
}
```

> **也可以完全不用这个接口**：在 `.env` 里配置 `NOTEBOX_ADMIN_USER` +
> `NOTEBOX_ADMIN_PASSWORD`，容器启动时自动开户（账号已存在则重置密码）。
> 详见 [DEPLOY.md · 账号与密码配置](DEPLOY.md#七账号与密码配置环境变量)。

### POST /api/auth/login

```json
{ "username": "admin", "password": "your-password" }
```

响应同上。密码错误返回 `401`。

### GET /api/auth/me

返回当前用户：`{ "id": "...", "username": "...", "isAdmin": false }`

### POST /api/auth/password

```json
{ "oldPassword": "旧密码", "newPassword": "新密码" }
```

---

## 笔记

### GET /api/notes

| 查询参数 | 默认 | 说明 |
| --- | --- | --- |
| `since` | `0` | 仅返回 `updatedAt >= since` 的笔记（增量同步用） |
| `limit` | `1000` | 最大 5000 |
| `include_deleted` | `false` | 是否包含已删除笔记 |

### GET /api/notes/{id}

返回单条笔记，不存在返回 `404`。

### POST /api/notes

幂等写入（upsert）。**当请求中的 `updatedAt` 小于服务端已有值时不会覆盖**
（Last-Write-Wins）。响应中的 `seq` 是本次写入分配到的同步序号。

```json
{
  "id": "b1c2...",
  "type": "article",
  "title": "标题",
  "content": "Markdown 正文",
  "url": "https://example.com",
  "folder": "分类",
  "tags": ["标签1", "标签2"],
  "starred": false,
  "coverAssetId": "asset-id",
  "createdAt": 1700000000000,
  "updatedAt": 1700000000000
}
```

响应：`{ "ok": true, "id": "...", "rev": "a1b2c3", "serverTime": 1700000000000 }`

### DELETE /api/notes/{id}

软删除（写入墓碑），删除会通过同步接口下发到其他设备。

---

## 附件

### POST /api/assets

`multipart/form-data`：

| 字段 | 说明 |
| --- | --- |
| `file` | 二进制文件（必填，≤ 32MB） |
| `noteId` | 关联的笔记 id |
| `name` | 原始文件名 |
| `assetId` | 客户端生成的 id（可选，不传则服务端生成） |

响应：`{ "id": "...", "url": "/api/assets/xxx", "size": 12345, "seq": 42 }`

### GET /api/assets/{id}

返回二进制内容，带正确的 `Content-Type`，私有缓存 1 年。

### DELETE /api/assets/{id}

删除附件。

---

## 同步

### GET /api/sync?cursor=<同步游标>

一次性拉取增量变更。

> **游标说明**：同步游标是服务端分配的单调递增序号 `seq`（每用户一个计数器，
> 笔记与附件共用），**不是时间戳**。因为笔记的 `updatedAt` 来自客户端时钟，
> 与服务端时间不同源，用时间戳做增量条件会导致笔记永远"早于游标"而拉不回来。

| 参数 | 说明 |
| --- | --- |
| `cursor` | 上次同步返回的游标，首次同步传 `0`（全量） |
| `since` | 旧版兼容参数，等价于 `cursor` |

响应：

```json
{
  "serverTime": 1700000000000,
  "cursor": 42,
  "notes": [ /* 变更的笔记 */ ],
  "deletedIds": ["已被删除的笔记 id"],
  "assets": [ /* 附件元信息（不含二进制） */ ]
}
```

客户端流程：

1. 本地有变更的笔记 → `POST /api/notes`（服务端按 `updatedAt` 做 Last-Write-Wins）
2. 本地未上传的附件 → `POST /api/assets`（带上所属 `noteId`）
3. 本地删除的笔记 → `DELETE /api/notes/{id}`（墓碑，会下发给其他设备）
4. `GET /api/sync?cursor=<上次游标>` 拉取服务端变更
5. 对返回的 `assets`，**以本地是否真的存在该附件为准**决定是否下载
   （不能只看"已同步"标记，否则本地数据被清空后会永远拉不回来）
6. 把响应里的 `cursor` 存为新的游标

冲突与边界：

| 场景 | 行为 |
| --- | --- |
| 本地与服务端都有该笔记 | 比较 `updatedAt`，新的覆盖旧的 |
| 本地笔记较新 | 再次 `POST /api/notes` 推送上去 |
| 服务端笔记较新 | 覆盖本地 |
| 服务端已删除 | 从 `deletedIds` 得知，本地同步删除 |
| 本地数据被清空 / 换设备 | 客户端检测到本地为空且游标非零，自动回退为全量拉取 |

---

## 导入 / 导出

### GET /api/export

返回当前用户的完整备份：

```json
{
  "format": "notebox-backup",
  "version": 1,
  "exportedAt": 1700000000000,
  "notes": [ ... ],
  "assets": [ { "id": "...", "name": "...", "mime": "...", "data": "base64..." } ]
}
```

### POST /api/import

请求体与 `/api/export` 一致，按 `updatedAt` 合并。响应：

```json
{ "ok": true, "notes": 12, "assets": 5 }
```

---

## 其他

### GET /api/health

```json
{ "status": "ok", "name": "NoteBox Server", "version": "1.0.0", "serverTime": 1700000000000 }
```

> 健康检查**不需要鉴权**，所以它只能证明「服务器活着」，不能证明「已登录」。
> 扩展的同步接口需要 `Authorization: Bearer <token>`。
>
> 出于信息泄露考虑，这里**不返回**用户数与笔记数，统计请用 `/api/stats`。

### GET /api/stats

统计信息，**需要鉴权**：

```json
{ "users": 3, "notes": 42, "assets": 7 }
```

### GET /

返回一个服务状态页，便于用浏览器确认部署是否成功。

### DELETE /api/admin/notes

清空当前用户的全部笔记与附件，需 `X-Admin-Token` 请求头。

---

## 安全说明

### 接口文档默认关闭

`/api/docs`、`/api/openapi.json`、`/api/redoc` 默认返回 **404** —— 公网部署时它们会把
全部接口结构公开给扫描器。需要排查问题时在 `.env` 里设 `NOTEBOX_ENABLE_DOCS=1` 并重启。

### 登录限流

同一 IP 在 `NOTEBOX_LOGIN_WINDOW` 秒内登录失败达到 `NOTEBOX_LOGIN_MAX_FAILS` 次后，
接口返回 `429` 并带 `Retry-After` 头：

```json
{ "detail": "登录尝试过于频繁，请 297 秒后再试" }
```

### 可信代理

只有来自 `NOTEBOX_TRUSTED_PROXIES`（默认 `127.0.0.1,::1`）的请求才采信
`X-Forwarded-For`。直连公网时伪造该头无效，限流与日志不会被绕过。

### 安全响应头

所有响应附带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、
`Referrer-Policy: no-referrer`、`Permissions-Policy`；`/api/` 下的响应额外带
`Cache-Control: no-store`。

---

## 环境变量一览

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `NOTEBOX_ADMIN_USER` | 空 | 管理员账号名。与密码同时配置时，启动时自动开户 |
| `NOTEBOX_ADMIN_PASSWORD` | 空 | 管理员密码。账号已存在则启动时重置密码 |
| `NOTEBOX_ADMIN_TOKEN` | 空 | 管理令牌，作为 `X-Admin-Token` 请求头使用 |
| `NOTEBOX_TOKEN_TTL` | `2592000` | 令牌有效期（秒），默认 30 天 |
| `NOTEBOX_SECRET` | 自动生成 | 令牌签名密钥，留空则写入数据库 |
| `NOTEBOX_CORS_ORIGINS` | `*` | 允许的跨域来源 |
| `NOTEBOX_DATA_DIR` | `/app/data` | SQLite 数据目录 |
| `NOTEBOX_PORT` | `8787` | 宿主机映射端口（仅 compose 使用） |
| `NOTEBOX_ENABLE_DOCS` | `0` | 置 1 开放 `/api/docs` 与 OpenAPI |
| `NOTEBOX_TRUSTED_PROXIES` | `127.0.0.1,::1` | 可采信 `X-Forwarded-For` 的来源 |
| `NOTEBOX_LOGIN_MAX_FAILS` | `10` | 窗口期内允许的登录失败次数 |
| `NOTEBOX_LOGIN_WINDOW` | `300` | 登录失败计数窗口（秒） |

完整说明见 [DEPLOY.md · 公网部署安全加固](DEPLOY.md#四公网部署安全加固)。

---

## 错误码

| 状态码 | 含义 |
| --- | --- |
| `400` | 参数缺失或格式错误（如密码过短） |
| `401` | 未登录 / 令牌无效或过期 |
| `403` | 无权限（如账号已存在仍尝试注册） |
| `404` | 笔记或附件不存在 |
| `409` | 用户名冲突 |
| `413` | 附件超过 32MB |
