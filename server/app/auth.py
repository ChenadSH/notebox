"""鉴权：PBKDF2 密码哈希 + HMAC 签名令牌"""

import base64
import hashlib
import hmac
import json
import os
import secrets
import time

PBKDF2_ROUNDS = 200_000


def hash_password(password: str, salt: str | None = None) -> tuple[str, str]:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ROUNDS)
    return salt, digest.hex()


def verify_password(password: str, salt: str, expected_hash: str) -> bool:
    _, digest = hash_password(password, salt)
    return hmac.compare_digest(digest, expected_hash)


def _b64u(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64u_decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def make_token(user_id: str, secret: str, ttl_seconds: int = 60 * 60 * 24 * 30) -> tuple[str, int]:
    expires_at = int(time.time()) + ttl_seconds
    payload = {"sub": user_id, "exp": expires_at, "iat": int(time.time())}
    body = _b64u(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    sig = _b64u(hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
    return f"{body}.{sig}", expires_at


def verify_token(token: str, secret: str) -> dict | None:
    if not token or "." not in token:
        return None
    body, sig = token.rsplit(".", 1)
    expected = _b64u(hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        payload = json.loads(_b64u_decode(body))
    except Exception:
        return None
    if int(payload.get("exp", 0)) < int(time.time()):
        return None
    return payload


def admin_token() -> str:
    return os.environ.get("NOTEBOX_ADMIN_TOKEN", "").strip()


def admin_username() -> str:
    """环境变量配置的管理员账号名（空表示不启用自动开户）"""
    return os.environ.get("NOTEBOX_ADMIN_USER", "").strip()


def admin_password() -> str:
    """环境变量配置的管理员密码（空表示不启用自动开户）"""
    return os.environ.get("NOTEBOX_ADMIN_PASSWORD", "")


def validate_credentials(username: str, password: str) -> str:
    """校验账号密码格式，返回空串表示合法，否则返回错误说明"""
    if len(username) < 3:
        return "用户名至少 3 个字符"
    if len(password) < 6:
        return "密码至少 6 位"
    if len(username) > 64:
        return "用户名过长"
    if len(password) > 256:
        return "密码过长"
    return ""


def is_admin_request(header_value: str | None) -> bool:
    token = admin_token()
    if not token or not header_value:
        return False
    return hmac.compare_digest(header_value.strip(), token)
