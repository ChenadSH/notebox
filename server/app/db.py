"""SQLite 存储层"""

import os
import secrets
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
        try:
            conn = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
        except sqlite3.OperationalError as exc:
            # 最常见原因：宿主机 bind mount 的数据目录属主是 root，
            # 而容器内以非 root 用户运行 → 没有写权限
            raise sqlite3.OperationalError(
                f"无法打开数据库 {DB_PATH}：{exc}。"
                f"请检查数据目录 {DATA_DIR} 是否存在且当前用户可写"
                f"（容器场景请用 entrypoint 修正属主，或改用 docker volume）"
            ) from exc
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
                rev           TEXT NOT NULL DEFAULT '',
                seq           INTEGER NOT NULL DEFAULT 0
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
                updated_at  INTEGER NOT NULL,
                seq         INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_assets_user ON assets(user_id, note_id);

            CREATE TABLE IF NOT EXISTS meta (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )
        conn.commit()

        # 兼容旧库：为已有表补齐 seq 列（必须先于 seq 索引创建）
        for table, ddl in (
            ("notes", "seq INTEGER NOT NULL DEFAULT 0"),
            ("assets", "seq INTEGER NOT NULL DEFAULT 0"),
        ):
            cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
            if "seq" not in cols:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {ddl}")
                conn.commit()

        conn.execute("CREATE INDEX IF NOT EXISTS idx_notes_seq ON notes(user_id, seq)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_assets_seq ON assets(user_id, seq)")
        conn.commit()

        # 回填：旧数据按更新时间先后分配共享序号，保证也能被增量拉到
        user_ids = [r["id"] for r in conn.execute("SELECT id FROM users")]
        for uid in user_ids:
            for table in ("notes", "assets"):
                rows = conn.execute(
                    f"SELECT id FROM {table} WHERE user_id = ? AND seq = 0 "
                    f"ORDER BY updated_at ASC, created_at ASC",
                    (uid,),
                ).fetchall()
                for row in rows:
                    seq = next_seq(uid, table)
                    conn.execute(f"UPDATE {table} SET seq = ? WHERE id = ?", (seq, row["id"]))
        conn.commit()


def next_seq(user_id: str, table: str = "notes") -> int:
    """为用户分配单调递增的同步序号。

    笔记与附件共用同一个计数器，客户端才能用单一游标增量拉取两者；
    序号属于服务端时钟域，与客户端的 updatedAt 无关。
    """
    conn = get_conn()
    key = f"seq:{user_id}"
    with _write_lock:
        row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        current = int(row["value"]) if row else 0
        maxrow = conn.execute(
            f"SELECT COALESCE(MAX(seq), 0) AS m FROM {table} WHERE user_id = ?", (user_id,)
        ).fetchone()
        current = max(current, int(maxrow["m"])) + 1
        conn.execute(
            "INSERT INTO meta(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, str(current)),
        )
        conn.commit()
    return current


def meta_get(key: str, default: str = "") -> str:
    row = get_conn().execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def upsert_user(username: str, salt: str, pwd_hash: str, is_admin: int = 1) -> str:
    """创建或更新账号。

    - 账号不存在 → 创建
    - 账号已存在 → 更新密码与管理员标记

    这样环境变量里的账号密码始终是「唯一真相」：
    改 .env 里的密码再重启容器，就能重置密码，无需手动进数据库。
    """
    conn = get_conn()
    with _write_lock:
        row = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if row:
            conn.execute(
                "UPDATE users SET salt = ?, pwd_hash = ?, is_admin = ? WHERE id = ?",
                (salt, pwd_hash, is_admin, row["id"]),
            )
            conn.commit()
            return row["id"]
        user_id = secrets.token_hex(12)
        conn.execute(
            "INSERT INTO users(id, username, salt, pwd_hash, is_admin, created_at) VALUES(?,?,?,?,?,?)",
            (user_id, username, salt, pwd_hash, is_admin, now_ms()),
        )
        conn.commit()
        return user_id


def get_user(username: str) -> sqlite3.Row | None:
    return get_conn().execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()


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
