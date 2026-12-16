"""NoteBox 服务端：笔记同步 + 附件存储 + 导入导出"""

from __future__ import annotations

import base64
import json
import os
import secrets
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response

from . import db
from .auth import (
    admin_password,
    admin_token,
    admin_username,
    hash_password,
    is_admin_request,
    make_token,
    validate_credentials,
    verify_password,
    verify_token,
)

APP_VERSION = "1.0.0"
APP_NAME = "NoteBox Server"

DATA_DIR = os.environ.get("NOTEBOX_DATA_DIR", "/app/data")
TOKEN_TTL = int(os.environ.get("NOTEBOX_TOKEN_TTL", str(60 * 60 * 24 * 30)))
CORS_ORIGINS = [
    o.strip() for o in os.environ.get("NOTEBOX_CORS_ORIGINS", "*").split(",") if o.strip()
]

# 接口文档默认关闭：公网暴露时 /api/docs 会把全部接口结构公开给扫描器。
# 需要排查问题时在 .env 里设 NOTEBOX_ENABLE_DOCS=1 再重启即可。
ENABLE_DOCS = os.environ.get("NOTEBOX_ENABLE_DOCS", "").strip().lower() in (
    "1",
    "true",
    "yes",
    "on",
)

# 可信反向代理来源：只有来自这些地址的请求才采信 X-Forwarded-For。
# 默认只信本机（nginx/docker 同机反代），避免任何人伪造 XFF 绕过限流。
TRUSTED_PROXIES = {
    ip.strip()
    for ip in os.environ.get("NOTEBOX_TRUSTED_PROXIES", "127.0.0.1,::1").split(",")
    if ip.strip()
}

# 鉴权接口失败次数限制（防暴力破解）
LOGIN_MAX_FAILS = int(os.environ.get("NOTEBOX_LOGIN_MAX_FAILS", "10"))
LOGIN_WINDOW = int(os.environ.get("NOTEBOX_LOGIN_WINDOW", "300"))

SECRET = ""


def provision_env_account() -> None:
    """按环境变量开通 / 重置管理员账号。

    NOTEBOX_ADMIN_USER + NOTEBOX_ADMIN_PASSWORD 构成一对：
    - 两者都填 → 启动时确保该账号存在；已存在则把密码重置为环境变量里的值
      （改 .env 再重启 = 一条命令重置密码，不用进数据库）
    - 只填一个 → 忽略并提示，避免留下半配置状态
    """
    username = admin_username()
    password = admin_password()
    if not username and not password:
        return
    if not username or not password:
        print(
            "[notebox] 提示：NOTEBOX_ADMIN_USER 与 NOTEBOX_ADMIN_PASSWORD 需要同时配置，已忽略",
            flush=True,
        )
        return

    problem = validate_credentials(username, password)
    if problem:
        print(f"[notebox] 警告：环境变量账号配置无效（{problem}），已忽略", flush=True)
        return

    existed = db.get_user(username) is not None
    salt, pwd_hash = hash_password(password)
    db.upsert_user(username, salt, pwd_hash, is_admin=1)
    action = "密码已重置" if existed else "账号已创建"
    print(f"[notebox] 环境变量管理员账号「{username}」{action}（管理员）", flush=True)
    if len(password) < 10:
        print("[notebox] 提示：管理员密码短于 10 位，建议加强", flush=True)


@asynccontextmanager
async def lifespan(_: FastAPI):
    global SECRET
    db.init_db()
    SECRET = os.environ.get("NOTEBOX_SECRET") or db.get_or_create_secret()
    provision_env_account()
    users = db.get_conn().execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
    print(f"[notebox] 数据目录: {DATA_DIR}")
    print(f"[notebox] 已注册用户: {users}")
    if users == 0:
        print("[notebox] 尚无账号：可在扩展「设置 → 注册新账号」创建首个账号，或调用 POST /api/auth/register")
        print("[notebox] 也可在 .env 里配置 NOTEBOX_ADMIN_USER / NOTEBOX_ADMIN_PASSWORD 由服务端自动开户")
    if admin_token():
        print("[notebox] 已启用管理员令牌（X-Admin-Token），可用于注册多用户与调用管理接口")
    yield


