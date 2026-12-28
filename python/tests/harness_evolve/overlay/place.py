"""The checkout of a person and the public project beside it. Git, the files, the kernel and the
demo are real.

stands in: `scripts/setup.sh` and `scripts/check.sh` of the release. The real ones would fetch some
gigabytes and take hours, so these two give the same libraries and the same kernel, and say what a
test tells them to. Everything that starts them, reads them and ends them is the real thing."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from harness_evolve.overlay import Overlay
from harness_evolve.overlay.names import BRANCH, COMING
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import look
from harness_evolve.overlay.update import Wish, update
from tests.harness_evolve.core.core_bench import CoreBench, a_core_bench
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import Repo, What, an_installation, program
from tests.harness_protocol.client_support import REPO_ROOT as PROJECT
from tests.harness_protocol.client_support import keep_secrets

SECRET = "sk-this-is-of-the-person"
SETUP = f"""#!/bin/bash
set -eu
for one in {PROJECT}/packages/*/node_modules; do
  ln -s "$one" "packages/$(basename "$(dirname "$one")")/node_modules"
done
ln -s {PROJECT}/node_modules node_modules
ln -s {PROJECT}/.venv .venv
mkdir -p .cache/target/debug .cache/check
for name in harness-kernel harness-code; do
  ln {PROJECT}/.cache/target/debug/$name .cache/target/debug/$name
done
"""
# It does what stands in `check.txt`, and writes down what it could see.
CHECK = """#!/bin/bash
set -eu
[ "$1" = --full ]
env > ../env.txt
git log -1 --format=%H > ../commit.txt
source scripts/what.sh
"""
PASSES = "echo passed\n"
RED = """cat > .cache/check/last-full.json <<'END'
{"steps": {"lint-python": {"status": "passed"}, "test-python": {"status": "failed"}},
 "tests": {"test_a.py::test_one": "passed", "test_a.py::test_δύο": "failed"}}
END
echo "1 step failed"
exit 1
"""
# It ends by itself, also when the whole run of the tests was stopped.
WAITS = """touch ../waits
for _ in $(seq 3000); do
  [ -e ../go ] && exit 0
  sleep 0.1
done
exit 1
"""
TEXT = "docs/κείμενο.md"
LINES = "".join(f"γραμμή {number}\n" for number in range(1, 13))


@dataclass
class Place:
    """The checkout of the person, and the public project from which the releases come."""

    bench: CoreBench
    repo: Repo
    public: Repo

    @property
    def home(self) -> Path:
        return self.bench.desk.home

    def overlay(self) -> Overlay:
        return Overlay(self.repo.root, self.home, self.bench.desk.system)

    def releases(self, name: str, files: dict[str, What], says: str = PASSES) -> str:
        every: dict[str, What] = {**files, "scripts/what.sh": says}
        commit = self.public.commit(every, f"Release {name}")
        self.public.git.ask("tag", "-a", "-m", name, name)
        return commit

    def shows(self, **more: object) -> Json:
        wish = Wish(str(self.public.root), self.bench.folder, **more)  # type: ignore[arg-type]
        return update(self.overlay(), wish)

    def updates(self, **more: object) -> Json:
        told = self.shows(**more)
        return self.shows(**more, onto=told["onto"], to=told["to"])

    def refuses(self, code: str, act: Callable[[], object] | None = None) -> Refused:
        """Nothing at all has changed then."""
        before = self.stands()
        with pytest.raises(Refused) as said:
            (act or self.updates)()
        assert said.value.code == code, said.value.message
        assert self.stands() == before
        assert look(self.repo.root).changed == ()
        return said.value

    def stands(self) -> tuple[object, ...]:
        refs = self.repo.git.line("for-each-ref", "--format=%(refname) %(objectname)")
        kept = [line for line in refs.splitlines() if COMING not in line]
        return look(self.repo.root).branch, self.repo.git.commit(), kept, self.repo.on_disk()

    @property
    def folders(self) -> list[Path]:
        place = self.home / "updates"
        return sorted(place.iterdir()) if place.is_dir() else []

    def is_whole(self, commit: str) -> None:
        self.repo.is_whole(commit, BRANCH, self.home / "state")
        assert self.folders == []
        assert self.repo.git.line("for-each-ref", COMING) == ""


def a_place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    made = an_installation(tmp_path_factory)
    repo = Repo(made.root)
    first: dict[str, What] = {
        "scripts/setup.sh": program(SETUP),
        "scripts/check.sh": program(CHECK),
        "scripts/what.sh": PASSES,
        TEXT: LINES,
        "docs/παλιό.md": "φεύγει\n",
        "docs/μετακομίζει.md": LINES + "μένει ίδιο\n",
    }
    repo.commit(first, "Release v1")
    repo.git.ask("tag", "v1")
    root = tmp_path_factory.mktemp("public") / "project"
    repo.git.ask("clone", "-q", "--no-hardlinks", str(repo.root), str(root))
    for bench in a_core_bench(made, tmp_path, monkeypatch):
        keep_secrets(bench.desk.home)
        found = Place(bench, repo, Repo(root))
        found.overlay().begin(onto=repo.git.commit())
        yield found


def text(**changed: str) -> str:
    """The lines with some of them written anew: `_3="…"`."""
    lines = LINES.splitlines()
    for number, line in changed.items():
        lines[int(number.removeprefix("_")) - 1] = line
    return "\n".join(lines) + "\n"
