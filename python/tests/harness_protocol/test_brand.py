"""The generated constants must say exactly what `brand.toml` says."""

import tomllib
from pathlib import Path

from harness_protocol import brand

SOURCE = tomllib.loads((Path(__file__).parents[3] / "brand.toml").read_text(encoding="utf-8"))


def test_constants_match_brand_toml() -> None:
    assert SOURCE["name"] == brand.NAME
    assert SOURCE["command"] == brand.COMMAND
    assert SOURCE["home_dir"] == brand.HOME_DIR
    assert SOURCE["bundle_id"] == brand.BUNDLE_ID
    assert SOURCE["reference_prefix"] == brand.REFERENCE_PREFIX


def test_every_key_of_the_file_is_generated() -> None:
    assert {key.upper() for key in SOURCE} == {name for name in vars(brand) if name.isupper()}
