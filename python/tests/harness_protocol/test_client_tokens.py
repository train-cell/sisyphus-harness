"""Token files for the Python kernel client: read only when owned by this user with mode 0600 (plan
H1)."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from harness_protocol.client import KernelError, Token, read_token
from tests.harness_protocol.client_support import make_home, prepare_tokens, remove_homes

SECRET_HEX = "ab" * 32


@pytest.fixture(autouse=True)
def _remove_homes() -> object:
    yield
    remove_homes()


def write_token(home: Path, name: str, text: str, mode: int = 0o600) -> Path:
    path = home / "run" / name
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    path.chmod(mode)
    return path


def test_reads_a_token_file_with_mode_0600_owned_by_this_user() -> None:
    home = make_home()
    prepare_tokens(home)
    token = read_token(home, "owner.token")
    assert len(token.reveal()) == 64


def test_refuses_a_token_file_with_mode_0644_and_names_the_mode() -> None:
    home = make_home()
    write_token(home, "owner.token", f"{SECRET_HEX}\n", mode=0o644)
    with pytest.raises(KernelError) as caught:
        read_token(home, "owner.token")
    assert caught.value.code == "ERR_TOKEN_FILE"
    assert caught.value.outcome == "not_sent"
    assert caught.value.details["mode"] == "0644"


def test_refuses_a_missing_token_file() -> None:
    home = make_home()
    with pytest.raises(KernelError) as caught:
        read_token(home, "owner.token")
    assert caught.value.code == "ERR_TOKEN_FILE"


def test_refuses_a_symlink_instead_of_following_it() -> None:
    home = make_home()
    target = write_token(home, "real.token", f"{SECRET_HEX}\n")
    link = home / "run" / "owner.token"
    link.symlink_to(target)
    with pytest.raises(KernelError) as caught:
        read_token(home, "owner.token")
    assert caught.value.code == "ERR_TOKEN_FILE"


def test_refuses_a_file_that_belongs_to_another_user() -> None:
    home = make_home()
    prepare_tokens(home)
    with pytest.raises(KernelError) as caught:
        read_token(home, "owner.token", owner_uid=os.getuid() + 1)
    assert caught.value.code == "ERR_TOKEN_FILE"
    assert "another user" in caught.value.message


def test_refuses_damaged_content_without_showing_it() -> None:
    home = make_home()
    write_token(home, "owner.token", "not-a-token-but-a-secret-looking-text\n")
    with pytest.raises(KernelError) as caught:
        read_token(home, "owner.token")
    assert caught.value.code == "ERR_TOKEN_FILE"
    assert "secret-looking" not in str(caught.value)


def test_a_token_never_shows_in_its_text_forms() -> None:
    token = Token(SECRET_HEX)
    assert repr(token) == "[token]"
    assert str(token) == "[token]"
    assert SECRET_HEX not in f"{token!r} {token!s}"
    assert not hasattr(token, "__dict__")


def test_a_token_must_be_64_lowercase_hex_characters() -> None:
    with pytest.raises(KernelError) as caught:
        Token("AB" * 32)
    assert caught.value.code == "ERR_TOKEN_FILE"
