"""This harness as an arm (plan §11.1, H12): its settings, and what is asked before the first
attempt. The start program is a stand-in here; `test_arena_ours_whole.py` runs the real one."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.arena import preflight
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.errors import ArenaError
from tests.harness_eval.arena.arena_kit import (
    PROGRAM_SHA256,
    SETTINGS,
    Bench,
    arms_file,
    our_receipt,
    settings_folder,
)

ENTRY = {"name": "a", "version": "1", "adapter": "ours", "model_id": "m", "settings": "settings"}
SAYS_ALL = our_receipt()
# Says which files its home has, what is in them, and who may read them.
TELLS_ITS_HOME = (
    "import os\nfrom pathlib import Path\nhome = Path(os.environ['APP_HOME'])\n"
    "found = {str(path.relative_to(home)): [path.read_text(), oct(path.stat().st_mode & 0o777)]\n"
    "         for path in sorted(home.rglob('*')) if path.is_file()}\n"
    "for path in home.rglob('*.json'):\n    path.write_text('{}')\n"
    f"print(json.dumps(json.loads({SAYS_ALL!r}) | {{'answer': json.dumps(found)}}))\n"
)


def link(folder: Path) -> None:
    (folder / "limits.json").symlink_to(folder / "models.json")


def link_to_a_folder(folder: Path) -> None:
    (folder / "models.json").unlink()
    (folder / "models.json").symlink_to(folder)


def write(name: str, text: str) -> Callable[[Path], None]:
    def change(folder: Path) -> None:
        (folder / name).write_text(text, encoding="utf-8")

    return change


@pytest.mark.parametrize(
    ("change", "why"),
    [
        (lambda folder: (folder / "models.json").unlink(), "have no models.json"),
        (write("notes.txt", "x"), "belong into the folder of its settings, and 1 more"),
        (write("models.json", "[]"), "models.json is no JSON object"),
        (write("models.json", '{"default": "a/b", "default": "c/d"}'), "each name once"),
        (write("flags.json", "{"), "flags.json is no JSON object"),
        (write("limits.json", json.dumps({"a": "x" * 300_000})), "limits.json is no plain file"),
        (link, "limits.json is no plain file"),
        (link_to_a_folder, "models.json is no plain file"),
    ],
)
def test_settings_that_nobody_can_use_are_refused_before_anything_runs(
    tmp_path: Path, change: Callable[[Path], None], why: str
) -> None:
    change(settings_folder(tmp_path / "settings"))

    with pytest.raises(ArenaError, match=why) as refused:
        load_arms(arms_file(tmp_path / "arms.json", ENTRY))

    assert refused.value.code == "ERR_ARM_SETTINGS"


def test_a_key_that_somebody_put_into_the_name_of_a_file_is_not_repeated(tmp_path: Path) -> None:
    key = f"sk-live-{'a1' * 16}"
    write(f"{key}.json", "{}")(settings_folder(tmp_path / "settings"))

    with pytest.raises(ArenaError) as refused:
        load_arms(arms_file(tmp_path / "arms.json", ENTRY))

    assert refused.value.code == "ERR_ARM_SETTINGS"
    assert key not in str(refused.value)


@pytest.mark.parametrize("settings", [None, "", 3, "nowhere"])
def test_our_own_arm_needs_a_folder_with_its_settings(tmp_path: Path, settings: object) -> None:
    entry = {name: value for name, value in ENTRY.items() if name != "settings"}
    more = {} if settings is None else {"settings": settings}

    with pytest.raises(ArenaError) as refused:
        load_arms(arms_file(tmp_path / "arms.json", entry | more))

    assert refused.value.code == "ERR_ARM_SETTINGS"


def test_no_other_arm_has_settings(tmp_path: Path) -> None:
    settings_folder(tmp_path / "settings")
    with pytest.raises(ArenaError) as refused:
        load_arms(arms_file(tmp_path / "arms.json", ENTRY | {"adapter": "pi"}))
    assert refused.value.code == "ERR_ARM_FIELD"


def test_every_attempt_gets_the_settings_as_they_were_at_the_start(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "limit-one", question=True)
    entry = bench.agent("ours", TELLS_ITS_HOME)
    settings_folder(tmp_path / "settings", flags={"tools.deferral": True})
    # A person who looks into the folder leaves this behind.
    (tmp_path / "settings" / ".DS_Store").write_bytes(b"\0")

    bench.run(entry, settings=replace(SETTINGS, repeat=2), env=bench.env)

    kept = [
        json.loads((bench.out / "evidence" / str(number) / "transcript.txt").read_text())
        for number in (1, 2)
    ]
    assert kept[0] == kept[1]
    assert set(kept[0]) == {"arm/flags.json", "config/models.json"}
    assert json.loads(kept[0]["arm/flags.json"][0]) == {"tools.deferral": True}
    assert {rights for _, rights in kept[0].values()} == {"0o600"}


def test_a_run_goes_on_only_with_the_same_program_and_the_same_settings(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    entry = bench.agent("ours", f"print({SAYS_ALL!r})")
    bench.run(entry, env=bench.env)
    arm = bench.lines()[0]["identity"]["arms"]["one"]
    assert arm["program_sha256"] == PROGRAM_SHA256
    assert bench.run(entry, env=bench.env).attempts_run == 0

    settings_folder(tmp_path / "settings", flags={"tools.deferral": True})
    with pytest.raises(ArenaError) as refused:
        bench.run(entry, env=bench.env)
    assert refused.value.code == "ERR_RUN_MISMATCH"

    settings_folder(tmp_path / "settings")
    (tmp_path / "settings" / "flags.json").unlink()
    models = tmp_path / "settings" / "models.json"
    as_it_was = models.read_text(encoding="utf-8")
    # The same files, and another server in one of them.
    models.write_text(as_it_was.replace("127.0.0.1:9/", "127.0.0.1:8/"), encoding="utf-8")
    with pytest.raises(ArenaError) as refused:
        bench.run(entry, env=bench.env)
    assert refused.value.code == "ERR_RUN_MISMATCH"

    models.write_text(as_it_was, encoding="utf-8")
    program = bench.programs / "node.py"
    program.write_text(program.read_text().replace(PROGRAM_SHA256, "cd" * 32))
    with pytest.raises(ArenaError) as refused:
        bench.run(entry, env=bench.env)
    assert refused.value.code == "ERR_RUN_MISMATCH"


# Says that it is the program whose digest stands beside it, so that a test can change it.
SAYS_ITS_VERSION = (
    "import json, sys\nfrom pathlib import Path\n"
    "version = Path(sys.argv[0]).with_name('version')\nif 'work' not in sys.argv:\n"
    "    if not version.exists():\n        sys.exit('it is gone')\n"
    "    print(json.dumps({'program_sha256': version.read_text()}))\n    sys.exit()\n"
)


def an_arm_that_does(bench: Bench, does: str) -> dict[str, object]:
    entry = bench.agent("ours", "")
    code = f"{SAYS_ITS_VERSION}{does}\nprint({SAYS_ALL!r})\n"
    (bench.programs / "node.py").write_text(code, encoding="utf-8")
    (bench.programs / "version").write_text("ab" * 32, encoding="utf-8")
    return entry


@pytest.mark.parametrize("tasks", [("sum-one",), ("sum-one", "sum-two")])
def test_a_program_that_changes_during_a_run_makes_it_invalid(
    tmp_path: Path, tasks: tuple[str, ...]
) -> None:
    """Its attempts would be of two versions, also when only the last one saw the new one."""
    bench = Bench(tmp_path, *tasks)
    entry = an_arm_that_does(bench, "version.write_text('cd' * 32)")

    summary = bench.run(entry, env=bench.env)

    assert len(bench.ends()) == 1
    assert summary.valid is False
    assert "ERR_ARM_CHANGED: the program of arm one" in bench.report()["invalid_reasons"][0]
    with pytest.raises(ArenaError):
        bench.run(entry, env=bench.env)


def test_a_program_that_cannot_say_who_it_is_stops_the_run_until_it_can(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    entry = an_arm_that_does(bench, "version.unlink(missing_ok=True)")

    with pytest.raises(ArenaError, match="it is gone") as stopped:
        bench.run(entry, env=bench.env)

    assert stopped.value.code == "ERR_ARM_NOT_READY"
    assert len(bench.ends()) == 1
    assert bench.report()["valid"] is False


@pytest.mark.parametrize(
    ("check", "why"),
    [
        (
            "sys.stderr.write('x\\nERR_ARM_NOT_READY: the key\\x1b[2J is missing\\n')\nsys.exit(1)",
            "arm one: ERR_ARM_NOT_READY: the key [2J is missing",
        ),
        ("sys.exit(3)", "its check ended with 3 and said nothing"),
        ("sys.exit()", "did not say which program would work"),
        ("print('[]')\nsys.exit()", "did not say which program would work"),
        ("print(json.dumps({'program_sha256': 'x'}))\nsys.exit()", "did not say which program"),
        ("import time\ntime.sleep(600)", "did not end in 1 seconds"),
    ],
)
def test_what_is_missing_is_said_before_the_first_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, check: str, why: str
) -> None:
    monkeypatch.setattr(preflight, "ARM_LIMIT_S", 1)
    bench = Bench(tmp_path)
    entry = bench.agent("ours", f"print({SAYS_ALL!r})")
    indented = "    " + check.replace("\n", "\n    ")
    code = f"import json, sys\nif 'work' not in sys.argv:\n{indented}\nprint({SAYS_ALL!r})\n"
    (bench.programs / "node.py").write_text(code, encoding="utf-8")

    with pytest.raises(ArenaError) as refused:
        bench.run(entry, env=bench.env)

    assert refused.value.code == "ERR_ARM_NOT_READY"
    assert why in refused.value.message
    assert not (bench.out / "attempts.jsonl").exists()
    # Nothing of the check stays behind.
    assert list(bench.tmp.iterdir()) == []
