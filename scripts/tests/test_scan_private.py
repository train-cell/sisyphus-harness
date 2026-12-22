"""The scanner finds planted secrets and personal data, and stays quiet on examples."""

import subprocess
from pathlib import Path

import pytest
import scan_private

REPO = Path(__file__).resolve().parents[2]
POLICY = scan_private.Policy.load(REPO / "policy" / "private-scan.toml")
NOBODY = scan_private.OwnerWords({})


def rules(text: str, owner: scan_private.OwnerWords = NOBODY) -> set[str]:
    return {item.rule for item in scan_private.scan_text("file.txt", text, POLICY, owner)}


PLANTED = {
    "private-key": "-----BEGIN OPENSSH " + "PRIVATE KEY-----",
    "aws-access-key": "AKIA" + "ABCDEFGHIJKLMNOP",
    "github-token": "ghp_" + "a1B2c3D4" * 5,
    "anthropic-key": "sk-ant-" + "api03-Abcdefghij0123456789",
    "openai-key": "sk-proj-" + "Abcdefghij0123456789Abcdefghij0123",
    "google-api-key": "AIza" + "SyA1234567890abcdefghijklmnopqrstuv",
    "slack-token": "xoxb-" + "123456789012-abcdefghijkl",
    "json-web-token": "eyJhbGciOiJIUzI1" + ".eyJzdWIiOiIxMjM0NTY3" + ".SflKxwRJSMeKKF2QT4",
    "basic-auth-url": "https://admin:" + "hunter2secret@db.example.com/x",
    "assigned-secret": 'api_key = "' + "Zk39xQ1mLp8Vt5Rw2Yb7" + '"',
}


@pytest.mark.parametrize("rule", sorted(PLANTED))
def test_planted_secret_is_found(rule: str) -> None:
    assert rule in rules(f"before\n{PLANTED[rule]}\nafter")


@pytest.mark.parametrize(
    "path", ["/Users/" + "maria.k/notes", "/home/" + "giorgos/x", "C:\\Users\\" + "Nikos\\x"]
)
def test_personal_path_is_found(path: str) -> None:
    assert rules(f"see {path}") == {"home-path"}


def test_mail_and_phone_are_found() -> None:
    assert rules("write to maria" + "@gmail" + ".com") == {"email"}
    assert rules("call +30 694" + " 123 4567") == {"phone"}


@pytest.mark.parametrize(
    "text",
    [
        "/Users/example/project and /home/user/x",
        "write to someone@example.com or build@localhost",
        "call +1 555 555 0100",
        'token = "${TOKEN}" and api_key = "your-key-goes-here-please"',
        "https://example.com:8443/path and packageManager: pnpm@12.14.0",
        "sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'",
        "Ένα απλό κείμενο με τόνους, χωρίς προσωπικά στοιχεία.",
    ],
)
def test_harmless_text_is_quiet(text: str) -> None:
    assert rules(text) == set()


@pytest.mark.parametrize(
    "text", ["Για τον Γιώργος Δοκιμάκης", "ΓΙΩΡΓΟΣ ΔΟΚΙΜΑΚΗΣ", "γιωργοσ δοκιμακησ"]
)
def test_owner_name_is_found_in_every_greek_spelling(text: str) -> None:
    owner = scan_private.OwnerWords({scan_private.fold("Γιώργος Δοκιμάκης"): "full name"})
    found = scan_private.scan_text("a.md", text, POLICY, owner)
    assert [item.rule for item in found] == ["owner-data"]
    assert "Δοκιμάκης" not in found[0].render()


def test_owner_word_inside_a_longer_word_is_quiet() -> None:
    owner = scan_private.OwnerWords({"marios": "login name"})
    assert rules("marioseum", owner) == set()
    assert rules("made by marios.", owner) == {"owner-data"}


def test_finding_does_not_repeat_the_secret() -> None:
    secret = PLANTED["github-token"]
    found = scan_private.scan_text("a.txt", secret, POLICY, NOBODY)
    assert secret not in found[0].render()


def test_private_plan_and_env_file_are_refused(sandbox_repo: Path) -> None:
    (sandbox_repo / "PLAN.local.md").write_text("x", encoding="utf-8")
    (sandbox_repo / ".env").write_text("x", encoding="utf-8")
    (sandbox_repo / ".env.example").write_text("x", encoding="utf-8")
    names = ["PLAN.local.md", ".env", ".env.example"]
    found = scan_private.scan_files(sandbox_repo, names, POLICY, NOBODY)
    assert [item.path for item in found if item.rule == "private-file"] == ["PLAN.local.md", ".env"]


def test_link_out_of_the_repository_is_refused(sandbox_repo: Path, tmp_path: Path) -> None:
    (sandbox_repo / "link").symlink_to(tmp_path)
    found = scan_private.scan_files(sandbox_repo, ["link"], POLICY, NOBODY)
    assert [item.rule for item in found] == ["outside-link"]


def test_exception_without_reason_stops_the_scan(tmp_path: Path) -> None:
    policy = tmp_path / "policy.toml"
    policy.write_text('[[allow]]\nrule = "email"\npath = "**"\n', encoding="utf-8")
    assert scan_private.main(["--policy", str(policy), "--root", str(REPO), "README.md"]) == 2


def test_staged_secret_blocks_a_commit(sandbox_repo: Path) -> None:
    (sandbox_repo / "key.txt").write_text(PLANTED["github-token"], encoding="utf-8")
    subprocess.run(["git", "-C", str(sandbox_repo), "add", "key.txt"], check=True)
    assert scan_private.main(["--root", str(sandbox_repo), "--staged"]) == 1
