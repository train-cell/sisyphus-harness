"""An archive has nothing private in it (plan section 16.6, card M8.1): the scan that looks at every
commit looks at everything that a person unpacks, the built page and the libraries of others too."""

from __future__ import annotations

import subprocess
import sys
from collections.abc import Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from pathlib import Path

import pytest
from conftest_archive import whole_release

from conftest import ROOT

sys.path.append(str(ROOT / "scripts"))
from harness_dev.owner_words import OwnerWords
from scan_private import Finding, Policy, matches_glob, scan_files

POLICY = Policy.load(ROOT / "policy" / "private-scan.toml")
NOTHING_ALLOWED = replace(POLICY, allow=())
# Built here for tests, with the folders of this computer in them. The programs of a release are
# compiled without, and test_release.py looks at them.
KERNEL = "bin/harness-kernel"
FOR_TESTS = (KERNEL, "bin/harness-code")
# The libraries of others and their licences name their authors.
OF_OTHERS = ("node_modules/", ".venv/lib/", "NOTICES.txt")
# One process would need a minute and a half for all of them.
AT_ONCE = 6


@pytest.fixture(scope="module")
def unpacked(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, list[str]]:
    archive = whole_release(tmp_path_factory.mktemp("release"))[1]["archive"]
    place = tmp_path_factory.mktemp("unpacked")
    subprocess.run(["/usr/bin/tar", "-xzf", archive, "-C", place], check=True)
    names = sorted(one.relative_to(place).as_posix() for one in place.rglob("*") if one.is_file())
    assert "NOTICES.txt" in names
    return place, names


@pytest.fixture(scope="module")
def without_exceptions(unpacked: tuple[Path, list[str]]) -> list[Finding]:
    """Everything that the rules see in the archive when nobody has allowed anything."""
    place, names = unpacked
    looked_at = [name for name in names if name not in FOR_TESTS]
    parts = [looked_at[at::AT_ONCE] for at in range(AT_ONCE)]
    with ProcessPoolExecutor(AT_ONCE) as pool:
        found = pool.map(_scan, [place] * AT_ONCE, parts)
        return [one for part in found for one in part]


def _scan(place: Path, names: Sequence[str]) -> list[Finding]:
    owner = OwnerWords.from_machine(POLICY.placeholder_users)
    return scan_files(place, names, NOTHING_ALLOWED, owner)


def test_what_is_ours_in_the_archive_has_no_finding(
    unpacked: tuple[Path, list[str]], without_exceptions: list[Finding]
) -> None:
    names = unpacked[1]
    assert len([name for name in names if not name.startswith(OF_OTHERS)]) > 1000
    ours = [one.render() for one in without_exceptions if not one.path.startswith(OF_OTHERS)]
    assert ours == []


def test_the_whole_archive_has_nothing_that_the_owner_has_not_allowed(
    without_exceptions: list[Finding],
) -> None:
    left = [one.render() for one in without_exceptions if not POLICY.allows(one)]
    assert left == []
    # The scan did read the libraries: it sees the addresses that their licences have to name.
    assert len(without_exceptions) > 100


def test_each_exception_for_the_archive_is_needed(
    unpacked: tuple[Path, list[str]], without_exceptions: list[Finding]
) -> None:
    """One that covers nothing would wait there for something that nobody has looked at."""
    kernel = scan_files(unpacked[0], [KERNEL], NOTHING_ALLOWED, OwnerWords())
    found = [*without_exceptions, *kernel]
    for_the_archive = [
        (rule, at) for rule, at in POLICY.allow if at.startswith((*OF_OTHERS, KERNEL))
    ]
    assert len(for_the_archive) == 17
    unused = [
        (rule, pattern)
        for rule, pattern in for_the_archive
        if not any(one.rule == rule and matches_glob(one.path, pattern) for one in found)
    ]
    assert unused == []


def test_a_word_of_the_owner_is_found_in_a_library_too(tmp_path: Path) -> None:
    """An exception is for one rule. What names the person who builds the archive has a rule of its
    own, and a key in another file than the ones that were looked at has none either."""
    library = tmp_path / "node_modules" / "somebody"
    library.mkdir(parents=True)
    key = "AKIA" + "ABCDEFGH" * 2
    (library / "index.js").write_text(f"// by Nobody Inparticular\nconst id = '{key}';\n")
    owner = OwnerWords({"Nobody Inparticular": "full name"})
    found = scan_files(tmp_path, ["node_modules/somebody/index.js"], POLICY, owner)
    assert {one.rule for one in found} >= {"owner-data", "aws-access-key"}
