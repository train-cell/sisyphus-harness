"""The desktop app as a part of a release: its image, its cask, and what a release refuses (plan H14
P7, card M8.1). Homebrew is never called and nothing is opened.

The app here has the files and the facts of a real one, and no program that starts: building that
takes minutes. The real app was built for a release and looked at by hand (docs/trace/M8.1.md)."""

from __future__ import annotations

import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from compare import compare
from conftest_archive import whole_release
from contents import Refused, command_name
from desktop import NOTICES, image_of, make_image, render_cask
from harness_protocol.brand_generated import BUNDLE_ID, NAME
from release import build

from conftest import PACKAGING, ROOT
from crates import linked

APP = f"{NAME}.app"


def app_of(folder: Path, **other: str) -> Path:
    """The folder that `build_app` makes, with these facts in place of the right ones."""
    contents = folder / APP / "Contents"
    (contents / "MacOS").mkdir(parents=True)
    (contents / "Resources").mkdir()
    facts = {
        "CFBundleName": NAME,
        "CFBundleIdentifier": BUNDLE_ID,
        "CFBundleShortVersionString": "0.1.0",
        **other,
    }
    (contents / "Info.plist").write_bytes(plistlib.dumps(facts))
    (contents / "MacOS" / "desktop").write_bytes(b"no program, built in /build and /cargo\n")
    (folder / APP / NOTICES).write_text("the notices\n", encoding="utf-8")
    return folder


@pytest.fixture(scope="module")
def releases(
    release_folder: Path, tmp_path_factory: pytest.TempPathFactory
) -> list[dict[str, Path]]:
    """Two releases with the same app, each with an image that was made for it."""
    parts = whole_release(release_folder)[2]
    made = []
    for name in ("first", "second"):
        folder = tmp_path_factory.mktemp(name)
        make_image(app_of(folder / "desktop"))
        with_app = type(parts)(**{**vars(parts), "desktop": folder / "desktop"})
        made.append(build(ROOT, with_app, folder / "release", version="0.1.0"))
    return made


