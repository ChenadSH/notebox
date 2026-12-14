# 部署与运维手册

## 一、环境要求

| 组件 | 版本 |
| --- | --- |
| Docker Desktop / Docker Engine | 20.10+ |
| Docker Compose | V2（`docker compose`） |
| Chrome | 111+ |

不需要 Docker 时，服务端也可用 Python 3.10+ 直接运行。

---

## 二、标准安装

```bash
git clone <仓库地址> notebox
cd notebox
bash scripts/install.sh
```

脚本做的事：

1. 校验 docker / compose / 引擎状态
2. 生成 `.env`（含随机 `NOTEBOX_SECRET` 与 `NOTEBOX_ADMIN_TOKEN`）
3. `docker compose build` 构建镜像
4. `docker compose up -d` 启动
5. 轮询 `/api/health` 直到就绪（最多 120 秒）
6. 打印访问地址与扩展接入步骤

Windows 用户运行 `scripts\install.bat` 即可。

---

## 三、国内网络：镜像源加速

Docker Hub 在国内经常连不上（`EOF` / 超时），pip 也可能很慢。
在 `.env` 里改两行即可，无需改代码：

```bash
# .env
PYTHON_IMAGE=docker.m.daocloud.io/library/python:3.12-slim
PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
```

改完重新构建：

```bash
docker compose build --no-cache
docker compose up -d
```

也可以给 Docker 配全局镜像加速（`Settings → Docker Engine`）：

```json
{
  "registry-mirrors": ["https://docker.m.daocloud.io"]
}
```

---

## 四、局域网 / 公网部署

### 4.1 局域网

服务端默认监听容器内 `0.0.0.0:8787`，通过 compose 的端口映射暴露到宿主机。
让同一局域网的设备访问 `http://<宿主机内网IP>:8787`。

查内网 IP：

```bash
# Linux
hostname -I
# macOS
ipconfig getifaddr en0
# Windows
ipconfig
```

### 4.2 公网 + HTTPS（推荐）

服务端本身只提供 HTTP，请用 Nginx / Caddy 反向代理并配置证书：

```nginx
server {
    listen 443 ssl http2;
    server_name notes.example.com;

    ssl_certificate     /etc/letsencrypt/live/notes.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/notes.example.com/privkey.pem;

    client_max_body_size 40m;   # 需大于单附件上限 32MB

    location / {
        proxy_pass         http://127.0.0.1:8787;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```

Caddy 更省事：

```
notes.example.com {
    reverse_proxy 127.0.0.1:8787
    request_body { max_size 40MB }
}
```

### 4.3 云服务器

在云主机上装 Docker 后照常执行 `bash scripts/install.sh`。
安全组需放行 `8787`（或你的反代端口）。

---

## 五、数据与备份

所有服务端数据都在 `./data` 目录：

```
data/
├── notebox.db        # SQLite 主库（笔记 + 用户 + 附件）
├── notebox.db-wal
└── notebox.db-shm
```

**备份**（不停机）：

```bash
docker compose exec notebox python -c "
import sqlite3
src = sqlite3.connect('/app/data/notebox.db')
dst = sqlite3.connect('/app/data/backup.db')
src.backup(dst)
dst.close(); src.close()
print('backup ok')
"
cp data/backup.db backups/notebox-$(date +%F).db
```

**恢复**：停服务 → 用备份覆盖 `data/notebox.db` → 启动。

**扩展侧备份**：笔记库「更多 → 导出完整备份 (.nbx)」，自带图片。

---

## 六、升级

```bash
bash scripts/update.sh      # Linux / macOS / Git Bash
scripts\update.bat           # Windows
```

流程：备份数据库 → `git pull` → 重建镜像 → 重启 → 健康检查。
任一步失败会自动回滚到上一个提交并恢复数据库备份。

手动回滚：

```bash
git log --oneline -5
git checkout <commit>
docker compose up -d --build
```

---

## 七、多用户

默认第一个注册的账号即管理员。若需多用户：

1. 在 `.env` 设置 `NOTEBOX_ADMIN_TOKEN=<随机串>`
2. `docker compose up -d` 重建容器
3. 其他用户注册时，请求头带 `X-Admin-Token`：

```bash
curl -X POST http://127.0.0.1:8787/api/auth/register \
  -H "Content-Type: application/json" \
  -H "X-Admin-Token: <你的令牌>" \
  -d '{"username":"user2","password":"password123"}'
```

不同用户的数据完全隔离。

---

## 八、监控与日志

```bash
docker compose ps                    # 状态与健康检查
docker compose logs -f notebox       # 实时日志
docker stats notebox-server          # 资源占用
```

compose 已配置日志轮转：单文件 10MB，最多保留 3 个。

健康检查：容器内每 30 秒请求一次 `/api/health`。

---

## 九、常见问题

**容器起不来：端口被占用**
改 `.env` 的 `NOTEBOX_PORT`（如 9090），然后 `docker compose up -d`。

**改了 .env 不生效**
`.env` 里的变量在容器启动时注入，改完必须 `docker compose up -d` 重建。

**扩展连不上服务端**
- 确认 `http://<地址>/api/health` 在浏览器里能打开
- 服务端跨域默认放开（`NOTEBOX_CORS_ORIGINS=*`），反向代理时若覆盖了 CORS 头需放行 `chrome-extension://*`
- 扩展设置里地址要带 `http://` 前缀，末尾不要加斜杠

**同步很慢**
大图片会走二进制通道；把服务器放到与浏览器同机房，或减小图片体积。

**忘记密码**
服务端直接删库重建：`docker compose down && rm -rf data && bash scripts/install.sh`（会丢数据，请先备份）。

---

## 十、卸载

```bash
bash scripts/uninstall.sh            # 停容器，保留数据
bash scripts/uninstall.sh --purge    # 连数据一起删
```

扩展需在 `chrome://extensions` 中手动移除。
