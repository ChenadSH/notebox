"""SQLite 存储层"""

import os
import sqlite3
import threading
import time
import secrets

DATA_DIR = os.environ.get("NOTEBOX_DATA_DIR", "/app/data")
DB_PATH = os.path.join(DATA_DIR, "notebox.db")

_local = threading.local()
_write_lock = threading.RLock()
write_lock = _write_lock  # 对外公开的写锁别名


def ensure_dir() -> None:
    os.makedirs(DATA_DIR, exist_ok=True)


def get_conn() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        ensure_dir()
        conn = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA foreign_keys=ON")
        _local.conn = conn
    return conn


def init_db() -> None:
    ensure_dir()
    conn = get_conn()
    with _write_lock:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id          TEXT PRIMARY KEY,
                username    TEXT UNIQUE NOT NULL,
                salt        TEXT NOT NULL,
                pwd_hash    TEXT NOT NULL,
                is_admin    INTEGER NOT NULL DEFAULT 0,
                created_at  INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS notes (
                id            TEXT PRIMARY KEY,
                user_id       TEXT NOT NULL,
                title         TEXT NOT NULL DEFAULT '',
                type          TEXT NOT NULL DEFAULT 'text',
                content       TEXT NOT NULL DEFAULT '',
                url           TEXT NOT NULL DEFAULT '',
                folder        TEXT NOT NULL DEFAULT '',
                tags          TEXT NOT NULL DEFAULT '[]',
                starred       INTEGER NOT NULL DEFAULT 0,
                cover_asset_id TEXT NOT NULL DEFAULT '',
                created_at    INTEGER NOT NULL,
                updated_at    INTEGER NOT NULL,
                deleted       INTEGER NOT NULL DEFAULT 0,
                rev           TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_notes_user ON notes(user_id, updated_at);
            CREATE INDEX IF NOT EXISTS idx_notes_deleted ON notes(user_id, deleted);

            CREATE TABLE IF NOT EXISTS assets (
                id          TEXT PRIMARY KEY,
                user_id     TEXT NOT NULL,
                note_id     TEXT NOT NULL DEFAULT '',
                name        TEXT NOT NULL DEFAULT '',
                mime        TEXT NOT NULL DEFAULT 'application/octet-stream',
                size        INTEGER NOT NULL DEFAULT 0,
                data        BLOB,
                created_at  INTEGER NOT NULL,
                updated_at  INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_assets_user ON assets(user_id, note_id);

            CREATE TABLE IF NOT EXISTS meta (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )
        conn.commit()


def meta_get(key: str, default: str = "") -> str:
    row = get_conn().execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def meta_set(key: str, value: str) -> None:
    conn = get_conn()
    with _write_lock:
        conn.execute(
            "INSERT INTO meta(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
        conn.commit()


def get_or_create_secret() -> str:
    secret = meta_get("secret_key")
    if not secret:
        secret = secrets.token_hex(32)
        meta_set("secret_key", secret)
    return secret


def row_to_note(row: sqlite3.Row) -> dict:
    import json

    try:
        tags = json.loads(row["tags"] or "[]")
    except Exception:
        tags = []
    return {
        "id": row["id"],
        "type": row["type"],
        "title": row["title"],
        "content": row["content"],
        "url": row["url"],
        "folder": row["folder"],
        "tags": tags,
        "starred": bool(row["starred"]),
        "coverAssetId": row["cover_asset_id"],
        "assets": [],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "deleted": bool(row["deleted"]),
        "rev": row["rev"],
    }


def row_to_asset_meta(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "noteId": row["note_id"],
        "name": row["name"],
        "mime": row["mime"],
        "size": row["size"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def now_ms() -> int:
    return int(time.time() * 1000)
