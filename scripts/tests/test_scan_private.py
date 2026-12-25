"""The scanner finds planted secrets and personal data, and stays quiet on examples."""

import subprocess
import time
from pathlib import Path

import pytest
import scan_private
from harness_dev.repo import git

REPO = Path(__file__).resolve().parents[2]
POLICY = scan_private.Policy.load(REPO / "policy" / "private-scan.toml")
NOBODY = scan_private.OwnerWords({})


def rules(text: str, owner: scan_private.OwnerWords = NOBODY) -> set[str]:
    return {item.rule for item in scan_private.scan_text("file.txt", text, POLICY, owner)}


RANDOM = "Zk39xQ1mLp8Vt5" + "Rw2Yb7"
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
    "assigned-secret": 'api_key = "' + RANDOM + '"',
    "telegram-token": "110201543:" + "AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw1",
    "slack-webhook": "https://hooks.slack.com/services/" + "T0ABCDEFG/B0ABCDEFG/" + RANDOM,
    "bearer-token": "Authorization: Bearer " + RANDOM,
    "age-key": "AGE-SECRET-KEY-1" + "QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L" * 2,
    "google-client-secret": "GOCSPX-" + "a1B2c3D4e5F6g7H8i9J0kLmN",
}


@pytest.mark.parametrize(
    "line",
    [
        f"API_KEY={RANDOM}",
        f"export SERVICE_TOKEN={RANDOM}",
        f"  api_key: {RANDOM}",
        f'token = "{RANDOM}"',
        f'"refresh_token": "{RANDOM}",',
        f"const secretKey = '{RANDOM}';",
        f'api_key: str = "{RANDOM}"',
        f"password => '{RANDOM}'",
        "redis://:" + "hunter2secret@db/0",
    ],
)
def test_a_secret_is_found_in_every_notation(line: str) -> None:
    assert rules(line) & {"assigned-secret", "basic-auth-url"}


@pytest.mark.parametrize("rule", sorted(PLANTED))
def test_planted_secret_is_found(rule: str) -> None:
    assert rule in rules(f"before\n{PLANTED[rule]}\nafter")


@pytest.mark.parametrize(
    "path",
    [
        "/Users/" + "maria.k/notes",
        "/home/" + "giorgos/x",
        "C:\\Users\\" + "Nikos\\x",
        "/Users/" + "γιώργος/έγγραφα",
        "\\/Users\\/" + "giorgos\\/x",
        "-Users-" + "giorgos-work-project",
        "file:///Users/" + "giorgos/x",
    ],
)
def test_personal_path_is_found(path: str) -> None:
    assert rules(f"see {path}") == {"home-path"}


@pytest.mark.parametrize(
    "mail",
    [
        "maria" + "@gmail" + ".com",
        "μαρία" + "@gmail" + ".com",
        "maria" + "@εταιρεία" + ".gr",
        "mailto:maria" + "%40gmail" + ".com",
    ],
)
def test_mail_is_found(mail: str) -> None:
    assert rules(f"write to {mail}.") == {"email"}


@pytest.mark.parametrize(
    "phone",
    [
        "+30 694" + " 123 4567",
        "+30 694" + " 123 4567.",
        "+30 (694)" + " 123-4567",
        "+1 (212)" + " 736-5000",
        "+30694" + "1234567",
        "0030 694" + " 123 4567",
        "694" + " 123 4567",
        "694" + "1234567",
        "6941" + " 234567",
        "210" + " 123 4567",
        "30694" + "1234567@s.whatsapp.net",
    ],
)
def test_phone_is_found(phone: str) -> None:
    assert rules(f"call {phone}") == {"phone"}


