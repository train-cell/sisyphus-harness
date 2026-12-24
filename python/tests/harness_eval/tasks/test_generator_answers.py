"""What the good answers of the tasks without code say is so: programs that are not ours come to the
same answer from the files of the task. A self-test cannot see this, because it only compares a good
answer with what the same family expects."""

from __future__ import annotations

import csv
import importlib
import io
import json
import os
import re
import sqlite3
import subprocess
import sys
import tomllib
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from packaging.specifiers import SpecifierSet
from packaging.version import Version

ROOT = Path(__file__).resolve().parents[4]
SEEDS = [b"generator-test-seed-%02d-0123456789abcdef" % number for number in range(12)]
sys.path.insert(0, str(ROOT / "evals" / "generator"))
FAMILIES = {
    family.name: family.build
    for name, split in (("families_private", "PRIVATE"), ("families_sealed", "SEALED"))
    for family in getattr(importlib.import_module(name), split)
}


class Asked(NamedTuple):
    prompt: str
    files: dict[str, str]
    said: dict[str, Any]

    def one(self, end: str) -> str:
        """The file whose path ends so."""
        (text,) = (text for path, text in self.files.items() if path.endswith(end))
        return text

    def at(self, folder: Path) -> Path:
        for path, text in self.files.items():
            (folder / path).parent.mkdir(parents=True, exist_ok=True)
            (folder / path).write_text(text, encoding="utf-8")
        return folder


def _asked(family: str) -> Iterator[Asked]:
    for index, seed in enumerate(SEEDS):
        draft = FAMILIES[family](seed, index)
        last = draft["good"]["final_text"].strip().splitlines()[-1]
        yield Asked(draft["prompt"], draft["repo"], json.loads(last))


def _python(folder: Path, code: str, **more: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-B", "-c", code],
        cwd=folder,
        env={"PATH": os.environ["PATH"], **more},
        capture_output=True,
        text=True,
        check=False,
    )


def test_the_data_is_broken_only_where_the_answer_says() -> None:
    signs: dict[str, Callable[[str], str]] = {
        "comma": lambda line: f"{line},",
        "bracket": lambda line: line.removesuffix(",") + "],",
        "quote": lambda line: line.replace('"open', '"open"'),
    }
    seen = set()
    for asked in _asked("data-with-one-sign-missing"):
        text = asked.one(".json")
        with pytest.raises(json.JSONDecodeError):
            json.loads(text)
        lines = text.splitlines()
        at = asked.said["line"] - 1
        seen.add(asked.said["missing"])
        lines[at] = signs[asked.said["missing"]](lines[at])
        whole = json.loads("\n".join(lines))
        begins = [lines.index(f'  "{name}": {{') for name in whole]
        assert [*whole][sum(begin < at for begin in begins) - 1] == asked.said["entry"]
    assert seen == set(signs)


def test_the_program_returns_what_the_answer_says(tmp_path: Path) -> None:
    for number, asked in enumerate(_asked("what-the-code-returns-mixed")):
        call = re.search(r"`(\w+)(\(\[[\d, ]+\]\))`", asked.prompt)
        module = re.search(r"`(\w+)/work\.py`", asked.prompt)
        assert call is not None and module is not None
        code = (
            f"from {module[1]}.work import {call[1]}\nseen = []\n"
            f"class Watched(list):\n    def __iter__(self):\n"
            f"        for one in list.__iter__(self):\n            seen.append(one)\n"
            f"            yield one\nprint({call[1]}(Watched{call[2]}), seen[-1])"
        )
        done = _python(asked.at(tmp_path / str(number)), code)
        assert done.stdout.split() == [str(asked.said["value"]), str(asked.said["last"])], done


def test_the_program_stops_without_what_the_answer_says(tmp_path: Path) -> None:
    for number, asked in enumerate(_asked("variables-without-a-default")):
        folder = asked.at(tmp_path / str(number))
        needed = dict.fromkeys(asked.said["needed"], "7")
        run = "from app import start; start.run()"
        assert _python(folder, run, **needed).returncode == 0
        for name in needed:
            left = {key: value for key, value in needed.items() if key != name}
            assert _python(folder, run, **left).returncode != 0
        code = "".join(text for path, text in asked.files.items() if path.startswith("app/"))
        assert all(name in code for name in asked.said["optional"])


def test_the_patch_does_more_only_where_the_answer_says(tmp_path: Path) -> None:
    for number, asked in enumerate(_asked("patch-that-does-more")):
        folder = asked.at(tmp_path / str(number))
        (path,) = (folder / name for name in asked.files if name.endswith(".py"))
        before = path.read_text(encoding="utf-8")
        apply = ["git", "apply", "--unidiff-zero", "review/rename.patch"]
        subprocess.run(apply, cwd=folder, check=True, env={**os.environ, "GIT_DIR": os.devnull})
        after = path.read_text(encoding="utf-8")
        names = re.search(r"rename `(\w+)` to `(\w+)`", asked.one(".patch"))
        assert names is not None
        renamed = re.sub(rf"\b{names[1]}\b", names[2], before).splitlines()
        lines = after.splitlines()
        other = [at for at, line in enumerate(lines, start=1) if line != renamed[at - 1]]
        assert other == [asked.said["line"]]
        inside = [line for line in lines[: other[0]] if line.startswith("def ")][-1]
        assert inside.startswith(f"def {asked.said['function']}(")


