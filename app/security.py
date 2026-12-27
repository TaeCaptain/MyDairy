"""Password hashing (stdlib hashlib.scrypt) and JWT utilities."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt

from app.config import get_settings

SCRYPT_N = 32768
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32
SCRYPT_MAXMEM = 64 * 1024 * 1024  # 64 MiB (128 * R * N = 32 MiB + OpenSSL overhead)


def hash_password(password: str) -> str:
    """Hash a plaintext password using stdlib hashlib.scrypt with a random 16-byte salt."""
    salt = secrets.token_bytes(16)
    derived_key = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        maxmem=SCRYPT_MAXMEM,
        dklen=SCRYPT_DKLEN,
    )
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${derived_key.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored scrypt hash in constant time."""
    try:
        algorithm, n_str, r_str, p_str, salt_hex, dk_hex = stored_hash.split("$")
        if algorithm != "scrypt":
            return False
        n = int(n_str)
        r = int(r_str)
        p = int(p_str)
        salt = bytes.fromhex(salt_hex)
        expected_dk = bytes.fromhex(dk_hex)
    except (ValueError, TypeError):
        return False

    try:
        derived_key = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=n,
            r=r,
            p=p,
            maxmem=max(SCRYPT_MAXMEM, 128 * r * n * 2),
            dklen=len(expected_dk),
        )
    except ValueError:
        return False

    return hmac.compare_digest(derived_key, expected_dk)


# Precomputed dummy hash used during login when an email does not exist,
# equalizing password-verification timing to mitigate account enumeration.
DUMMY_PASSWORD_HASH: str = hash_password("mygym-dummy-timing-equalization-password")


def create_access_token(user_id: str, expires_delta: timedelta | None = None) -> str:
    """Sign a JWT access token for the given user ID."""
    settings = get_settings()
    now = datetime.now(UTC)
    expire = now + (expires_delta or timedelta(minutes=settings.JWT_EXPIRE_MINUTES))
    payload: dict[str, Any] = {
        "sub": user_id,
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    return jwt.encode(payload, settings.resolved_jwt_secret, algorithm=settings.JWT_ALGORITHM)


def decode_access_token(token: str) -> str | None:
    """Decode and validate a JWT access token, returning the subject user_id or None."""
    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            settings.resolved_jwt_secret,
            algorithms=[settings.JWT_ALGORITHM],
            options={"require": ["sub", "exp", "iat"]},
        )
    except jwt.PyJWTError:
        return None

    if payload.get("type") != "access":
        return None
    sub = payload.get("sub")
    if not isinstance(sub, str) or not sub.strip():
        return None
    return sub
