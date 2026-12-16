"""NoteBox 服务端：笔记同步 + 附件存储 + 导入导出"""

from __future__ import annotations

import base64
import json
import os
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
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
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS or ["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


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
    users = db.get_conn().execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
    notes = db.get_conn().execute("SELECT COUNT(*) AS c FROM notes WHERE deleted = 0").fetchone()["c"]
    return {
        "status": "ok",
        "name": APP_NAME,
        "version": APP_VERSION,
        "users": users,
        "notes": notes,
        "serverTime": db.now_ms(),
    }


@app.get("/", response_class=HTMLResponse)
def index() -> str:
    info = health()
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>{APP_NAME}</title>
<style>body{{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f7f8fa;color:#1f2328;
display:flex;align-items:center;justify-content:center;height:100vh;margin:0}}
.box{{background:#fff;border:1px solid #e6e8eb;border-radius:14px;padding:32px 40px;max-width:520px}}
h1{{margin:0 0 6px;font-size:20px}}p{{color:#6b7280;font-size:13.5px;margin:6px 0}}
code{{background:#eef3ff;color:#3b6ef6;padding:2px 7px;border-radius:5px;font-size:12.5px}}</style></head>
<body><div class="box"><h1>{APP_NAME} v{APP_VERSION}</h1>
<p>服务运行正常 ✅ &nbsp;用户 {info['users']} · 笔记 {info['notes']}</p>
<p>在 Chrome 扩展「设置」中填入本站地址即可同步；接口文档：<code>/api/docs</code></p>
</div></body></html>"""


# ---------------------------------------------------------------- 鉴权接口


@app.post("/api/auth/register")
def register(payload: dict, x_admin_token: str = Header(default="")) -> dict:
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
def login(payload: dict) -> dict:
    username = str(payload.get("username", "")).strip()
    password = str(payload.get("password", ""))
    row = db.get_conn().execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if not row or not verify_password(password, row["salt"], row["pwd_hash"]):
        raise HTTPException(status_code=401, detail="用户名或密码错误")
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
