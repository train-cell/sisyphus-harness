"""A new release under the changes of a person (plan §16.2, gate M5: "an update with a local overlay
merges or rolls back cleanly")."""

from __future__ import annotations

import contextlib
import json
import os
import shlex
import signal
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.overlay import Overlay
from harness_evolve.overlay.checks import Trial
from harness_evolve.overlay.names import BASE, BRANCH, KEPT, LEFT
from harness_evolve.overlay.source import Source
from harness_evolve.overlay.update import Wish, back, update
from tests.harness_eval.core import share
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import link, program
from tests.harness_evolve.overlay.place import (
    LINES,
    RED,
    SECRET,
    TEXT,
    WAITS,
    Place,
    a_place,
    text,
)
from tests.harness_protocol.client_support import REPO_ROOT as PROJECT


@pytest.fixture
def place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    yield from a_place(tmp_path_factory, tmp_path, monkeypatch)


def test_a_release_comes_under_the_own_changes_and_the_old_state_comes_back(
    place: Place, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    repo, public = place.repo, place.public
    base = repo.git.commit()
    mine = repo.commit(
        {
            TEXT: text(_2="δική μου δεύτερη"),
            "docs/δικό-μου.md": "κάτι\n",
            share.CODE: share.REPAIRED,
        },
        "Οι δικές μου γραμμές",
    )
    release = place.releases(
        "v2",
        {
            TEXT: text(_11="νέα ενδέκατη"),
            "docs/παλιό.md": None,
            "docs/μετακομίζει.md": None,
            "docs/νέα/μετακόμισε.md": LINES + "μένει ίδιο\n",
            "docs/δεσμός.md": link("κείμενο.md"),
            "docs/πρόγραμμα.sh": program("#!/bin/bash\necho γεια\n"),
        },
    )
    # What the public folder would start on the computer of whoever believes its settings.
    trap = tmp_path / "trap.sh"
    trap.write_text(f"#!/bin/bash\ntouch {tmp_path}/ran\ncat\n", encoding="utf-8")
    trap.chmod(0o755)
    for name in ("post-checkout", "reference-transaction", "post-merge", "pre-auto-gc"):
        for hooks in (public.root / ".git/hooks", repo.root / ".git/hooks"):
            hooks.mkdir(exist_ok=True)
            (hooks / name).write_bytes(trap.read_bytes())
            (hooks / name).chmod(0o755)
    for name in ("uploadpack.packObjectsHook", "core.fsmonitor", "core.pager", "gpg.program"):
        public.git.ask("config", name, str(trap))
    repo.git.ask("config", "filter.x.smudge", str(trap))
    repo.git.ask("config", "core.fsmonitor", str(trap))
    monkeypatch.setenv("OPENAI_API_KEY", SECRET)
    before = place.stands()

    told = place.shows()
    assert place.stands() == before, "only shown"
    assert (told["release"], told["from"], told["to"]) == ("v2", "v1", release)
    assert [one["title"] for one in told["own"]] == ["Οι δικές μου γραμμές"]
    assert (told["commits"], told["protected"]) == (1, [])
    assert "docs/δικό-μου.md" not in told["paths"]

    seen: list[str] = []
    overlay = place.overlay()

    def looks(step: str) -> None:
        seen.append(step)
        if step == "demo":
            # The checks have run in a folder of their own, on the commit that comes, and nothing
            # of the person was in their environment.
            [folder] = place.folders
            env = (folder / "env.txt").read_text(encoding="utf-8")
            assert SECRET not in env
            assert f"APP_HOME={folder}/home\n" in env
            assert (folder / "commit.txt").read_text(encoding="utf-8").strip() != mine
            assert place.stands() == before

    # watches: which steps the update names, and what stands on the disk at the last of them
    overlay.tells = looks
    wish = Wish(str(public.root), tmp_path, onto=told["onto"], to=told["to"])
    done = update(overlay, wish)
    assert seen[:4] == ["lay out", "setup", "check", "demo"]
    place.is_whole(done["commit"])
    assert (repo.root / TEXT).read_text("utf-8") == text(_2="δική μου δεύτερη", _11="νέα ενδέκατη")
    assert (repo.root / share.CODE).read_text("utf-8") == share.REPAIRED
    assert (repo.root / "docs/δεσμός.md").is_symlink()
    assert os.access(repo.root / "docs/πρόγραμμα.sh", os.X_OK)
    assert not (repo.root / "docs/παλιό.md").exists()
    assert not (tmp_path / "ran").exists()
    assert repo.git.line("tag") == "v1", "no name of the public project comes in"
    assert repo.git.line("branch", "--format=%(refname:short)").split() == ["main", BRANCH]
    assert repo.git.line("log", "-1", "--format=%P").split() == [mine, release]
    said = place.overlay().stands()
    assert (said["release"], said["base"], len(said["own"])) == ("v2", release, 1)
    place.refuses("ERR_INVALID_SAME")

    # And back, with something in between that must not be lost.
    later = repo.commit({"docs/μετά.md": "μετά\n"}, "Κάτι μετά")
    shown = back(place.overlay())
    assert (shown["release"], shown["from"], shown["to"]) == ("v1", "v2", mine)
    assert [one["title"] for one in shown["lost"]] == ["Κάτι μετά"]
    done = back(place.overlay(), shown["onto"])
    place.is_whole(mine)
    # Everything but the names below which the two later states are.
    assert place.stands()[0] == before[0]
    assert (place.stands()[1], place.stands()[3]) == (before[1], before[3])
    assert repo.git.commit(BASE) == base
    assert repo.git.commit(done["left"]) == later
    assert repo.git.line("for-each-ref", KEPT) == ""
    assert place.overlay().stands()["release"] == "v1"
    place.refuses("ERR_NOT_FOUND_KEPT", lambda: back(place.overlay()))
    assert repo.git.line("for-each-ref", "--format=%(refname)", LEFT) == done["left"]


def test_the_same_lines_are_named_with_both_sides_and_a_person_solves_them(place: Place) -> None:
    repo, public = place.repo, place.public
    one = repo.commit({TEXT: text(_5="η δική μου πέμπτη")}, "Η πέμπτη μου")
    two = repo.commit({"docs/παλιό.md": "το κράτησα\n"}, "Το παλιό μένει")
    repo.commit({"docs/άλλο.md": "άλλο\n"}, "Κάτι άλλο")
    release = place.releases("v2", {TEXT: text(_5="η πέμπτη της έκδοσης"), "docs/παλιό.md": None})
    failure = place.refuses("ERR_RECONCILE_UPDATE", place.shows)
    more: Json = failure.more
    found = {one["path"]: one for one in more["conflicts"]}
    assert set(found) == {TEXT, "docs/παλιό.md"}
    assert [own["commit"] for own in found[TEXT]["own"]] == [one]
    assert [own["commit"] for own in found["docs/παλιό.md"]["own"]] == [two]
    assert "+η δική μου πέμπτη" in found[TEXT]["mine"]
    assert "+η πέμπτη της έκδοσης" in found[TEXT]["theirs"]
    assert "CONFLICT (modify/delete)" in found["docs/παλιό.md"]["kinds"]
    written = Path(more["report"]).read_text(encoding="utf-8")
    for part in ("Η πέμπτη μου", one[:12], "+η δική μου πέμπτη", "+η πέμπτη της έκδοσης"):
        assert part in written

    # By hand, with the git of the person. The objects are there already.
    assert more["to"] == release
    assert repo.git._asked(("merge", "--no-ff", more["to"]), b"")[0] == 1
    repo.commit({TEXT: text(_5="η πέμπτη των δύο"), "docs/παλιό.md": "το κράτησα\n"}, "Ένωση")
    solved = repo.git.commit()
    done = place.updates()
    assert done["commit"] == solved, "there is nothing to add"
    place.is_whole(solved)
    said = place.overlay().stands()
    assert (said["release"], said["base"]) == ("v2", release)
    assert public.git.commit() == release
    shown = back(place.overlay())
    assert shown["release"] == "v1"
    back(place.overlay(), shown["onto"])
    assert (repo.root / TEXT).read_text("utf-8") == text(_5="η δική μου πέμπτη")


def test_only_a_release_changes_a_protected_file(place: Place) -> None:
    repo = place.repo
    rules = (repo.root / "policy/ring0.toml").read_text(encoding="utf-8")
    guard = "crates/harness-guards/src/lib.rs"
    was = (repo.root / guard).read_text(encoding="utf-8")
    # The own list says that nothing but a file that nobody has is protected.
    mine = repo.commit(
        {guard: was + "// δικό μου\n", "policy/ring0.toml": 'paths = ["nothing"]\n'}, "Χωρίς φρουρό"
    )
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    failure = place.refuses("ERR_RING0_OWN", place.shows)
    named = {one["path"]: one["own"] for one in failure.more["protected"]}
    assert set(named) == {guard, "policy/ring0.toml"}
    assert [one["commit"] for one in named[guard]] == [mine]
    shown = place.shows(keep_own_ring0=True)
    assert {one["path"] for one in shown["protected"]} == set(named)

    # A release that changes them itself is the one that may.
    repo.commit({guard: was, "policy/ring0.toml": rules}, "Όπως ήταν")
    place.releases("v3", {guard: was + "// της έκδοσης\n"})
    assert place.shows()["protected"] == []
    # And one without a list says nothing about what is protected.
    place.releases("v4", {"policy/ring0.toml": "paths = 3\n"})
    place.refuses("ERR_INVALID_RELEASE_RULES", place.shows)


def test_a_red_check_changes_nothing_and_says_what_failed(place: Place) -> None:
    place.repo.commit({"docs/δικό-μου.md": "κάτι\n"}, "Δικό μου")
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")}, RED)
    failure = place.refuses("ERR_UPDATE_RED")
    step, folder, *failed = failure.about
    assert (step, failed) == ("check", ["test-python", "test_a.py::test_δύο"])
    assert "1 step failed" in (Path(folder) / "logs/check/stdout").read_text(encoding="utf-8")
    # To ask for the next one leaves the folder to its reader. The yes to it takes the folder away,
    # but not from below somebody who stands in it.
    place.releases("v3", {TEXT: text(_1="νέα πρώτη", _2="νέα δεύτερη")})
    place.shows()
    assert place.folders == [Path(folder)]
    looks = subprocess.Popen(["/bin/sleep", "300"], cwd=Path(folder) / "tree")
    try:
        said = place.refuses("ERR_RECONCILE_LEFT")
        assert said.about == (folder, str(looks.pid))
        assert looks.poll() is None, "it is not ours to end"
        assert (Path(folder) / "logs/check/stdout").exists()
    finally:
        looks.kill()
        looks.wait()
    place.is_whole(place.updates()["commit"])


def test_a_release_whose_program_does_not_start_changes_nothing(place: Place) -> None:
    """Its own check is green, but no command of a person would work. So the demo is asked."""
    place.repo.commit({"docs/δικό-μου.md": "κάτι\n"}, "Δικό μου")
    broken = "throw new Error('nobody can start this');\n"
    place.releases("v2", {TEXT: text(_1="νέα πρώτη"), "packages/cli/src/bin.ts": broken})
    failure = place.refuses("ERR_UPDATE_RED")
    step, folder, *_ = failure.about
    assert step == "demo"
    said = (Path(folder) / "logs/demo/stderr").read_text(encoding="utf-8")
    assert "nobody can start this" in said
    # The next release starts, and comes in the ordinary way.
    program = (place.repo.root / "packages/cli/src/bin.ts").read_text(encoding="utf-8")
    place.releases("v3", {"packages/cli/src/bin.ts": program})
    place.is_whole(place.updates()["commit"])
    assert (place.repo.root / "docs/δικό-μου.md").read_text(encoding="utf-8") == "κάτι\n"


def leaves_one(pid_file: Path) -> str:
    """What a check runs: a program in a session of its own, with its output closed, that goes on
    after the check has ended. Its number is written down for the test."""
    return (
        f"{sys.executable} -c 'import subprocess, sys; "
        'p = subprocess.Popen(["/bin/sleep", "300"], start_new_session=True, '
        "stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); "
        'open(sys.argv[1], "w").write(str(p.pid))\' '
        f"{pid_file}\n"
    )


def test_a_program_that_a_green_check_leaves_running_is_named_and_left_alone(
    place: Place, tmp_path: Path
) -> None:
    pid_file = tmp_path / "left.pid"
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")}, leaves_one(pid_file))
    left = None
    try:
        told = place.updates()
        left = int(pid_file.read_text(encoding="utf-8"))
        # Nobody can read its environment, so nothing proves that it is ours: it stays, and the
        # answer names its number for the person.
        assert str(left) in json.dumps(told["notes"], ensure_ascii=False)
        os.kill(left, 0)
    finally:
        if left is not None:
            with contextlib.suppress(ProcessLookupError):
                os.kill(left, signal.SIGKILL)


@pytest.mark.parametrize("ending", ["", "exit 1\n"], ids=["green", "red"])
def test_a_program_that_a_check_leaves_running_in_our_home_is_ended(
    place: Place, tmp_path: Path, ending: str
) -> None:
    """A program that starts others often gives them an environment of their own, with the home and
    without what it does not know, such as the name of the step. That home goes with the update."""
    pid_file = tmp_path / "left.pid"
    waits = "import os, sys, time; open(sys.argv[1], 'w').write(str(os.getpid())); time.sleep(300)"
    starts = (
        "import os, subprocess, sys; "
        "own = {k: v for k, v in os.environ.items() if k != 'HARNESS_UPDATE'}; "
        "none = subprocess.DEVNULL; "
        "subprocess.Popen([sys.executable, '-c', *sys.argv[1:]], env=own, start_new_session=True, "
        "stdin=none, stdout=none, stderr=none)"
    )
    does = shlex.join([sys.executable, "-c", starts, waits, str(pid_file)])
    until = f"while [ ! -s {shlex.quote(str(pid_file))} ]; do sleep 0.05; done\n"
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")}, f"{does}\n{until}{ending}")
    left = None
    try:
        if ending:
            place.refuses("ERR_UPDATE_RED")
        else:
            place.is_whole(place.updates()["commit"])
        left = int(pid_file.read_text(encoding="utf-8"))
        with pytest.raises(ProcessLookupError):
            os.kill(left, 0)
        left = None
    finally:
        if left is not None:
            os.kill(left, signal.SIGKILL)


def test_the_kernel_is_asked_while_the_checks_run(
    place: Place, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The real checks take hours. The kernel closes a connection that has asked nothing for five
    minutes, and ends half an hour after its last one: at the end nobody could say any more whether
    a run works here, and the hours were lost. Seen with the real kernel and its real times."""
    kernel = place.bench.desk.system
    said: list[str] = []
    calls = kernel.call

    def asked(method: str, *given: object, **more: object) -> object:
        said.append(method)
        return calls(method, *given, **more)  # type: ignore[arg-type]

    # stands in: nothing. The real call goes on; its name is written down first.
    monkeypatch.setattr(kernel, "call", asked)
    monkeypatch.setattr("harness_evolve.overlay.update.AWAKE_EVERY_S", 0.1)
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")}, "sleep 1\n")
    told = place.shows()
    assert "kernel.ping" not in said
    overlay = Overlay(place.repo.root, place.home, kernel, tells=said.append)
    wish = Wish(str(place.public.root), place.bench.folder, onto=told["onto"], to=told["to"])
    place.is_whole(update(overlay, wish)["commit"])
    works = said[said.index("setup") : said.index("checked")]
    assert works.count("kernel.ping") > 3
    assert "kernel.ping" not in said[said.index("checked") :]


def test_a_kill_in_the_middle_leaves_nothing_behind(place: Place) -> None:
    place.repo.commit({"docs/δικό-μου.md": "κάτι\n"}, "Δικό μου")
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")}, WAITS)
    told = place.shows()
    before = place.stands()
    works = _started(place, told)
    try:
        folder = _waits(place)
        # A second one, and every other command that would change something.
        for act in (place.shows, lambda: place.overlay().drop("cand-x")):
            assert "overlay update" in place.refuses("ERR_BUSY", act).message
        assert "overlay update" in place.overlay().stands()["busy"]
        [check] = [json.loads((folder / "program.json").read_text(encoding="utf-8"))["group"]]
        os.kill(works.pid, signal.SIGKILL)
        works.wait()
    finally:
        works.kill()
        works.wait()
    assert place.stands() == before
    os.killpg(check, 0)  # It asks only whether the check still works, and it does.
    place.releases("v3", {TEXT: text(_1="νέα πρώτη")})
    place.is_whole(place.updates()["commit"])
    with pytest.raises(ProcessLookupError):
        os.killpg(check, 0)


@pytest.mark.parametrize("number", [signal.SIGTERM, signal.SIGINT, signal.SIGHUP])
def test_a_stop_ends_what_it_has_started(place: Place, number: signal.Signals) -> None:
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")}, WAITS)
    told = place.shows()
    before = place.stands()
    works = _started(place, told)
    try:
        folder = _waits(place)
        check = json.loads((folder / "program.json").read_text(encoding="utf-8"))["group"]
        works.send_signal(number)
        assert works.wait(timeout=60) == 130
    finally:
        works.kill()
        works.wait()
    with pytest.raises(ProcessLookupError):
        os.killpg(check, 0)
    assert place.stands() == before
    assert place.folders == []


def test_what_a_person_does_while_the_checks_run_is_not_written_over(place: Place) -> None:
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")}, WAITS)
    told = place.shows()
    works = _started(place, told)
    try:
        folder = _waits(place)
        place.repo.put({TEXT: text(_1="κάτι που γράφω τώρα")})
        before = place.stands()
        (folder / "go").touch()
        assert works.wait(timeout=180) == 1
        assert works.stdout is not None
        assert json.loads(works.stdout.read())["code"] == "ERR_HUMAN_DRIFT_OPEN"
    finally:
        works.kill()
        works.wait()
    assert place.stands() == before
    assert place.folders == []


def _started(place: Place, told: Json) -> subprocess.Popen[str]:
    """The engine as the terminal starts it."""
    words = ["update", "--from", str(place.public.root), "--onto", told["onto"], "--to", told["to"]]
    where = ["--app-home", str(place.home), "--checkout", str(place.repo.root)]
    return subprocess.Popen(
        [sys.executable, "-m", "harness_evolve", "overlay", *words, *where],
        cwd=PROJECT, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )  # fmt: skip


def _waits(place: Place) -> Path:
    """The folder of the update whose check has begun."""
    end = time.monotonic() + 120
    while time.monotonic() < end:
        for folder in place.folders:
            # The step begins a moment before its number stands in the note.
            if (folder / "waits").exists() and (folder / "program.json").exists():
                return folder
        time.sleep(0.1)
    raise AssertionError("the check has not begun")


@pytest.mark.parametrize(
    "source",
    [
        "https://person:" + "password@example.org/project.git",
        "ssh://example.org/project",
        "example.org:project",
        "person@example.org:/project",
        "ext::sh -c touch% ran",
        "file:///tmp/project",
        "C:/project",
    ],
)
def test_an_address_is_refused_before_git_hears_of_it(
    source: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Without a repository git would say something else, and so would a kernel.
    with pytest.raises(EvolveFailure) as said:
        Source.at(tmp_path / "nothing", source, tmp_path)
    assert said.value.code == "ERR_INVALID_SOURCE_ADDRESS"
    assert "password" not in said.value.message


def test_a_source_that_is_no_release_is_refused_with_its_reason(place: Place) -> None:
    repo, public, below = place.repo, place.public, place.bench.folder

    def shows(source: str, release: str | None = None) -> Json:
        return update(place.overlay(), Wish(source, below, release))

    place.refuses("ERR_NOT_FOUND_SOURCE", lambda: shows("δεν-υπάρχει"))
    (below / "κείμενο.txt").write_text("δεν είναι του git\n", encoding="utf-8")
    place.refuses("ERR_INVALID_SOURCE", lambda: shows("κείμενο.txt"))
    place.refuses("ERR_INVALID_SAME", place.shows)
    for name in ("v9", "--upload-pack=touch ran", "../x", "0" * 40):
        with pytest.raises(EvolveFailure) as said:
            shows(str(public.root), name)
        assert said.value.code in ("ERR_NOT_FOUND_IN_SOURCE", "ERR_INVALID_SOURCE"), name

    first = public.git.commit()
    older = public.git.commit("HEAD^")
    place.refuses("ERR_INVALID_OLDER", lambda: shows(str(public.root), older))
    second = place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    third = place.releases("v3", {TEXT: text(_1="νέα πρώτη", _2="νέα δεύτερη")})
    # Every way to name one: its tag, its branch, its commit, the beginning of it, or nothing.
    named: dict[str | None, str] = {
        "v2": second,
        "main": third,
        second: second,
        third[:9]: third,
        None: third,
    }
    for release, commit in named.items():
        assert shows(str(public.root), release)["to"] == commit, release

    # A file of `git bundle` has the same.
    only = f"{first}..v2"
    public.git.ask("bundle", "create", "-q", str(below / "v2.bundle"), only)
    told = shows("v2.bundle")
    assert (told["to"], told["release"]) == (second, "v2")
    public.git.ask("bundle", "create", "-q", str(below / "two.bundle"), "v2", "v3")
    said_two = place.refuses("ERR_INVALID_SOURCE_NAME", lambda: shows("two.bundle"))
    assert "v2, v3" in said_two.message
    assert shows("two.bundle", "v3")["to"] == third
    place.releases("v3.1", {TEXT: text(_1="νέα πρώτη", _3="νέα τρίτη")})
    public.git.ask("bundle", "create", "-q", str(below / "half.bundle"), "v3.1")
    whole = (below / "half.bundle").read_bytes()
    (below / "half.bundle").write_bytes(whole[: len(whole) // 2])
    place.refuses("ERR_INVALID_SOURCE", lambda: shows("half.bundle", "v3.1"))

    # A repository inside of the release would bring files that nobody has checked.
    public.git.ask("update-index", "--add", "--cacheinfo", f"160000,{first},vendor/άλλο")
    public.git.ask("commit", "-q", "-m", "ένα άλλο αποθετήριο")
    public.git.ask("tag", "v4")
    assert repo.git.commit() == first
    place.refuses("ERR_INVALID_RELEASE_FILE", lambda: shows(str(public.root), "v4"))


@pytest.mark.skipif(not Path(__file__.upper()).exists(), reason="this disk tells `a` from `A`")
@pytest.mark.parametrize("other", ["DOCS/new.md", "docs/ΚΕΊΜΕΝΟ.md", "Docs"])
def test_two_names_that_are_one_file_here_are_refused(place: Place, other: str) -> None:
    """The second one would be written over the first, or through it: `Docs` is a link that leads
    out of the checkout."""
    public, outside = place.public, place.bench.folder / "outside"
    outside.mkdir()
    blob = public.git.line("hash-object", "-w", "--stdin", given=str(outside).encode())
    mode = "120000" if other == "Docs" else "100644"
    public.git.ask("update-index", "--add", "--cacheinfo", f"{mode},{blob},{other}")
    public.git.ask("commit", "-q", "-m", "δύο ονόματα")
    said = place.refuses("ERR_INVALID_RELEASE_FILE", place.shows)
    assert any(name.casefold().startswith("docs") for name in said.about)
    assert list(outside.iterdir()) == []


def test_a_public_history_that_was_written_anew_is_no_obstacle(place: Place) -> None:
    """The commits of the old release are in it no more, and the files are."""
    repo, public = place.repo, place.public
    repo.commit({TEXT: text(_2="δική μου δεύτερη")}, "Δικό μου")
    public.git.ask("checkout", "-q", "--orphan", "anew")
    public.git.ask("commit", "-q", "-m", "The public beginning")
    release = place.releases("v2", {TEXT: text(_11="νέα ενδέκατη")})
    done = place.updates()
    place.is_whole(done["commit"])
    assert (repo.root / TEXT).read_text("utf-8") == text(_2="δική μου δεύτερη", _11="νέα ενδέκατη")
    said = place.overlay().stands()
    assert (said["base"], [one["title"] for one in said["own"]]) == (release, ["Δικό μου"])


@pytest.mark.skipif(sys.platform != "darwin", reason="this is about sandbox-exec")
def test_a_list_of_programs_that_nobody_may_read_is_a_refusal_and_no_crash(place: Place) -> None:
    """Whoever types the command inside of a sandbox. An earlier update has left its folder, and
    nobody can say then whether a program still works in it."""
    left = Trial.new(place.home).folder
    profile = '(version 1)(allow default)(deny sysctl-read (sysctl-name-prefix "kern.proc"))'
    where = ["--app-home", str(place.home), "--checkout", str(place.repo.root)]
    done = subprocess.run(
        [
            *("/usr/bin/sandbox-exec", "-p", profile, sys.executable, "-m", "harness_evolve"),
            *("overlay", "update", "--from", str(place.public.root), *where),
        ],
        cwd=PROJECT, capture_output=True, text=True, check=False,
    )  # fmt: skip
    assert (done.returncode, "Traceback" in done.stderr) == (1, False), done.stderr
    assert json.loads(done.stdout)["code"] == "ERR_PROCESS_TABLE"
    assert left.is_dir()


def test_the_last_three_states_stay(place: Place) -> None:
    tips = [place.repo.git.commit()]
    for number in range(2, 6):
        place.releases(f"v{number}", {TEXT: text(_1=f"πρώτη {number}")})
        tips.append(place.updates()["commit"])
    for tip, release in zip(reversed(tips[1:4]), ("v4", "v3", "v2"), strict=True):
        told = back(place.overlay())
        assert (told["to"], told["release"]) == (tip, release)
        back(place.overlay(), told["onto"])
        place.is_whole(tip)
    place.refuses("ERR_NOT_FOUND_KEPT", lambda: back(place.overlay()))


def test_the_way_back_needs_no_kernel(place: Place) -> None:
    """The new version may be the reason why nothing answers."""
    tip = place.repo.git.commit()
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    place.updates()
    overlay = Overlay(place.repo.root, place.home, None)
    told = back(overlay)
    assert [one["code"] for one in told["notes"]] == ["no_kernel"]
    back(Overlay(place.repo.root, place.home, None), told["onto"])
    place.is_whole(tip)
