"""What an archive says about itself in `release.json` (plan sections 16.6 and 5.3, card M8.1)."""

from __future__ import annotations

import json
import re
import tomllib
from typing import Any

import pytest
from contents import PACKAGING, ROOT, Refused, manifest, release_bytes


@pytest.fixture(scope="module")
def facts() -> dict[str, Any]:
    found = json.loads(release_bytes(ROOT, "0.1.0"))
    assert isinstance(found, dict)
    return found


def test_the_channels_are_data_and_no_code(facts: dict[str, Any]) -> None:
    channels = manifest()["channels"]
    assert set(channels) == {"stable", "preview"} and facts["channel"] in channels
    for script in PACKAGING.glob("*.py"):
        words = set(re.findall(r"[a-z]+", script.read_text(encoding="utf-8")))
        assert not words & set(channels), script.name


def test_the_default_profile_has_a_version_of_its_own(facts: dict[str, Any]) -> None:
    assert facts["default_profile_version"] == manifest()["release"]["default_profile_version"]
    assert facts["default_profile_version"] != facts["version"]


def test_the_archive_names_what_it_was_built_with(facts: dict[str, Any]) -> None:
    built = facts["built_with"]
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    cargo = tomllib.loads((ROOT / "Cargo.toml").read_text(encoding="utf-8"))
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert built == {
        "rust": cargo["workspace"]["package"]["rust-version"],
        "node": package["engines"]["node"],
        "pnpm": package["packageManager"].removeprefix("pnpm@"),
        "python": project["project"]["requires-python"],
        "uv": project["tool"]["uv"]["required-version"],
    }
    # What does not work is said, and not left for a person to find out.
    assert any("Linux" in line for line in facts["not_supported"])
    assert any("Windows" in line for line in facts["not_supported"])


@pytest.mark.parametrize("version", ["1.0", "v1.0.0", "1.0.0-beta", "01.0.0", "1.0.0/..", ""])
def test_only_a_semantic_version_is_built(version: str) -> None:
    with pytest.raises(Refused) as caught:
        release_bytes(ROOT, version)
    assert caught.value.code == "ERR_VERSION"
