"""What is ours in an archive has nothing private in it (plan section 16.6, card M8.1): the scan
that looks at every commit looks at what a person unpacks, the built page too."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from conftest_archive import whole_release

from conftest import ROOT

sys.path.append(str(ROOT / "scripts"))
from harness_dev.owner_words import OwnerWords
from scan_private import Policy, scan_files

# Built here for tests, with the folders of this computer in them. The programs of a release are
# compiled without, and test_release.py looks at them.
FOR_TESTS = ("bin/harness-kernel", "bin/harness-code")
# The libraries of others and their licences name their authors. The whole scan of them takes a
# minute and a half, so a person starts it for a release (docs/trace/M8.1.md, R33).
OF_OTHERS = ("node_modules/", ".venv/lib/", "NOTICES.txt")
ONE_OF_THEM = "node_modules/express/"


def test_what_is_ours_in_the_archive_has_no_finding(release_folder: Path, tmp_path: Path) -> None:
    archive = whole_release(release_folder)[1]["archive"]
    subprocess.run(["/usr/bin/tar", "-xzf", archive, "-C", tmp_path], check=True)
    names = sorted(
        path.relative_to(tmp_path).as_posix() for path in tmp_path.rglob("*") if path.is_file()
    )
    ours = [name for name in names if not name.startswith(OF_OTHERS) and name not in FOR_TESTS]
    theirs = [name for name in names if name.startswith(ONE_OF_THEM)]
    assert len(ours) > 1000 and "NOTICES.txt" in names
    policy = Policy.load(ROOT / "policy" / "private-scan.toml")
    owner = OwnerWords.from_machine(policy.placeholder_users)
    assert [one.render() for one in scan_files(tmp_path, ours, policy, owner)] == []
    # The same scan sees the addresses of the authors, so it does read what was unpacked.
    assert scan_files(tmp_path, theirs, policy, owner) != []