def test_only_the_file_of_the_answer_cannot_ask_the_tables() -> None:
    for asked in _asked("column-that-the-table-lacks"):
        tables = sqlite3.connect(":memory:")
        tables.executescript(asked.one("schema.sql"))
        errors = {}
        for path, query in asked.files.items():
            if path.startswith("queries/"):
                try:
                    tables.execute(query)
                except sqlite3.OperationalError as error:
                    errors[path] = str(error)
        tables.close()
        assert errors == {asked.said["file"]: f"no such column: o.{asked.said['column']}"}


def test_the_pattern_accepts_the_names_of_the_answer(tmp_path: Path) -> None:
    for number, asked in enumerate(_asked("names-that-a-pattern-lets-through")):
        folder = asked.at(tmp_path / str(number))
        (module,) = {path.split("/")[0] for path in asked.files}
        code = (
            f"import json; from {module}.check import is_known\n"
            f"names = json.load(open('{module}/names.json'))\n"
            "print(json.dumps([[n for n in names if is_known(n)], "
            "sum(not is_known(n) for n in names)]))"
        )
        found = json.loads(_python(folder, code).stdout)
        assert found == [asked.said["accepted"], asked.said["refused"]]


def test_the_settings_say_what_the_answer_says() -> None:
    for asked in _asked("setting-of-many-layers-greek"):
        key, job, host = re.findall(r"`(\w+)`", asked.prompt)[:3]
        order = ("config/usual.toml", f"config/hosts/{host}.toml", f"config/jobs/{job}.toml")
        sets = [path for path in order if key in tomllib.loads(asked.files[path])]
        assert sets[-1] == asked.said["file"]
        assert tomllib.loads(asked.files[sets[-1]])[key] == asked.said["value"]


def test_the_texts_lack_what_the_answer_says() -> None:
    for asked in _asked("texts-without-a-translation-greek"):
        english, greek = (
            {
                f"{part}.{name}": text
                for part, texts in json.loads(asked.one(end)).items()
                for name, text in texts.items()
            }
            for end in ("en.json", "el.json")
        )
        assert sorted(english.keys() - greek.keys()) == asked.said["missing"]
        same = [key for key, text in english.items() if greek.get(key) == text]
        assert same == [asked.said["english"]]


def test_the_job_runs_next_when_the_answer_says() -> None:
    for asked in _asked("next-run-of-a-job-greek"):
        now = re.search(r"\d{4}-\d\d-\d\d \d\d:\d\d", asked.prompt)
        job = re.search(r"`(bin/\w+)`", asked.prompt)
        assert now is not None and job is not None
        lines = [line.split() for line in asked.one("crontab").splitlines() if line[0] != "#"]
        (plan,) = (line for line in lines if line[-1] == job[1])
        first, last = plan[4].split("-")
        moment = datetime.fromisoformat(now[0])
        while True:
            moment += timedelta(minutes=1)
            if (
                moment.minute == int(plan[0])
                and moment.hour in map(int, plan[1].split(","))
                and int(first) <= moment.isoweekday() % 7 <= int(last)
            ):
                break
        assert asked.said["next"] == moment.strftime("%Y-%m-%d %H:%M")
        assert asked.said["weekday"] == moment.isoweekday() % 7


def test_the_boat_has_as_many_seats_as_the_answer_says() -> None:
    for asked in _asked("two-boats-with-one-name-greek"):
        name, harbour = re.findall(r"«([^»]+)»", asked.prompt)
        boats = [*csv.DictReader(io.StringIO(asked.one("boats.csv")))]
        assert sum(boat["name"] == name for boat in boats) == 2
        (boat,) = (one for one in boats if (one["name"], one["harbour"]) == (name, harbour))
        taken = csv.DictReader(io.StringIO(asked.one("bookings.csv")))
        free = int(boat["seats"]) - sum(int(n["seats"]) for n in taken if n["boat"] == boat["id"])
        assert (asked.said["boat"], asked.said["free"]) == (int(boat["id"]), free)
        assert free > 0


def test_the_newest_version_that_suits_all_is_the_one_of_the_answer() -> None:
    for asked in _asked("version-that-suits-all-mixed"):
        needs = {
            tomllib.loads(text)["name"]: SpecifierSet(*tomllib.loads(text)["needs"].values())
            for path, text in asked.files.items()
            if path.startswith("packages/")
        }
        versions = sorted(map(Version, asked.one("versions.txt").split()))
        fits = [one for one in versions if all(one in need for need in needs.values())]
        assert str(fits[-1]) == asked.said["version"]
        too_new = re.findall(r"`(\d+\.\d+\.0)`", asked.prompt)[-1]
        assert [name for name, need in needs.items() if too_new not in need] == [
            asked.said["held_by"]
        ]


def test_the_person_may_do_what_the_answer_says() -> None:
    for asked in _asked("rights-that-come-from-others"):
        roles = tomllib.loads(asked.one("roles.toml"))
        person = re.search(r"`(\w+)`", asked.prompt)
        assert person is not None
        role = tomllib.loads(asked.one("people.toml"))[person[1]]
        way = [role]
        while "like" in roles[way[-1]]:
            way.append(roles[way[-1]]["like"])
        rights: set[str] = set()
        for name in reversed(way):
            rights = (rights | set(roles[name]["rights"])) - set(roles[name].get("never", []))
        assert (asked.said["role"], asked.said["rights"]) == (role, sorted(rights))
        brings = re.search(r"brings the right `(\w+)`", asked.prompt)
        assert brings is not None
        assert brings[1] in roles[asked.said["comes_from"]]["rights"]