@pytest.mark.parametrize(
    "text",
    [
        "/Users/example/project and /home/user/x",
        "write to someone@example.com or build@localhost",
        "call +1 555 555 0100 or +1 (555) 555-0100 or +30 690 000 0000.",
        "15555550100@s.whatsapp.net and 120363000000000000@g.us",
        "git clone git@github.com:example/project.git",
        "icon@2x.png vite@8.4.5-beta.rc @types/node@26.6.12",
        "2147483647 1734912000 1734912000123 0.6941234567 a6941234567",
        "server 69.100.200.30 and build 2024-12-23",
        "/Users/$NAME/x /home/<you>/x /Users/.../x /Users/* -Users-example-project",
        "token = next_token_from_stream_2 and token = tokens[index]",
        "tokenizer = 'cl100k_base' and max_tokens: 200000",
        "api_key_sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'",
        "Authorization: Bearer <token>",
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


@pytest.mark.parametrize("name", ["Γιώργος Δοκιμάκης", "Giorgos Dokimakis"])
@pytest.mark.parametrize(
    "text",
    [
        "Δοκιμάκης Γιώργος",
        "γράμμα του Δοκιμάκη",
        "κύριε Δοκιμάκη,",
        "Dokimakis, Giorgos",
        "by GIORGOS DOKIMAKIS",
        "giorgos_dokimakis",
    ],
)
def test_owner_name_is_found_turned_inflected_and_in_both_alphabets(name: str, text: str) -> None:
    assert rules(text, scan_private.OwnerWords({name: "full name"})) == {"owner-data"}


def test_a_first_name_alone_is_quiet() -> None:
    owner = scan_private.OwnerWords({"Grace Dokimaki": "full name"})
    assert rules("a grace period of ten seconds", owner) == set()


@pytest.mark.parametrize("text", ["test-user", "test_user", "TEST.USER", "x_test_user_y"])
def test_login_name_is_found_with_other_separators(text: str) -> None:
    assert rules(text, scan_private.OwnerWords({"test_user": "login name"})) == {"owner-data"}


def test_words_that_name_no_person_are_not_used(monkeypatch: pytest.MonkeyPatch) -> None:
    """Some computers are called localhost. The scan must stay usable there."""
    # stands in: another computer, whose names name nobody.
    monkeypatch.setattr("socket.gethostname", lambda: "localhost")
    monkeypatch.setattr("getpass.getuser", lambda: "example")
    monkeypatch.setattr("pathlib.Path.home", lambda: Path("/home/runner"))
    monkeypatch.setattr("subprocess.run", lambda *a, **k: subprocess.CompletedProcess(a, 1, "", ""))
    assert scan_private.OwnerWords.from_machine(POLICY.placeholder_users).words == {}


@pytest.mark.parametrize("encoding", ["utf-16", "utf-16-le", "utf-16-be", "utf-8-sig"])
def test_a_secret_is_found_in_every_encoding(tmp_path: Path, encoding: str) -> None:
    (tmp_path / "a.txt").write_bytes(f"x\n{PLANTED['github-token']}\n".encode(encoding))
    found = scan_private.scan_files(tmp_path, ["a.txt"], POLICY, NOBODY)
    assert [item.rule for item in found] == ["github-token"]


def test_a_nul_byte_hides_nothing(tmp_path: Path) -> None:
    text = "\0first\nwrite to maria" + "@gmail" + ".com\n"
    (tmp_path / "a.txt").write_text(text, encoding="utf-8")
    found = scan_private.scan_files(tmp_path, ["a.txt"], POLICY, NOBODY)
    assert [(item.rule, item.line) for item in found] == [("email", 2)]


def test_a_program_file_is_searched_for_secrets_and_paths_only(tmp_path: Path) -> None:
    noise = bytes(range(256)) * 20
    path = ("/Users/" + "giorgos/x.rs").encode()
    (tmp_path / "a.wasm").write_bytes(noise + PLANTED["github-token"].encode() + noise + path)
    (tmp_path / "b.wasm").write_bytes(noise + b"maria" + b"@gmail" + b".com" + noise)
    found = scan_private.scan_files(tmp_path, ["a.wasm", "b.wasm"], POLICY, NOBODY)
    assert {(item.path, item.rule) for item in found} == {
        ("a.wasm", "github-token"),
        ("a.wasm", "home-path"),
    }


@pytest.mark.parametrize("name", ["id_ed25519", "x/.netrc", "a/cert.p12", ".envrc", "A.LOCAL.md"])
def test_files_that_usually_hold_keys_are_refused(tmp_path: Path, name: str) -> None:
    target = tmp_path / name
    target.parent.mkdir(exist_ok=True)
    target.write_text("x", encoding="utf-8")
    found = scan_private.scan_files(tmp_path, [name], POLICY, NOBODY)
    assert [item.rule for item in found] == ["private-file"]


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


@pytest.mark.parametrize("piece", ["a-", "a1", "1234567890 ", "token secret ", " ", "+1 2 3 "])
def test_one_very_long_line_does_not_block_the_scan(piece: str) -> None:
    text = piece * (300_000 // len(piece))
    started = time.monotonic()
    scan_private.scan_text("bundle.js", text, POLICY, NOBODY)
    assert time.monotonic() - started < 5


def test_a_scan_without_files_is_not_a_pass(tmp_path: Path) -> None:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    policy = str(REPO / "policy" / "private-scan.toml")
    assert scan_private.main(["--root", str(tmp_path), "--policy", policy]) == 2


def test_a_committed_repository_inside_this_one_is_refused(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """git stores only its commit, so nobody here has read its files."""
    assert scan_private.main(["--root", str(sandbox_repo)]) == 0
    inner = sandbox_repo / "python/inner"
    inner.mkdir()
    (inner / "a.txt").write_text(PLANTED["github-token"], encoding="utf-8")
    git(inner, "init", "-q")
    for root in (inner, sandbox_repo):
        git(root, "add", "-A")
        author = ["-c", "user.name=a", "-c", "user.email=a@localhost"]
        git(root, *author, "commit", "-q", "-m", "x")
    capsys.readouterr()
    assert scan_private.main(["--root", str(sandbox_repo)]) == 2
    assert "python/inner is a submodule" in capsys.readouterr().err


@pytest.mark.parametrize("kind", ["repository", "empty repository", "worktree"])
def test_an_uncommitted_repository_inside_this_one_is_refused(
    sandbox_repo: Path, kind: str, capsys: pytest.CaptureFixture[str]
) -> None:
    """git names only its folder and none of its files, so a clean answer would be untrue."""
    inner = sandbox_repo / "python/μέσα"
    if kind == "worktree":
        git(sandbox_repo, "worktree", "add", "-q", "--detach", str(inner))
    else:
        inner.mkdir()
        git(inner, "init", "-q")
    (inner / "a.txt").write_text(PLANTED["github-token"], encoding="utf-8")
    if kind == "repository":
        git(inner, "add", "-A")
        git(inner, "-c", "user.name=a", "-c", "user.email=a@localhost", "commit", "-q", "-m", "x")
    capsys.readouterr()
    assert scan_private.main(["--root", str(sandbox_repo)]) != 0
    said = capsys.readouterr()
    assert "python/μέσα" in said.out + said.err


def test_the_staged_text_counts_not_the_file_on_disk(sandbox_repo: Path) -> None:
    target = sandbox_repo / "key.txt"
    target.write_text(PLANTED["github-token"], encoding="utf-8")
    subprocess.run(["git", "-C", str(sandbox_repo), "add", "key.txt"], check=True)
    target.write_text("harmless", encoding="utf-8")
    assert scan_private.main(["--root", str(sandbox_repo), "--staged"]) == 1
    target.unlink()
    assert scan_private.main(["--root", str(sandbox_repo), "--staged"]) == 1


def test_a_staged_link_out_of_the_repository_is_refused(sandbox_repo: Path) -> None:
    (sandbox_repo / "scripts/env.sh").unlink()
    (sandbox_repo / "scripts/env.sh").symlink_to("/etc/hosts")
    subprocess.run(["git", "-C", str(sandbox_repo), "add", "-A"], check=True)
    assert scan_private.main(["--root", str(sandbox_repo), "--staged"]) == 1


def test_nothing_staged_is_fine(sandbox_repo: Path) -> None:
    assert scan_private.main(["--root", str(sandbox_repo), "--staged"]) == 0


def test_staged_secret_blocks_a_commit(sandbox_repo: Path) -> None:
    (sandbox_repo / "key.txt").write_text(PLANTED["github-token"], encoding="utf-8")
    subprocess.run(["git", "-C", str(sandbox_repo), "add", "key.txt"], check=True)
    assert scan_private.main(["--root", str(sandbox_repo), "--staged"]) == 1
