"""The lines of docs/guides/INSTALL.md, typed as they stand by a person with a new home folder (plan
section 16.6, H14 P7, card M8.1). The README leads to that page (M8.3).

The release is the whole one, with a kernel that was built for tests, so nothing of it reaches the
keychain of whoever runs this."""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

import pytest
from conftest_archive import next_release, whole_release

from conftest import ROOT, short_home

GUIDE = (ROOT / "docs" / "guides" / "INSTALL.md").read_text(encoding="utf-8")


def lines_of(name: str) -> str:
    found = re.search(rf"^```bash {name}\n(.*?)^```$", GUIDE, flags=re.MULTILINE | re.DOTALL)
    assert found is not None, name
    return found.group(1)


@pytest.fixture(scope="module")
def person(tmp_path_factory: pytest.TempPathFactory) -> dict[str, str]:
    """Nothing of the checkout and no setting of whoever runs this, but Node and Python 3.12."""
    home = short_home()
    return {
        "HOME": str(home),
        "PATH": os.environ["PATH"],
        "LANG": "en_US.UTF-8",
        "TERM": "dumb",
    }


def types(person: dict[str, str], folder: Path, lines: str) -> subprocess.CompletedProcess[str]:
    """What zsh, the shell of a Mac, does with these lines, one after the other. It goes on after a
    line that fails, as a person would: `doctor` answers 6 as long as no model is set up."""
    shell = ["/bin/zsh", "-f", "-c", lines]
    return subprocess.run(
        shell, cwd=folder, env=person, capture_output=True, text=True, timeout=600, check=False
    )


def test_a_person_goes_from_the_files_of_a_release_to_the_demo_and_back(
    release_folder: Path, person: dict[str, str]
) -> None:
    home = Path(person["HOME"])
    first = whole_release(release_folder)[1]["archive"].parent
    installed = types(person, first, lines_of("install"))
    assert installed.returncode == 0, (installed.stdout[-1500:], installed.stderr[-1500:])
    assert "sisyphus-0.1.0-macos-arm64.tar.gz: OK" in installed.stdout
    program = home / ".sisyphus" / "program"
    assert (program / "current").resolve().name == "0.1.0"
    assert "FAILED" not in installed.stdout and "command not found" not in installed.stderr

    # The kernel of the doctor is still there, and the refusal says how to end it.
    second = next_release(release_folder)["archive"].parent
    refused = types(person, second, lines_of("upgrade"))
    if refused.returncode == 2:
        [line] = [line for line in refused.stderr.splitlines() if line.startswith("  kill ")]
        assert types(person, second, f"{line}; sleep 2").returncode == 0
    upgraded = types(person, second, lines_of("upgrade"))
    assert (program / "current").resolve().name == "0.1.1", (refused.stderr, upgraded.stderr)

    asked = types(person, second, lines_of("rollback"))
    assert asked.returncode == 3 and "run again with --yes" in asked.stderr
    back = types(person, second, lines_of("rollback").rstrip() + " --yes")
    assert back.returncode == 0, back.stderr
    assert (program / "current").resolve().name == "0.1.0"

    removed = types(person, second, lines_of("uninstall"))
    assert removed.returncode == 0, removed.stderr
    assert not program.exists() and (home / ".sisyphus" / "state" / "ledger.sqlite").is_file()
    assert sorted(path.name for path in home.iterdir()) == [".sisyphus"], "no other file was made"


def test_the_guide_lies_beside_the_archive_of_a_release(release_folder: Path) -> None:
    beside = whole_release(release_folder)[1]["INSTALL.md"]
    assert beside.read_text(encoding="utf-8") == GUIDE