def test_the_cask_names_the_image_of_the_release(releases: list[dict[str, Path]]) -> None:
    image, cask = releases[0]["image"], releases[0]["cask"]
    assert image.name == f"{command_name()}-desktop-0.1.0-macos-arm64.dmg"
    sums = dict(line.split("  ")[::-1] for line in releases[0]["sums"].read_text().splitlines())
    syntax = subprocess.run(["/usr/bin/ruby", "-c", cask], capture_output=True, text=True)
    assert "Syntax OK" in syntax.stdout, syntax.stderr
    stand_in = Path(__file__).with_name("homebrew_cask_stand_in.rb")
    done = subprocess.run(["/usr/bin/ruby", stand_in, cask], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert said["token"] == cask.stem == f"{command_name()}-desktop"
    assert said["sha256"] == [sums[image.name]]
    assert said["url"][0].endswith(f"/{image.name}") and said["version"] == ["0.1.0"]
    assert said["app"] == [APP] and {"arch": "arm64"} in said["depends_on"]
    # The app brings no program, and the data of the person is nothing that Homebrew removes.
    assert "/program" in said["caveats"][0] and "@" not in cask.read_text(encoding="utf-8")
    assert f"formula {command_name()} beside" in " ".join(said["caveats"][0].split())


def test_the_same_app_twice_differs_only_by_the_time_of_its_image(
    releases: list[dict[str, Path]],
) -> None:
    first, second = (one["archive"].parent for one in releases)
    assert releases[0]["image"].read_bytes() != releases[1]["image"].read_bytes()
    found = compare(first, second)
    assert [str(one) for one in found if one.reason is None] == []
    assert {"SHA256SUMS", f"homebrew/{command_name()}-desktop.rb"} < {one.name for one in found}


def test_another_sum_of_the_archive_is_not_the_reason_of_the_image(
    releases: list[dict[str, Path]], tmp_path: Path
) -> None:
    """The formula names the sum of the archive, and only the cask the one of the image."""
    changed = tmp_path / "changed"
    shutil.copytree(releases[1]["archive"].parent, changed, copy_function=os.link)
    formula = changed / "homebrew" / releases[1]["formula"].name
    text = formula.read_text(encoding="utf-8")
    formula.unlink()
    formula.write_text(re.sub('sha256 "[0-9a-f]+"', f'sha256 "{"0" * 64}"', text), encoding="utf-8")
    without = [
        one.name for one in compare(releases[0]["archive"].parent, changed) if not one.reason
    ]
    assert without == [f"homebrew/{formula.name}"]


def test_an_image_with_another_file_in_it_has_no_reason(
    releases: list[dict[str, Path]], tmp_path: Path
) -> None:
    first, changed = releases[0]["archive"].parent, tmp_path / "changed"
    shutil.copytree(releases[1]["archive"].parent, changed, copy_function=os.link)
    folder = app_of(tmp_path / "desktop")
    (folder / APP / "Contents" / "MacOS" / "desktop").write_bytes(b"another program\n")
    image = changed / releases[1]["image"].name
    image.unlink()
    shutil.copyfile(make_image(folder), image)
    without = [one.name for one in compare(first, changed) if one.reason is None]
    assert f"{image.name}/{APP}/Contents/MacOS/desktop" in without


@pytest.mark.parametrize(
    ("change", "said"),
    [
        ({"CFBundleShortVersionString": "0.0.9"}, "0.0.9"),
        ({"CFBundleIdentifier": "dev.somebody.else"}, "dev.somebody.else"),
        ("no notices", "no notices"),
        ("names a folder", "names a folder"),
    ],
)
def test_an_app_that_is_not_of_this_release_is_refused(
    tmp_path: Path, change: dict[str, str] | str, said: str
) -> None:
    folder = app_of(tmp_path / "desktop", **(change if isinstance(change, dict) else {}))
    if change == "no notices":
        (folder / APP / NOTICES).unlink()
    if change == "names a folder":
        program = folder / APP / "Contents" / "MacOS" / "desktop"
        program.write_bytes(b"built in " + os.fsencode(ROOT / "apps" / "desktop"))
    make_image(folder)
    with pytest.raises(Refused) as caught:
        image_of(ROOT, folder, "0.1.0")
    assert said in caught.value.message


def test_the_notices_of_the_app_can_name_each_crate_that_it_links() -> None:
    crates = linked(ROOT, ("desktop-shell",), "apps/desktop")
    others = [crate for crate in crates if not crate.is_own]
    assert len(others) > 100 and {"desktop-core", "desktop-shell"} <= {
        crate.name for crate in crates if crate.is_own
    }
    assert len([crate for crate in others if crate.texts]) > len(others) * 0.9


def test_the_signed_app_comes_before_its_image(tmp_path: Path) -> None:
    parts = tmp_path / "parts"
    (parts / "bin").mkdir(parents=True)
    (parts / "bin" / "harness-kernel").write_bytes(b"\xcf\xfa\xed\xfe not started here")
    app_of(parts / "desktop")
    command = [sys.executable, PACKAGING / "sign.py", "--parts", parts, "--dist", tmp_path / "dist"]
    done = subprocess.run(
        [*map(str, command), "--dry-run"],
        capture_output=True,
        text=True,
        env={**os.environ, "RELEASE_SIGN_IDENTITY": "a name"},
        check=True,
    )
    lines = done.stdout.splitlines()
    places = [
        next(n for n, line in enumerate(lines) if "--force" in line and APP in line),
        next(n for n, line in enumerate(lines) if "desktop.py --image" in line),
        next(n for n, line in enumerate(lines) if "submit" in line and ".dmg" in line),
        next(n for n, line in enumerate(lines) if "stapler staple" in line),
        next(n for n, line in enumerate(lines) if "release.py --parts" in line),
    ]
    assert places == sorted(places), done.stdout


def test_a_cask_has_no_mark_of_its_template_left(tmp_path: Path) -> None:
    assert "@" not in render_cask(ROOT, tmp_path / "x.dmg", "0" * 64, "0.1.0")
