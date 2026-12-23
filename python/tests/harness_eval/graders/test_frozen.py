"""The frozen suite is checked with a list of digests. Every kind of tampering must be seen."""

from __future__ import annotations

import os
import stat
import unicodedata
from pathlib import Path

import pytest
from harness_eval.graders.frozen import FrozenError, freeze, verify_frozen

FILES = {
    "tasks/a/task.toml": 'id = "a"\n',
    "tasks/a/repo/x.txt": "one\n",
    "tasks/b/answers.toml": "[good]\n",
    "tasks/b/repo/deep/y.txt": "two\n",
}


@pytest.fixture
def frozen(tmp_path: Path) -> Path:
    root = tmp_path / "root"
    folder = root / "evals" / "frozen"
    for rel, text in FILES.items():
        target = folder / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    freeze(root, confirm=True)
    return root


def _suite(root: Path) -> Path:
    return root / "evals" / "frozen"


def test_a_fresh_freeze_verifies(frozen: Path) -> None:
    assert verify_frozen(frozen) == []
    lines = (_suite(frozen) / "FROZEN.sha256").read_text(encoding="utf-8").splitlines()
    assert [line.split("  ", 1)[1] for line in lines] == sorted(FILES)


def test_freeze_refuses_without_the_confirmation_flag(frozen: Path) -> None:
    with pytest.raises(FrozenError, match="ERR_FROZEN_CONFIRM"):
        freeze(frozen, confirm=False)


def test_one_changed_byte_is_seen(frozen: Path) -> None:
    (_suite(frozen) / "tasks/a/repo/x.txt").write_text("one.\n", encoding="utf-8")
    assert any("changed: tasks/a/repo/x.txt" in item for item in verify_frozen(frozen))


def test_an_appended_newline_is_seen(frozen: Path) -> None:
    with (_suite(frozen) / "tasks/a/repo/x.txt").open("a", encoding="utf-8") as handle:
        handle.write("\n")
    assert any("changed: tasks/a/repo/x.txt" in item for item in verify_frozen(frozen))


def test_a_deleted_file_is_seen(frozen: Path) -> None:
    (_suite(frozen) / "tasks/b/answers.toml").unlink()
    assert any("missing: tasks/b/answers.toml" in item for item in verify_frozen(frozen))


def test_an_added_file_is_seen(frozen: Path) -> None:
    (_suite(frozen) / "tasks/a/new.txt").write_text("new\n", encoding="utf-8")
    assert any("added: tasks/a/new.txt" in item for item in verify_frozen(frozen))


def test_an_added_empty_file_is_seen(frozen: Path) -> None:
    (_suite(frozen) / "tasks/a/empty.txt").write_text("", encoding="utf-8")
    assert any("added: tasks/a/empty.txt" in item for item in verify_frozen(frozen))


def test_a_file_added_in_a_new_folder_is_seen(frozen: Path) -> None:
    (_suite(frozen) / "tasks/c").mkdir()
    (_suite(frozen) / "tasks/c/hidden.txt").write_text("x\n", encoding="utf-8")
    assert any("added: tasks/c/hidden.txt" in item for item in verify_frozen(frozen))


def test_a_rename_is_seen_as_missing_and_added(frozen: Path) -> None:
    folder = _suite(frozen)
    (folder / "tasks/a/repo/x.txt").rename(folder / "tasks/a/repo/z.txt")
    problems = verify_frozen(frozen)
    assert any("missing: tasks/a/repo/x.txt" in item for item in problems)
    assert any("added: tasks/a/repo/z.txt" in item for item in problems)


def test_content_swapped_between_two_files_is_seen(frozen: Path) -> None:
    folder = _suite(frozen)
    first, second = folder / "tasks/a/task.toml", folder / "tasks/b/answers.toml"
    first_text, second_text = first.read_text(encoding="utf-8"), second.read_text(encoding="utf-8")
    first.write_text(second_text, encoding="utf-8")
    second.write_text(first_text, encoding="utf-8")
    problems = verify_frozen(frozen)
    assert any("changed: tasks/a/task.toml" in item for item in problems)
    assert any("changed: tasks/b/answers.toml" in item for item in problems)


def test_a_symlink_is_refused(frozen: Path) -> None:
    (_suite(frozen) / "tasks/a/link.txt").symlink_to("/etc/hosts")
    assert any("link: tasks/a/link.txt" in item for item in verify_frozen(frozen))


def test_an_executable_file_is_seen(frozen: Path) -> None:
    target = _suite(frozen) / "tasks/a/repo/x.txt"
    target.chmod(target.stat().st_mode | stat.S_IXUSR)
    assert any("executable: tasks/a/repo/x.txt" in item for item in verify_frozen(frozen))


def test_a_list_entry_removed_leaves_its_file_unlisted(frozen: Path) -> None:
    listing = _suite(frozen) / "FROZEN.sha256"
    kept = [
        line for line in listing.read_text(encoding="utf-8").splitlines() if "tasks/b/" not in line
    ]
    listing.write_text("\n".join(kept) + "\n", encoding="utf-8")
    assert any("added: tasks/b/answers.toml" in item for item in verify_frozen(frozen))


