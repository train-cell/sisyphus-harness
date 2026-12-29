"""Two builds of one release, compared by the real command (plan section 16.6, card M8.1).

The parts are the same for both here. That the two programs come out the same, too, was tried by
hand with two clean copies: they take minutes to build (docs/trace/M8.1.md, M8.1-R6)."""

from __future__ import annotations

import gzip
import json
import os
import shutil
import subprocess
import sys
import tarfile
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from compare import PROVENANCE
from conftest_archive import whole_release
from release import build

from conftest import PACKAGING, ROOT


@pytest.fixture(scope="module")
def twice(release_folder: Path, tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, Path]:
    """The same parts, packed twice: once by the release of these tests, and once more now."""
    first = whole_release(release_folder)[1]["archive"].parent
    second = tmp_path_factory.mktemp("second copy ελληνικά") / "release"
    time.sleep(1.1)  # The provenance counts seconds.
    build(ROOT, whole_release(release_folder)[2], second, version="0.1.0")
    return first, second


def said(first: Path, second: Path) -> tuple[int, list[str]]:
    command = [sys.executable, str(PACKAGING / "compare.py"), str(first), str(second)]
    done = subprocess.run(command, capture_output=True, text=True, check=False)
    assert done.stderr == "", done.stderr
    return done.returncode, done.stdout.splitlines()


def test_only_the_time_differs_between_two_builds(twice: tuple[Path, Path]) -> None:
    code, lines = said(*twice)
    assert code == 0, lines
    assert len(lines) == 2 and lines[1] == "1 differences, 0 without a reason"
    assert "finishedOn" in lines[0] and "it says when the build ended" in lines[0]


def other_member(folder: Path) -> None:
    """One file of the archive with one more letter, one with another right, and one more file."""
    [archive] = folder.glob("*.tar.gz")
    plain = folder.parent / "plain.tar"
    with gzip.open(archive) as packed, plain.open("wb") as handle:
        shutil.copyfileobj(packed, handle)
    with tarfile.open(plain) as tar:
        card, notice = tar.getmember("brand.toml"), tar.getmember("LICENSE")
        stream = tar.extractfile("brand.toml")
        assert stream is not None
        text = stream.read()
    changed = folder.parent / "brand.toml"
    changed.write_bytes(text.replace(b"a", b"e", 1))
    # Of two files with one name the last one counts, so both are written once more at the end.
    with tarfile.open(plain, "a") as tar:
        with changed.open("rb") as handle:
            tar.addfile(card, handle)
        notice.mode = 0o755
        with (ROOT / "LICENSE").open("rb") as handle:
            tar.addfile(notice, handle)
        tar.add(changed, "one more.toml")
    with plain.open("rb") as handle, gzip.open(archive, "wb") as packed:
        shutil.copyfileobj(handle, packed)


def packed_again(folder: Path) -> None:
    [archive] = folder.glob("*.tar.gz")
    data = gzip.decompress(archive.read_bytes())
    archive.write_bytes(gzip.compress(data, compresslevel=1, mtime=0))


def other_commit(folder: Path) -> None:
    path = folder / PROVENANCE
    data = json.loads(path.read_text(encoding="utf-8"))
    [source] = data["predicate"]["buildDefinition"]["resolvedDependencies"]
    source["digest"]["gitCommit"] = "0" * 40
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def one_file_less(folder: Path) -> None:
    (folder / "NOTICES.txt").unlink()


def other_line(folder: Path) -> None:
    with (folder / "installer.py").open("a", encoding="utf-8") as handle:
        handle.write("# one more line\n")


@pytest.mark.parametrize(
    ("change", "named"),
    [
        (
            other_member,
            ["brand.toml: another content", "LICENSE: another right", "one more.toml: only in the"],
        ),
        (packed_again, ["the same files, packed in another way"]),
        (other_commit, ["gitCommit: "]),
        (one_file_less, ["NOTICES.txt: only in the first"]),
        (other_line, ["installer.py: other bytes"]),
    ],
    ids=lambda value: getattr(value, "__name__", None),
)
def test_a_difference_without_a_reason_is_named_and_red(
    twice: tuple[Path, Path], tmp_path: Path, change: Callable[[Path], None], named: list[str]
) -> None:
    changed = tmp_path / "changed"
    shutil.copytree(twice[1], changed, copy_function=os.link)
    # Links save the room of a second release, so what is changed becomes a file of its own first.
    for path in [*changed.glob("*.tar.gz"), changed / PROVENANCE, changed / "installer.py"]:
        data = path.read_bytes()
        path.unlink()
        path.write_bytes(data)
    change(changed)
    code, lines = said(twice[0], changed)
    assert code == 1, lines
    without = [line for line in lines if "NO REASON KNOWN" in line]
    assert len(without) == len(named), lines
    for text in named:
        assert any(text in line for line in without), (text, lines)


def test_a_folder_that_holds_no_release_is_refused(twice: tuple[Path, Path]) -> None:
    command = [sys.executable, str(PACKAGING / "compare.py"), str(twice[0]), str(PACKAGING)]
    done = subprocess.run(command, capture_output=True, text=True, check=False)
    assert done.returncode == 2 and "ERR_ARGS" in done.stderr
