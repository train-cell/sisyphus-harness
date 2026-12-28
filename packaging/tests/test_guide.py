"""The lines of docs/guides/INSTALL.md, typed as they stand by a person with a new home folder (plan
section 16.6, H14 P7, card M8.1). The README leads to that page (M8.3).

The release is the whole one, with a kernel that was built for tests, so nothing of it reaches the
keychain of whoever runs this."""

from __future__ import annotations

import os
import re
import subprocess
import time
from pathlib import Path

import pytest
from conftest_archive import next_release, whole_release
from harness_protocol.brand_generated import COMMAND, HOME_DIR
from home import kernel_running
from played import played_model, project, says, set_up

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
    release_folder: Path, person: dict[str, str], tmp_path: Path
) -> None:
    home = Path(person["HOME"])
    first = whole_release(release_folder)[1]["archive"].parent
    installed = types(person, first, lines_of("install"))
    assert installed.returncode == 0, (installed.stdout[-1500:], installed.stderr[-1500:])
    assert f"{COMMAND}-0.1.0-macos-arm64.tar.gz: OK" in installed.stdout
    program = home / HOME_DIR / "program"
    assert (program / "current").resolve().name == "0.1.0"
    assert "FAILED" not in installed.stdout and "command not found" not in installed.stderr

    # A first task, as the page says it. The model is one of this test, and so is its project.
    ledger = home / HOME_DIR / "state" / "ledger.sqlite"
    assert not ledger.exists(), "looking and the demo leave the home alone"
    work = project(tmp_path / "έργο")
    export = re.search(r"^export .*$", lines_of("install"), flags=re.MULTILINE)
    task = re.search(rf"^{COMMAND} run .*$", lines_of("model"), flags=re.MULTILINE)
    assert export is not None and task is not None
    with played_model(tmp_path, [says("Μια μικρή σημείωση.")]) as address:
        set_up(home / HOME_DIR, address)
        told = types(person, work, f"{export.group()}; {task.group()}")
    assert told.returncode == 0 and "Μια μικρή σημείωση." in told.stdout, told.stderr
    # Its kernel stays for half an hour, and the refusal says how to end it.
    second = next_release(release_folder)["archive"].parent
    refused = types(person, second, lines_of("upgrade"))
    assert refused.returncode == 2 and (program / "current").resolve().name == "0.1.0"
    [line] = [line for line in refused.stderr.splitlines() if line.startswith("  kill ")]
    assert types(person, second, line).returncode == 0
    end = time.monotonic() + 30
    while kernel_running(ledger.parent.parent) and time.monotonic() < end:
        time.sleep(0.05)
    upgraded = types(person, second, lines_of("upgrade"))
    assert (program / "current").resolve().name == "0.1.1", upgraded.stderr

    asked = types(person, second, lines_of("rollback"))
    assert asked.returncode == 3 and "run again with --yes" in asked.stderr
    back = types(person, second, lines_of("rollback").rstrip() + " --yes")
    assert back.returncode == 0, back.stderr
    assert (program / "current").resolve().name == "0.1.0"

    removed = types(person, second, lines_of("uninstall"))
    assert removed.returncode == 0, removed.stderr
    assert not program.exists() and ledger.is_file(), "the data stays"
    assert sorted(path.name for path in home.iterdir()) == [HOME_DIR], "no other file was made"
    # Nor beside the files that were loaded: Python likes to leave a folder there.
    for folder in (first, second):
        assert list(folder.rglob("__pycache__")) == []


def test_the_guide_lies_beside_the_archive_of_a_release(release_folder: Path) -> None:
    beside = whole_release(release_folder)[1]["INSTALL.md"]
    assert beside.read_text(encoding="utf-8") == GUIDE
