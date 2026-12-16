# NoteBox · 灵感笔记盒

> 一个 Chrome 扩展 + 自建 Docker 服务端的个人笔记系统。
> 随手记录网页、图片、文字，支持 Markdown、标签分类、全文搜索，
> 导入导出格式齐全，并可通过自建服务器在多设备间同步。

![Chrome](https://img.shields.io/badge/Chrome-MV3-4285F4) ![Docker](https://img.shields.io/badge/Docker-ready-2496ED) ![License](https://img.shields.io/badge/license-MIT-green)

| 笔记库 | 快速记录弹窗 | 设置 |
| :---: | :---: | :---: |
| ![笔记库](docs/screenshots/notes-library.png) | ![弹窗](docs/screenshots/popup.png) | ![设置](docs/screenshots/options.png) |

| 弹窗同步后列表刷新 | 笔记预览（可直接选中复制） |
| :---: | :---: |
| ![弹窗同步](docs/screenshots/popup-sync.png) | ![预览](docs/screenshots/popup-preview.png) |

> 上图为扩展与 Docker 服务端完成同步后的真实界面（笔记与标签均来自服务端）。

---

## 目录结构

```
notebox/
├── extension/                # Chrome 扩展（Manifest V3）
│   ├── manifest.json
│   ├── background/            # Service Worker：右键菜单 / 快捷键 / 抓取网页
│   ├── common/                # 数据层、Markdown、ZIP 读写、同步、导入导出
│   ├── content/               # （预留）内容脚本
│   ├── popup/                 # 弹窗：快速记录
│   ├── notes/                 # 笔记库主界面
│   ├── options/               # 设置页：服务器 / 导入导出 / 数据管理
│   └── icons/
├── server/                    # FastAPI 服务端
│   ├── app/
│   │   ├── main.py            # 路由：鉴权 / 笔记 / 附件 / 同步 / 导入导出
│   │   ├── db.py              # SQLite 存储
│   │   └── auth.py            # PBKDF2 密码 + HMAC 令牌
│   ├── Dockerfile
│   └── requirements.txt
├── scripts/                   # 一键安装 / 更新 / 卸载脚本
│   ├── install.sh  install.bat
│   ├── update.sh   update.bat
│   ├── uninstall.sh
│   └── gen-icons.py
├── docker-compose.yml
├── docs/
│   ├── API.md                 # 接口文档
│   └── DEPLOY.md              # 部署与运维手册
└── .github/workflows/         # CI：语法校验 / 打包 / 镜像构建
```

---

## 一、快速开始（3 步）

### 1. 启动服务端（可选，但推荐）

```bash
git clone <本仓库地址> notebox
cd notebox
bash scripts/install.sh          # Windows 双击 scripts\install.bat
```

脚本会自动完成：检查 Docker → 生成 `.env`（含随机密钥）→ 构建镜像 → 启动容器 → 健康检查 → 打印访问地址。

| 项 | 默认值 |
| --- | --- |
| 服务地址 | `http://127.0.0.1:8787` |
| 接口文档 | `http://127.0.0.1:8787/api/docs` |
| 数据目录 | `./data`（SQLite，备份直接复制该目录） |

> **不想用 Docker？** 电脑上装了 Python 3.10+ 可直接跑：`pip install -r server/requirements.txt && bash scripts/dev.sh`

### 2. 加载扩展

1. 打开 `chrome://extensions`
2. 右上角开启 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择仓库里的 `extension/` 目录
4. 建议把扩展固定到工具栏

### 3. 开启同步（可选）

扩展图标 → 右上角 ⚙ **设置**：

- 填入服务器地址，例如 `http://127.0.0.1:8787`
- 点击 **注册新账号** 创建首个账号（后续用 **登录并保存令牌**）
- 回到笔记库点 **⟳ 同步**

不做任何配置也完全可用 —— 所有笔记先存在本地 IndexedDB，随时可导出备份。

---

## 二、功能一览

### 记录

| 方式 | 操作 |
| --- | --- |
| 文字 / Markdown | 弹窗输入框，或笔记库编辑区 |
| 网页 | 右键网页 →「保存整页为笔记」，或 `Ctrl+Shift+S` |
| 选中文字 | 右键选中内容 →「保存选中文字为笔记」 |
| 图片 | 右键图片 →「保存图片到笔记」 |
| 页面截图 | 弹窗 →「📷 截图」 |
| 剪贴板图片 | 弹窗输入框里 `Ctrl+V`，或笔记库编辑区直接粘贴 |
| 拖拽图片 | 拖进笔记库编辑区自动插入 |
| 链接 | 右键链接 →「保存链接为笔记」 |

网页保存会自动提取**标题、作者、发布时间、摘要、封面图与正文**（去广告、去导航、去评论区），正文以 Markdown 保留层级、列表、引用、代码块与表格。

### 弹窗预览与复制

弹窗里点任意一条笔记会**就地打开预览面板**，不用切到笔记库：

- 正文渲染成可读排版，图片附件直接内嵌显示
- 内容区**可直接鼠标选中 + `Ctrl+C` 复制**（也支持 `Ctrl+V` 粘贴到别处）
- 「复制内容」按钮 → 复制纯文本；「复制源码」→ 复制 Markdown 原文
- `Esc` 或点右上角 ✕ 关闭预览；「在笔记库打开」进入完整编辑
- 点「同步」后列表与计数会**立即刷新**，不用重开弹窗

### 组织

- **标签**：多标签，空格分隔
- **分类**：单分类，侧边栏归类
- **收藏**：⭐ 星标
- **搜索**：`Ctrl+K` 全文搜索标题 / 正文 / 标签 / 来源
- **排序**：按更新时间 / 创建时间 / 标题

### 导入导出

| 格式 | 导出 | 导入 | 说明 |
| --- | :---: | :---: | --- |
| `.nbx` | ✅ | ✅ | 完整备份，含图片（Base64），可跨设备迁移 |
| `.zip` | ✅ | ✅ | `notes/*.md` + `assets/*`，可直接用 Obsidian / Typora 打开 |
| `.md` | ✅ | ✅ | 单个 Markdown 文件 |
| `.csv` | ✅ | — | 表格（Excel / 飞书） |
| Chrome 书签 `.html` | — | ✅ | 一键导入全部书签为「链接」笔记 |

导出的 Markdown 保留元信息头，导入时可完整还原标题、来源、分类、标签：

```markdown
# 我的笔记

> 来源: https://example.com/article
> 分类: 设计
> 标签: 灵感, 待办
> 创建: 2026/1/1 10:00:00

正文内容……
```

### 同步

自建服务端 + 扩展内置同步：

- **冲突策略**：按 `updatedAt` 后写覆盖（Last-Write-Wins）
- **增量游标**：服务端分配单调序号，笔记与附件共用一个游标（不用时间戳，避免跨设备时钟偏差）
- **删除同步**：删除会以墓碑形式下发到其他设备
- **附件同步**：图片单独走二进制通道，按需下载；本地数据被清空后会自动全量拉回
- **离线优先**：断网时照常记录，联网后再点同步

> 同步链路已通过双设备真实浏览器验证：A 建笔记 → B 拉取 → A 删除 → B 同步后同样删除。

---

## 三、目录与命令速查

```bash
# 安装
bash scripts/install.sh                  # Linux / macOS / Git Bash
scripts\install.bat                       # Windows CMD

# 更新（自动备份 + 失败回滚）
bash scripts/update.sh
scripts\update.bat

# 卸载（保留数据）
bash scripts/uninstall.sh
bash scripts/uninstall.sh --purge        # 连数据一起删除

# 日常运维
docker compose ps
docker compose logs -f notebox
docker compose restart
docker compose down
```

---

## 四、配置项（.env）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `NOTEBOX_PORT` | `8787` | 对外端口 |
| `NOTEBOX_TOKEN_TTL` | `2592000` | 令牌有效期（秒），默认 30 天 |
| `NOTEBOX_CORS_ORIGINS` | `*` | 允许的跨域来源 |
| `NOTEBOX_SECRET` | 自动生成 | 令牌签名密钥，留空自动写入数据库 |
| `NOTEBOX_ADMIN_USER` | 空 | **管理员账号名**，与密码同时配置则启动时自动开户 |
| `NOTEBOX_ADMIN_PASSWORD` | 空 | **管理员密码**，账号已存在则启动时重置密码 |
| `NOTEBOX_ADMIN_TOKEN` | 空 | 管理令牌，作为 `X-Admin-Token` 请求头注册多用户 / 调管理接口 |
| `NOTEBOX_ENABLE_DOCS` | `0` | 接口文档 `/api/docs`。**默认关闭**，公网暴露会泄露全部接口结构 |
| `NOTEBOX_TRUSTED_PROXIES` | `127.0.0.1,::1` | 可采信 `X-Forwarded-For` 的来源，防止伪造 IP 绕过限流 |
| `NOTEBOX_LOGIN_MAX_FAILS` | `10` | 登录失败次数上限，超过则临时锁定（防暴力破解） |
| `NOTEBOX_LOGIN_WINDOW` | `300` | 登录失败计数窗口（秒） |
| `PYTHON_IMAGE` | `python:3.12-slim` | 基础镜像。国内网络建议改镜像源，如 `docker.m.daocloud.io/library/python:3.12-slim` |
| `PIP_INDEX_URL` | 空 | pip 源。国内可填 `https://pypi.tuna.tsinghua.edu.cn/simple` |

### 公网部署安全

默认就做了这些，不用额外配置：

- 接口文档与 OpenAPI 描述文件**默认 404**
- 登录失败限流（10 次 / 5 分钟 → 429 + `Retry-After`）
- 只采信可信代理的 `X-Forwarded-For`，伪造 IP 无效
- 安全响应头（nosniff / DENY / no-referrer）+ API 响应不缓存
- 健康检查不泄露用户数与笔记数

**你还需要自己做的**：加 HTTPS、用防火墙限制来源端口、把 `.env` 里的密码改强。
详见 [docs/DEPLOY.md · 公网部署安全加固](docs/DEPLOY.md#四公网部署安全加固)。

### 账号密码怎么配

**方式一：环境变量自动开户（推荐，容器化部署首选）**

```bash
# .env
NOTEBOX_ADMIN_USER=myadmin
NOTEBOX_ADMIN_PASSWORD=MyStrongPass123!
```

容器每次启动都会保证这个账号存在——不存在就创建，存在就**把密码重置**为环境变量里的值。
所以「忘记密码」不用进数据库：改 `.env` → `docker compose up -d` 就好了。

安装时也可以直接指定：

```bash
bash scripts/install.sh --admin-user myadmin --admin-password 'MyStrongPass123!'
```

**方式二：在扩展里注册**

设置页点「注册新账号」即可。系统里的**第一个账号自动成为管理员**。

> ⚠️ 注意：服务器地址能连通 ≠ 已登录。健康检查不需要鉴权，所以「测试连接」总是成功；
> 而同步需要登录后拿到的令牌。只保存地址不登录，同步会提示「尚未登录服务器」。

完整说明见 [docs/DEPLOY.md · 账号与密码配置](docs/DEPLOY.md#七账号与密码配置环境变量)。

---

## 五、安全说明

- 密码使用 **PBKDF2-HMAC-SHA256（20 万轮）** 加盐存储，服务端不保存明文
- 令牌为 **HMAC-SHA256 签名**，默认 30 天过期
- 所有业务接口强制 `Authorization: Bearer <token>` 校验，数据按用户隔离
- 附件大小上限 32MB，单文件存储于本地 SQLite，无外部依赖
- 建议部署在**内网**或通过 HTTPS 反向代理（见 `docs/DEPLOY.md`）对外暴露

---

## 六、开发

```bash
# 扩展：直接改 extension/ 下的文件，chrome://extensions 点「刷新」即可
# 图标重新生成
python scripts/gen-icons.py

# 后端本地热重载
bash scripts/dev.sh

# 打包扩展为 zip（可直接拖进 Chrome / 上传商店）
cd extension && zip -r ../notebox-extension.zip . -x "*.DS_Store"
```

CI（`.github/workflows/`）会在每次 push 时自动做：扩展 JS 语法校验 → 资源完整性校验 → 打包 zip → 构建 Docker 镜像。

---

## 七、常见问题

**Q：扩展能离线用吗？**
能。笔记全部存在浏览器 IndexedDB，服务器只是可选的同步与备份端。

**Q：换电脑怎么迁移？**
导出 `.nbx` 备份文件 → 新电脑导入即可，图片一并带走。

**Q：为什么 Chrome 官方版不能直接加载？**
可以。`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序即可。注意 Chrome 137+ 禁止用 `--load-extension` 命令行参数加载（仅影响自动化测试，不影响手动加载）。

**Q：数据存在哪？**
本地在浏览器 IndexedDB；服务端在 `./data/notebox.db`。两者都是纯文件，备份直接复制即可。

---

## 八、许可

MIT License，详见 [LICENSE](LICENSE)。