app = FastAPI(
    title=APP_NAME,
    version=APP_VERSION,
    # 默认不暴露接口文档与 OpenAPI 描述文件
    docs_url="/api/docs" if ENABLE_DOCS else None,
    redoc_url="/api/redoc" if ENABLE_DOCS else None,
    openapi_url="/api/openapi.json" if ENABLE_DOCS else None,
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS or ["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------- 安全加固


@app.middleware("http")
async def security_headers(request: Request, call_next):
    """加安全响应头，并禁止 API 响应被缓存。"""
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    response.headers["X-XSS-Protection"] = "0"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def client_ip(request: Request) -> str:
    """解析真实客户端 IP。

    只有当直连来源是可信代理时才采信 X-Forwarded-For；
    否则直接用 TCP 对端地址 —— 否则任何人都能伪造 XFF 绕过限流。
    """
    peer = request.client.host if request.client else "unknown"
    if peer in TRUSTED_PROXIES:
        xff = request.headers.get("x-forwarded-for", "")
        if xff:
            # 取最右侧一项：可信代理会追加自己的对端地址
            return xff.split(",")[-1].strip() or peer
    return peer


class RateLimiter:
    """按 key 记录失败次数的滑动窗口限流器。"""

    def __init__(self, limit: int, window: int):
        self.limit = limit
        self.window = window
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _prune(self, key: str, now: float) -> list[float]:
        ts = self._hits.setdefault(key, [])
        cutoff = now - self.window
        while ts and ts[0] < cutoff:
            ts.pop(0)
        return ts

    def blocked(self, key: str) -> int:
        """返回还需等待的秒数；0 表示未封禁。"""
        now = time.time()
        with self._lock:
            ts = self._prune(key, now)
            if len(ts) < self.limit:
                return 0
            return max(1, int(self.window - (now - ts[0])))

    def fail(self, key: str) -> None:
        now = time.time()
        with self._lock:
            self._prune(key, now).append(now)

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)


auth_limiter = RateLimiter(LOGIN_MAX_FAILS, LOGIN_WINDOW)


# ---------------------------------------------------------------- 依赖


def current_user(authorization: str = Header(default="")) -> dict:
    token = ""
    if authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
    if not token:
        raise HTTPException(status_code=401, detail="缺少令牌，请先登录")
    payload = verify_token(token, SECRET)
    if not payload:
        raise HTTPException(status_code=401, detail="令牌无效或已过期，请重新登录")
    row = db.get_conn().execute("SELECT * FROM users WHERE id = ?", (payload["sub"],)).fetchone()
    if not row:
        raise HTTPException(status_code=401, detail="账号不存在")
    return {"id": row["id"], "username": row["username"], "is_admin": bool(row["is_admin"])}


def require_admin(x_admin_token: str = Header(default="")) -> None:
    if not is_admin_request(x_admin_token):
        raise HTTPException(status_code=403, detail="需要管理员令牌")


# ---------------------------------------------------------------- 基础


@app.get("/api/health")
def health() -> dict:
    """公开的健康检查。

    刻意不返回用户数 / 笔记数 —— 公网部署时这些属于信息泄露，
    需要统计请用需要鉴权的 /api/stats。
    """
    return {
        "status": "ok",
        "name": APP_NAME,
        "version": APP_VERSION,
        "serverTime": db.now_ms(),
    }


@app.get("/api/stats")
def stats(user: dict = Depends(current_user)) -> dict:
    """统计信息，需要登录。"""
    users = db.get_conn().execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
    notes = db.get_conn().execute("SELECT COUNT(*) AS c FROM notes WHERE deleted = 0").fetchone()["c"]
    assets = db.get_conn().execute("SELECT COUNT(*) AS c FROM assets").fetchone()["c"]
    return {"users": users, "notes": notes, "assets": assets}


@app.get("/", response_class=HTMLResponse)
def index() -> str:
    docs_link = (
        f'<p>接口文档：<code>/api/docs</code></p>' if ENABLE_DOCS else ""
    )
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>{APP_NAME}</title>
<meta name="robots" content="noindex,nofollow">
<style>body{{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f7f8fa;color:#1f2328;
display:flex;align-items:center;justify-content:center;height:100vh;margin:0}}
.box{{background:#fff;border:1px solid #e6e8eb;border-radius:14px;padding:32px 40px;max-width:520px}}
h1{{margin:0 0 6px;font-size:20px}}p{{color:#6b7280;font-size:13.5px;margin:6px 0}}
code{{background:#eef3ff;color:#3b6ef6;padding:2px 7px;border-radius:5px;font-size:12.5px}}</style></head>
<body><div class="box"><h1>{APP_NAME} v{APP_VERSION}</h1>
<p>服务运行正常 ✅</p>
<p>在 Chrome 扩展「设置」中填入本站地址即可同步。</p>
{docs_link}
</div></body></html>"""


# ---------------------------------------------------------------- 鉴权接口


@app.post("/api/auth/register")
def register(payload: dict, request: Request, x_admin_token: str = Header(default="")) -> dict:
    username = str(payload.get("username", "")).strip()
    password = str(payload.get("password", ""))
    problem = validate_credentials(username, password)
    if problem:
        raise HTTPException(status_code=400, detail=problem)

    conn = db.get_conn()
    count = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
    if count > 0 and not is_admin_request(x_admin_token):
        raise HTTPException(status_code=403, detail="账号已存在，请直接登录（多用户请联系管理员）")

    salt, pwd_hash = hash_password(password)
    user_id = secrets.token_hex(16)
    is_admin = 1 if count == 0 else 0
    with db._write_lock:
        try:
            conn.execute(
                "INSERT INTO users(id, username, salt, pwd_hash, is_admin, created_at) VALUES(?,?,?,?,?,?)",
                (user_id, username, salt, pwd_hash, is_admin, db.now_ms()),
            )
            conn.commit()
        except sqlite3.IntegrityError as exc:  # pragma: no cover
            raise HTTPException(status_code=409, detail="用户名已存在") from exc

    token, expires_at = make_token(user_id, SECRET, TOKEN_TTL)
    return {"token": token, "expiresAt": expires_at * 1000, "username": username, "isAdmin": bool(is_admin)}


@app.post("/api/auth/login")
def login(payload: dict, request: Request) -> dict:
    username = str(payload.get("username", "")).strip()
    password = str(payload.get("password", ""))

    # 防暴力破解：同一 IP 连续失败达到阈值后暂时锁定
    ip = client_ip(request)
    key = f"login:{ip}"
    wait = auth_limiter.blocked(key)
    if wait:
        raise HTTPException(
            status_code=429,
            detail=f"登录尝试过于频繁，请 {wait} 秒后再试",
            headers={"Retry-After": str(wait)},
        )

    row = db.get_conn().execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if not row or not verify_password(password, row["salt"], row["pwd_hash"]):
        auth_limiter.fail(key)
        raise HTTPException(status_code=401, detail="用户名或密码错误")

    auth_limiter.reset(key)
    token, expires_at = make_token(row["id"], SECRET, TOKEN_TTL)
    return {"token": token, "expiresAt": expires_at * 1000, "username": row["username"]}


@app.get("/api/auth/me")
def me(user: dict = Depends(current_user)) -> dict:
    return {"id": user["id"], "username": user["username"], "isAdmin": user["is_admin"]}


@app.post("/api/auth/password")
def change_password(payload: dict, user: dict = Depends(current_user)) -> dict:
    old = str(payload.get("oldPassword", ""))
    new = str(payload.get("newPassword", ""))
    if len(new) < 6:
        raise HTTPException(status_code=400, detail="新密码至少 6 位")
    row = db.get_conn().execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    if not verify_password(old, row["salt"], row["pwd_hash"]):
        raise HTTPException(status_code=401, detail="原密码错误")
    salt, pwd_hash = hash_password(new)
    conn = db.get_conn()
    with db._write_lock:
        conn.execute("UPDATE users SET salt = ?, pwd_hash = ? WHERE id = ?", (salt, pwd_hash, user["id"]))
        conn.commit()
    return {"ok": True}


# ---------------------------------------------------------------- 笔记


def _note_assets(user_id: str, note_ids: list[str]) -> dict[str, list[dict]]:
    result: dict[str, list[dict]] = {}
    if not note_ids:
        return result
    conn = db.get_conn()
    for chunk_start in range(0, len(note_ids), 400):
        chunk = note_ids[chunk_start : chunk_start + 400]
        placeholders = ",".join("?" * len(chunk))
        rows = conn.execute(
            f"SELECT * FROM assets WHERE user_id = ? AND note_id IN ({placeholders}) ORDER BY created_at",
            [user_id, *chunk],
        ).fetchall()
        for row in rows:
            result.setdefault(row["note_id"], []).append(db.row_to_asset_meta(row))
    return result


@app.get("/api/notes")
def list_notes(
    since: int = 0,
    limit: int = 1000,
    include_deleted: bool = False,
    user: dict = Depends(current_user),
) -> dict:
    conn = db.get_conn()
    sql = "SELECT * FROM notes WHERE user_id = ? AND updated_at >= ?"
    params: list[Any] = [user["id"], since]
    if not include_deleted:
        sql += " AND deleted = 0"
    sql += " ORDER BY updated_at DESC LIMIT ?"
    params.append(min(limit, 5000))
    rows = conn.execute(sql, params).fetchall()

    notes = [db.row_to_note(r) for r in rows]
    assets_map = _note_assets(user["id"], [n["id"] for n in notes])
    for n in notes:
        n["assets"] = assets_map.get(n["id"], [])
    return {"notes": notes, "serverTime": db.now_ms()}


@app.get("/api/notes/{note_id}")
def get_note(note_id: str, user: dict = Depends(current_user)) -> dict:
    row = db.get_conn().execute(
        "SELECT * FROM notes WHERE id = ? AND user_id = ?", (note_id, user["id"])
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="笔记不存在")
    note = db.row_to_note(row)
    note["assets"] = _note_assets(user["id"], [note_id]).get(note_id, [])
    return note


@app.post("/api/notes")
def upsert_note(payload: dict, user: dict = Depends(current_user)) -> dict:
    note_id = str(payload.get("id") or "").strip()
    if not note_id:
        raise HTTPException(status_code=400, detail="缺少笔记 id")
    updated_at = int(payload.get("updatedAt") or db.now_ms())
    created_at = int(payload.get("createdAt") or updated_at)
    tags = payload.get("tags") or []
    if not isinstance(tags, list):
        tags = []
    rev = secrets.token_hex(6)
    seq = db.next_seq(user["id"], "notes")
    conn = db.get_conn()
    with db._write_lock:
        conn.execute(
            """
            INSERT INTO notes(id, user_id, title, type, content, url, folder, tags, starred,
                              cover_asset_id, created_at, updated_at, deleted, rev, seq)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                type = excluded.type,
                content = excluded.content,
                url = excluded.url,
                folder = excluded.folder,
                tags = excluded.tags,
                starred = excluded.starred,
                cover_asset_id = excluded.cover_asset_id,
                updated_at = excluded.updated_at,
                deleted = excluded.deleted,
                rev = excluded.rev,
                seq = excluded.seq
            WHERE notes.user_id = excluded.user_id
              AND excluded.updated_at >= notes.updated_at
            """,
            (
                note_id,
                user["id"],
                str(payload.get("title", "")),
                str(payload.get("type", "text")),
                str(payload.get("content", "")),
                str(payload.get("url", "")),
                str(payload.get("folder", "")),
                json.dumps(tags, ensure_ascii=False),
                1 if payload.get("starred") else 0,
                str(payload.get("coverAssetId", "")),
                created_at,
                updated_at,
                1 if payload.get("deleted") else 0,
                rev,
                seq,
            ),
        )
        conn.commit()
    return {"ok": True, "id": note_id, "rev": rev, "seq": seq, "serverTime": db.now_ms()}


@app.delete("/api/notes/{note_id}")
def delete_note(note_id: str, user: dict = Depends(current_user)) -> dict:
    conn = db.get_conn()
    seq = db.next_seq(user["id"], "notes")
    with db._write_lock:
        conn.execute(
            "UPDATE notes SET deleted = 1, updated_at = ?, seq = ? WHERE id = ? AND user_id = ?",
            (db.now_ms(), seq, note_id, user["id"]),
        )
        conn.commit()
    return {"ok": True, "deleted": note_id, "seq": seq}


# ---------------------------------------------------------------- 附件


@app.post("/api/assets")
async def upload_asset(
    file: UploadFile = File(...),
    noteId: str = Form(default=""),
    name: str = Form(default=""),
    assetId: str = Form(default=""),
    user: dict = Depends(current_user),
) -> dict:
    data = await file.read()
    if len(data) > 32 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="单个附件不能超过 32MB")
    asset_id = (assetId or "").strip() or secrets.token_hex(12)
    mime = file.content_type or "application/octet-stream"
    ts = db.now_ms()
    seq = db.next_seq(user["id"], "assets")
    conn = db.get_conn()
    with db._write_lock:
        conn.execute(
            """
            INSERT INTO assets(id, user_id, note_id, name, mime, size, data, created_at, updated_at, seq)
            VALUES(?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                note_id = excluded.note_id,
                name = excluded.name,
                mime = excluded.mime,
                size = excluded.size,
                data = excluded.data,
                updated_at = excluded.updated_at,
                seq = excluded.seq
            WHERE assets.user_id = excluded.user_id
            """,
            (
                asset_id,
                user["id"],
                noteId,
                name or file.filename or "asset",
                mime,
                len(data),
                data,
                ts,
                ts,
                seq,
            ),
        )
        conn.commit()
    return {"id": asset_id, "url": f"/api/assets/{asset_id}", "size": len(data), "seq": seq}


@app.get("/api/assets/{asset_id}")
def download_asset(asset_id: str, user: dict = Depends(current_user)):
    row = db.get_conn().execute(
        "SELECT * FROM assets WHERE id = ? AND user_id = ?", (asset_id, user["id"])
    ).fetchone()
    if not row or row["data"] is None:
        raise HTTPException(status_code=404, detail="附件不存在")
    return Response(
        content=bytes(row["data"]),
        media_type=row["mime"],
        headers={"Cache-Control": "private, max-age=31536000"},
    )


@app.delete("/api/assets/{asset_id}")
def delete_asset(asset_id: str, user: dict = Depends(current_user)) -> dict:
    conn = db.get_conn()
    with db._write_lock:
        conn.execute("DELETE FROM assets WHERE id = ? AND user_id = ?", (asset_id, user["id"]))
        conn.commit()
    return {"ok": True}


# ---------------------------------------------------------------- 同步


@app.get("/api/sync")
def sync(since: int = 0, cursor: int = 0, user: dict = Depends(current_user)) -> dict:
    """增量同步。

    游标使用服务端分配的单调序号 seq（而非时间戳）：
    客户端的 updatedAt 属于客户端时钟域，与服务端时间不同源，
    用时间戳做增量条件会导致笔记永远早于游标而无法拉回。
    """
    after = max(cursor, since)
    conn = db.get_conn()

    rows = conn.execute(
        "SELECT * FROM notes WHERE user_id = ? AND seq > ? ORDER BY seq ASC",
        (user["id"], after),
    ).fetchall()

    notes = []
    deleted_ids = []
    max_seq = after
    for row in rows:
        max_seq = max(max_seq, int(row["seq"]))
        if row["deleted"]:
            deleted_ids.append(row["id"])
            continue
        note = db.row_to_note(row)
        notes.append(note)

    asset_rows = conn.execute(
        "SELECT * FROM assets WHERE user_id = ? AND seq > ? ORDER BY seq ASC",
        (user["id"], after),
    ).fetchall()
    assets = []
    for r in asset_rows:
        max_seq = max(max_seq, int(r["seq"]))
        assets.append(db.row_to_asset_meta(r))

    assets_map = _note_assets(user["id"], [n["id"] for n in notes])
    for n in notes:
        n["assets"] = assets_map.get(n["id"], [])

    return {
        "serverTime": db.now_ms(),
        "cursor": max_seq,
        "notes": notes,
        "deletedIds": deleted_ids,
        "assets": assets,
    }


# ---------------------------------------------------------------- 导入导出


@app.get("/api/export")
def export_all(user: dict = Depends(current_user)) -> dict:
    conn = db.get_conn()
    notes = [
        db.row_to_note(r)
        for r in conn.execute(
            "SELECT * FROM notes WHERE user_id = ? AND deleted = 0", (user["id"],)
        ).fetchall()
    ]
    assets_map = _note_assets(user["id"], [n["id"] for n in notes])
    for n in notes:
        n["assets"] = assets_map.get(n["id"], [])

    asset_rows = conn.execute(
        "SELECT * FROM assets WHERE user_id = ?", (user["id"],)
    ).fetchall()
    assets = []
    for row in asset_rows:
        item = db.row_to_asset_meta(row)
        if row["data"] is not None:
            item["data"] = base64.b64encode(bytes(row["data"])).decode("ascii")
        assets.append(item)

    return {
        "format": "notebox-backup",
        "version": 1,
        "exportedAt": db.now_ms(),
        "notes": notes,
        "assets": assets,
    }


@app.post("/api/import")
def import_all(payload: dict, user: dict = Depends(current_user)) -> dict:
    notes = payload.get("notes") or []
    assets = payload.get("assets") or []
    conn = db.get_conn()
    imported_notes = 0
    imported_assets = 0

    with db._write_lock:
        for raw in notes:
            note_id = str(raw.get("id") or "").strip()
            if not note_id:
                continue
            updated_at = int(raw.get("updatedAt") or db.now_ms())
            tags = raw.get("tags") if isinstance(raw.get("tags"), list) else []
            seq = db.next_seq(user["id"], "notes")
            conn.execute(
                """
                INSERT INTO notes(id, user_id, title, type, content, url, folder, tags, starred,
                                  cover_asset_id, created_at, updated_at, deleted, rev, seq)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title, type = excluded.type, content = excluded.content,
                    url = excluded.url, folder = excluded.folder, tags = excluded.tags,
                    starred = excluded.starred, cover_asset_id = excluded.cover_asset_id,
                    updated_at = excluded.updated_at, deleted = excluded.deleted, rev = excluded.rev,
                    seq = excluded.seq
                WHERE notes.user_id = excluded.user_id AND excluded.updated_at >= notes.updated_at
                """,
                (
                    note_id,
                    user["id"],
                    str(raw.get("title", "")),
                    str(raw.get("type", "text")),
                    str(raw.get("content", "")),
                    str(raw.get("url", "")),
                    str(raw.get("folder", "")),
                    json.dumps(tags, ensure_ascii=False),
                    1 if raw.get("starred") else 0,
                    str(raw.get("coverAssetId", "")),
                    int(raw.get("createdAt") or updated_at),
                    updated_at,
                    1 if raw.get("deleted") else 0,
                    secrets.token_hex(6),
                    seq,
                ),
            )
            imported_notes += 1

        for raw in assets:
            asset_id = str(raw.get("id") or "").strip()
            if not asset_id:
                continue
            data_b64 = raw.get("data") or ""
            data = base64.b64decode(data_b64) if data_b64 else None
            conn.execute(
                """
                INSERT INTO assets(id, user_id, note_id, name, mime, size, data, created_at, updated_at)
                VALUES(?,?,?,?,?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET
                    note_id = excluded.note_id, name = excluded.name, mime = excluded.mime,
                    size = excluded.size, data = COALESCE(excluded.data, assets.data),
                    updated_at = excluded.updated_at
                WHERE assets.user_id = excluded.user_id
                """,
                (
                    asset_id,
                    user["id"],
                    str(raw.get("noteId", "")),
                    str(raw.get("name", "")),
                    str(raw.get("mime", "application/octet-stream")),
                    int(raw.get("size") or 0),
                    data,
                    int(raw.get("createdAt") or db.now_ms()),
                    db.now_ms(),
                ),
            )
            imported_assets += 1

        conn.commit()

    return {"ok": True, "notes": imported_notes, "assets": imported_assets}


@app.delete("/api/admin/notes")
def admin_clear_notes(user: dict = Depends(current_user), _admin=Depends(require_admin)) -> dict:
    conn = db.get_conn()
    with db._write_lock:
        conn.execute("DELETE FROM notes WHERE user_id = ?", (user["id"],))
        conn.execute("DELETE FROM assets WHERE user_id = ?", (user["id"],))
        conn.commit()
    return {"ok": True}


if __name__ == "__main__":  # pragma: no cover
    import uvicorn

    uvicorn.run("app.main:app", host="0.0.0.0", port=int(os.environ.get("NOTEBOX_PORT", "8787")))
