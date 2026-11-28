"""Password hashing with bcrypt (salted, slow by design)."""
from __future__ import annotations

import base64
import functools
import hashlib

import bcrypt

BCRYPT_ROUNDS = 12


def _prehash(password: str) -> bytes:
    # bcrypt only reads the first 72 bytes; pre-hashing keeps long passphrases
    # fully significant and avoids the length limit.
    digest = hashlib.sha256(password.encode("utf-8")).digest()
    return base64.b64encode(digest)


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_prehash(password), bcrypt.gensalt(rounds=BCRYPT_ROUNDS)).decode("ascii")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(_prehash(password), password_hash.encode("ascii"))
    except (ValueError, TypeError):
        return False


@functools.cache
def dummy_hash() -> str:
    """Checked when the email is unknown, so a failed sign-in takes the same
    time whether or not the account exists."""
    return hash_password("aether-dummy-password-for-timing")
