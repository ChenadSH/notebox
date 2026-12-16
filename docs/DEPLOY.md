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

Docker Hub 与 PyPI 在国内经常连不上（`EOF` / 超时 / 龟速），两个都要处理。

### 3.1 pip 源（构建失败最常见的原因）

**安装脚本会自动探测**：跑 `install.sh` 时会实测 pypi.org / 清华 / 阿里的下载耗时，
自动把最快的一个写进 `.env`，国内机器通常会直接选到清华源。

如果你跳过了安装脚本、或想手动指定，改 `.env`：

```bash
# .env
PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
```

然后重新构建：

```bash
docker compose build --no-cache && docker compose up -d
```

> **构建已经失败过一次？** 最快的修法就是加上面这一行再重建。
> Dockerfile 本身也带兜底：会依次尝试「指定源 → 清华 → 官方 → 阿里」，
> 任意一个成功即可，不会因为某个源抽风就整个构建失败。

### 3.2 Docker 基础镜像

```bash
# .env
PYTHON_IMAGE=docker.m.daocloud.io/library/python:3.12-slim
```

也可以给 Docker 配全局镜像加速（`Settings → Docker Engine`）：

```json
{
  "registry-mirrors": ["https://docker.m.daocloud.io"]
}
```

### 3.3 慢网也能撑住的参数

Dockerfile 已内置超时与重试，无需额外配置：

| 参数 | 默认 | 作用 |
| --- | --- | --- |
| `PIP_DEFAULT_TIMEOUT` | `60` | 单次下载超时（秒） |
| `PIP_RETRIES` | `5` | 下载失败重试次数 |

网特别慢时可以在 `.env` 里调大：

```bash
PIP_DEFAULT_TIMEOUT=120
```

---

## 四、公网部署安全加固

> 公网暴露的同步服务，以下几项**默认已开启**，无需配置。

### 4.1 已经默认关掉的东西

| 项目 | 默认 | 说明 |
| --- | --- | --- |
| `/api/docs`（Swagger UI） | **404** | 公网可直接拉到全部接口结构，扫描器的最爱 |
| `/api/openapi.json` | **404** | 同上，机器可读的接口清单 |
| `/api/redoc` | **404** | 同上 |
| `/api/health` 的用户数/笔记数 | **不返回** | 属于信息泄露，统计改到需鉴权的 `/api/stats` |
| 首页的用户数/笔记数 | **不显示** | 同上 |

需要临时打开接口文档排查问题时：

```bash
# .env
NOTEBOX_ENABLE_DOCS=1
docker compose up -d
```

排查完记得改回 `0` 再重启。

### 4.2 已经默认做好的防护

