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

响应：

```json
{
  "token": "eyJleHAi...",
  "expiresAt": 1799820555000,
  "username": "admin"
}
```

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
（Last-Write-Wins）。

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

响应：`{ "id": "...", "url": "/api/assets/xxx", "size": 12345 }`

### GET /api/assets/{id}

返回二进制内容，带正确的 `Content-Type`，私有缓存 1 年。

### DELETE /api/assets/{id}

删除附件。

---

## 同步

### GET /api/sync?since=<毫秒时间戳>

一次性拉取增量变更：

```json
{
  "serverTime": 1700000000000,
  "notes": [ /* 变更的笔记 */ ],
  "deletedIds": ["已被删除的笔记 id"],
  "assets": [ /* 附件元信息（不含二进制） */ ]
}
```

客户端流程：

1. 本地 `updatedAt > lastSyncAt` 的笔记 → `POST /api/notes`
2. 本地未上传的附件 → `POST /api/assets`
3. `GET /api/sync?since=lastSyncAt` 拉取服务端变更
4. 对 `assets` 元信息中本地缺失的 → `GET /api/assets/{id}` 下载二进制
5. 记录返回的 `serverTime` 作为新的 `lastSyncAt`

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
{ "status": "ok", "name": "NoteBox Server", "version": "1.0.0", "users": 1, "notes": 42, "serverTime": 1700000000000 }
```

### GET /

返回一个服务状态页，便于用浏览器确认部署是否成功。

### DELETE /api/admin/notes

清空当前用户的全部笔记与附件，需 `X-Admin-Token` 请求头。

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