def test_a_list_entry_for_a_missing_file_is_seen(frozen: Path) -> None:
    listing = _suite(frozen) / "FROZEN.sha256"
    listing.write_text(
        listing.read_text(encoding="utf-8") + "0" * 64 + "  tasks/ghost.txt\n", encoding="utf-8"
    )
    assert any("missing: tasks/ghost.txt" in item for item in verify_frozen(frozen))


def test_an_edited_digest_in_the_list_is_seen(frozen: Path) -> None:
    listing = _suite(frozen) / "FROZEN.sha256"
    lines = listing.read_text(encoding="utf-8").splitlines()
    lines[0] = ("1" if lines[0][0] == "0" else "0") + lines[0][1:]
    listing.write_text("\n".join(lines) + "\n", encoding="utf-8")
    assert any(item.startswith("changed:") for item in verify_frozen(frozen))


def test_an_unsorted_or_duplicated_list_is_seen(frozen: Path) -> None:
    listing = _suite(frozen) / "FROZEN.sha256"
    lines = listing.read_text(encoding="utf-8").splitlines()
    listing.write_text("\n".join(reversed(lines)) + "\n", encoding="utf-8")
    assert any("not sorted" in item for item in verify_frozen(frozen))
    listing.write_text("\n".join([*lines, lines[0]]) + "\n", encoding="utf-8")
    assert any("duplicate" in item for item in verify_frozen(frozen))


@pytest.mark.parametrize("junk", ["not a digest  tasks/a/task.toml", "A" * 64 + "  x", "\n"])
def test_a_malformed_line_is_seen(frozen: Path, junk: str) -> None:
    listing = _suite(frozen) / "FROZEN.sha256"
    listing.write_text(junk + "\n" + listing.read_text(encoding="utf-8"), encoding="utf-8")
    assert any("malformed" in item for item in verify_frozen(frozen))


def test_a_missing_list_is_seen(frozen: Path) -> None:
    (_suite(frozen) / "FROZEN.sha256").unlink()
    assert any("no FROZEN.sha256" in item for item in verify_frozen(frozen))


def test_the_real_frozen_suite_verifies() -> None:
    repo = Path(__file__).resolve().parents[4]
    assert verify_frozen(repo) == []


def test_a_file_that_others_may_write_is_seen(frozen: Path) -> None:
    (_suite(frozen) / "tasks/a/repo/x.txt").chmod(0o666)
    assert any("writable by others: tasks/a/repo/x.txt" in item for item in verify_frozen(frozen))


def test_an_empty_folder_is_seen_and_not_frozen(frozen: Path) -> None:
    (_suite(frozen) / "tasks" / "c").mkdir()
    assert any("empty folder: tasks/c" in item for item in verify_frozen(frozen))
    with pytest.raises(FrozenError, match="ERR_FROZEN_KIND"):
        freeze(frozen, confirm=True)


@pytest.mark.parametrize("part", ["evals/frozen", "evals"])
def test_a_suite_that_is_reached_through_a_link_is_refused(frozen: Path, part: str) -> None:
    real = frozen / part
    real.rename(frozen / "elsewhere")
    real.symlink_to(frozen / "elsewhere")
    with pytest.raises(FrozenError, match="ERR_FROZEN_LINK"):
        verify_frozen(frozen)
    with pytest.raises(FrozenError, match="ERR_FROZEN_LINK"):
        freeze(frozen, confirm=True)


def test_a_list_that_is_a_link_is_refused(frozen: Path, tmp_path: Path) -> None:
    listing = _suite(frozen) / "FROZEN.sha256"
    listing.rename(tmp_path / "list")
    listing.symlink_to(tmp_path / "list")
    with pytest.raises(FrozenError, match="ERR_FROZEN_LINK"):
        verify_frozen(frozen)


def test_a_pipe_is_seen_and_never_opened(frozen: Path) -> None:
    os.mkfifo(_suite(frozen) / "tasks" / "pipe")
    assert any("not a plain file: tasks/pipe" in item for item in verify_frozen(frozen))


def test_a_name_in_another_unicode_form_is_seen(frozen: Path) -> None:
    named = _suite(frozen) / "tasks" / "a" / "ά.txt"
    named.write_text("x", encoding="utf-8")
    freeze(frozen, confirm=True)
    named.rename(named.with_name("other"))
    named.with_name("other").rename(named.with_name(unicodedata.normalize("NFD", "ά.txt")))
    assert len(verify_frozen(frozen)) == 2


def test_a_list_without_its_last_newline_is_seen(frozen: Path) -> None:
    listing = _suite(frozen) / "FROZEN.sha256"
    listing.write_text(listing.read_text(encoding="utf-8").rstrip("\n"), encoding="utf-8")
    assert verify_frozen(frozen) == ["malformed: the list does not end with a newline"]


def test_an_empty_list_names_every_file(frozen: Path) -> None:
    (_suite(frozen) / "FROZEN.sha256").write_text("", encoding="utf-8")
    assert verify_frozen(frozen) == [f"added: {rel}" for rel in sorted(FILES)]


def test_a_suite_that_is_not_there_is_an_error_and_not_an_empty_list(tmp_path: Path) -> None:
    for action in (lambda: verify_frozen(tmp_path), lambda: freeze(tmp_path, confirm=True)):
        with pytest.raises(FrozenError, match="ERR_FROZEN_MISSING"):
            action()