| 防护 | 默认值 | 作用 |
| --- | --- | --- |
| 登录失败限流 | 10 次 / 300 秒 | 同一 IP 连错 10 次锁定 5 分钟，返回 429 + `Retry-After` |
| 可信代理白名单 | `127.0.0.1,::1` | **只有**来自可信代理的 `X-Forwarded-For` 才被采信 |
| 安全响应头 | 固定 | `X-Content-Type-Options`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy` |
| API 响应不缓存 | 固定 | `Cache-Control: no-store` |
| 密码存储 | PBKDF2 20 万轮 | 加盐哈希，数据库无明文 |

> **为什么可信代理白名单这么重要**：
> 如果服务端直接暴露公网，任何人都能伪造 `X-Forwarded-For` 来伪装来源 IP，
> 登录限流、审计日志会全部失效。所以本项目**刻意没有**启用 uvicorn 的
> `--forwarded-allow-ips *`，改为在应用侧按白名单判断。

### 4.3 你还需要自己做的三件事

**① 加 HTTPS**（最重要）

HTTP 下密码是明文传输的，公网必须上 TLS。用 nginx 反代 + Let's Encrypt：

```nginx
server {
    listen 443 ssl http2;
    server_name note.example.com;
    ssl_certificate     /etc/letsencrypt/live/note.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/note.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

反代在**本机**时不用改 `NOTEBOX_TRUSTED_PROXIES`（默认就信 127.0.0.1）。
反代在**别的机器**上时，把它加进去：

```bash
NOTEBOX_TRUSTED_PROXIES=127.0.0.1,::1,192.168.1.10
```

**② 只监听内网或用防火墙限制来源**

```bash
# ufw 示例：只允许自己的 IP
ufw allow from 203.0.113.5 to any port 8787
ufw deny 8787
```

**③ 关闭端口的公网直连，改用反代**

反代配置好后，把 8787 端口从公网放行规则里去掉，只留 443。

### 4.4 安全检查清单

- [ ] `.env` 里 `NOTEBOX_ENABLE_DOCS=0`
- [ ] `.env` 里 `NOTEBOX_ADMIN_PASSWORD` 已改成强密码（不是示例值）
- [ ] 已配置 HTTPS，扩展里填的是 `https://` 地址
- [ ] 8787 端口不再对公网开放
- [ ] `NOTEBOX_TRUSTED_PROXIES` 与实际反代位置匹配
- [ ] `data/` 目录权限为 700，且不在 Git 仓库里

---

## 五、局域网 / 公网部署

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

## 六、数据与备份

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

## 七、升级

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

## 八、账号与密码配置（环境变量）

服务端有两种方式开通账号：**环境变量自动开户**（推荐，适合容器化部署）
和**扩展里自助注册**（适合临时或多人场景）。两者可以共存。

### 7.1 环境变量自动开户

在 `.env` 里填两个变量，容器每次启动都会保证这个账号存在：

```bash
# .env
NOTEBOX_ADMIN_USER=myadmin
NOTEBOX_ADMIN_PASSWORD=MyStrongPass123!
```

规则与行为：

| 情况 | 服务端行为 |
| --- | --- |
| 两个变量都填，账号不存在 | **自动创建**该账号，并标记为管理员 |
| 两个变量都填，账号已存在 | **重置密码**为环境变量里的值（并保持管理员标记） |
| 只填其中一个 | 忽略，并在启动日志里提示「需要同时配置」 |
| 两个都不填 | 不自动开户，走扩展里的注册入口 |
| 用户名 < 3 字符 / 密码 < 6 位 | 忽略该配置并打印警告，服务照常启动 |

**「改 .env 重启 = 重置密码」** 是这个功能最实用的地方 —— 忘记密码时不用进数据库：

```bash
# 1. 改 .env 里的 NOTEBOX_ADMIN_PASSWORD
# 2. 生效
docker compose up -d
```

启动日志会明确告诉你发生了什么：

```
[notebox] 环境变量管理员账号「myadmin」账号已创建（管理员）
[notebox] 环境变量管理员账号「myadmin」密码已重置（管理员）
```

### 7.2 一键安装时直接指定

```bash
bash scripts/install.sh --admin-user myadmin --admin-password 'MyStrongPass123!'
# Windows
scripts\install.bat --admin-user myadmin --admin-password MyStrongPass123!
```

只给 `--admin-user` 不给密码时，安装脚本会**生成一个随机密码**并在安装结束时打印一次
（只显示这一次，请立刻保存）。参数也会写进 `.env`，之后随时可改。

### 7.3 三种变量的区别

| 变量 | 作用 | 谁来填 | 泄露后果 |
| --- | --- | --- | --- |
| `NOTEBOX_ADMIN_USER` | 管理员账号名 | 部署者 | 低 |
| `NOTEBOX_ADMIN_PASSWORD` | 管理员密码 | 部署者 | **高**，等于管理员权限 |
| `NOTEBOX_ADMIN_TOKEN` | 管理接口令牌（`X-Admin-Token` 头） | 部署者 | **高**，可注册任意账号、删数据 |

`NOTEBOX_ADMIN_PASSWORD` 决定「谁能登录」，`NOTEBOX_ADMIN_TOKEN` 决定「谁能注册新账号 / 调管理接口」。
两者独立：前者只影响这一个账号，后者是一把万能钥匙。

### 7.4 密码建议

- 最低 6 位，**强烈建议 12 位以上**，并且不要与其他服务复用
- 服务端用 PBKDF2-HMAC-SHA256（20 万轮）加盐存储，数据库里没有明文
- 令牌有效期由 `NOTEBOX_TOKEN_TTL` 控制（默认 30 天），过期后重新登录即可
- `.env` 已被 `.gitignore` 排除，**不要提交到 Git**

### 7.5 其他用户怎么开通

管理员在扩展设置页登录后，可以直接让对方在扩展里「注册新账号」——但这需要把
`NOTEBOX_ADMIN_TOKEN` 告诉对方，且需要对方手动带上请求头。批量开通更推荐用命令：

```bash
curl -X POST http://127.0.0.1:8899/api/auth/register \
  -H "Content-Type: application/json" \
  -H "X-Admin-Token: $NOTEBOX_ADMIN_TOKEN" \
  -d '{"username":"user2","password":"user2pass123"}'
```

不同用户的数据完全隔离（笔记、附件按 user_id 分区）。

### 7.6 排查

| 现象 | 原因 |
| --- | --- |
| 扩展提示「尚未登录服务器」 | 只保存了地址，没点「登录并保存令牌」 |
| 登录提示「用户名或密码错误」 | 密码与 `.env` 不一致，或容器没重启加载新 `.env` |
| 注册提示「账号已存在，请直接登录」 | 已有账号了，走登录而不是注册；或需要管理员令牌 |
| 服务起不来且日志报 `NameError` | 旧镜像未重建，执行 `docker compose build --no-cache && docker compose up -d` |

---

## 九、多用户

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

## 十、监控与日志

```bash
docker compose ps                    # 状态与健康检查
docker compose logs -f notebox       # 实时日志
docker stats notebox-server          # 资源占用
```

compose 已配置日志轮转：单文件 10MB，最多保留 3 个。

健康检查：容器内每 30 秒请求一次 `/api/health`。

---

## 十一、常见问题

### 11.1 `sqlite3.OperationalError: unable to open database file`

**症状**：容器反复重启，日志里是这句 SQLite 报错。

**原因**：容器内应用以非 root 用户 `notebox`（uid 10001）运行，
而宿主机 bind mount 进来的 `./data` 目录属主是 root → 写不进去。
（Windows / macOS 的 Docker Desktop 不强制 Unix 属主，所以**只在 Linux 服务器上出现**。）

**三种解法，任选其一**：

```bash
# ① 最快：修正宿主机目录属主（需要 root）
cd /www/wwwroot/notebox
chown -R 10001:10001 data
docker compose up -d

# ② 用本项目自带的 entrypoint 自动修正（推荐，v1.0.1 起内置）
#    容器以 root 启动 → 修正数据目录属主 → 降权到 notebox 运行
docker compose build --no-cache && docker compose up -d

# ③ 改用 docker volume，彻底绕开宿主机权限问题
docker volume create notebox_data
# 然后把 docker-compose.yml 里的
#   volumes: ["./data:/app/data"]
# 改成
#   volumes: ["notebox_data:/app/data"]
# 备份改用：docker run --rm -v notebox_data:/d -v $(pwd):/backup alpine tar czf /backup/data.tar.gz -C /d .
```

新版本的日志会明确告诉你发生了什么：

```
[notebox] 警告：notebox 用户对 /app/data 没有写权限，数据库将无法打开。
```

### 11.2 构建时 pip 超时

见 [三、国内网络](#三国内网络镜像源加速)。

### 11.3 端口被占用

```
端口 8787 已被容器「xxx」占用。请修改 .env 里的 NOTEBOX_PORT 后重试
```

本项目自己的容器占用不会报错（会自动替换）；被别的项目占用才需要改端口。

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

## 十二、卸载

```bash
bash scripts/uninstall.sh            # 停容器，保留数据
bash scripts/uninstall.sh --purge    # 连数据一起删
```

扩展需在 `chrome://extensions` 中手动移除。
