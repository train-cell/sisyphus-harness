"""`scripts/check.sh` fails on every planted problem and names the step that found it."""

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from harness_dev import check, packages, results, steps
from harness_dev.repo import CheckError
from tests.conftest import SmallCheck, run_check

REPO = Path(__file__).resolve().parents[2]
TOKEN = "ghp_" + "a1B2c3D4" * 5
UNFINISHED = "TO" + "DO"

PLANTED = {
    "secret": ("notes.txt", TOKEN, "private-data"),
    "personal path": ("notes.txt", "/Users/" + "katerina/work", "private-data"),
    "reused file": ("vendor/x/a.ts", "export const a = 1;\n", "licenses"),
    "stub": (
        "packages/x/src/a.ts",
        "function f(a: string) { return null; }\n",
        "stub-audit",
    ),
    "marker": ("crates/x/src/lib.rs", f"// {UNFINISHED}: write this\n", "stub-audit"),
}


@pytest.mark.usefixtures("local_tools")
@pytest.mark.parametrize("name", sorted(PLANTED))
def test_planted_problem_fails_the_check(sandbox_repo: Path, name: str) -> None:
    path, text, step = PLANTED[name]
    args = ["--only", step]
    target = sandbox_repo / path
    target.parent.mkdir(parents=True, exist_ok=True)
    if step != "licenses":
        clean = run_check(sandbox_repo, *args)
        assert clean.returncode == 0, clean.stdout + clean.stderr
    target.write_text(text, encoding="utf-8")
    found = run_check(sandbox_repo, *args)
    assert found.returncode == 1, found.stdout + found.stderr
    assert f"failed: {step}" in found.stdout
    log = (sandbox_repo / ".cache/check" / f"{step}.log").read_text(encoding="utf-8")
    assert path in log


@pytest.mark.usefixtures("local_tools")
def test_a_forbidden_license_fails_the_check(sandbox_repo: Path) -> None:
    """The same step as in a real run: an installed package under the AGPL stops the check."""
    folder = sandbox_repo / "node_modules/.pnpm/bad@1.0.0/node_modules/bad"
    folder.mkdir(parents=True)
    (sandbox_repo / "package.json").write_text("{}", encoding="utf-8")
    lock = "lockfileVersion: '9.0'\n\npackages:\n\n  bad@1.0.0:\n    resolution: {}\n\nsnapshots:\n"
    (sandbox_repo / "pnpm-lock.yaml").write_text(lock, encoding="utf-8")
    notices = ["scripts/licenses.py", "--only", "manifest", "--write-notices"]
    subprocess.run([str(REPO / ".venv/bin/python"), *notices], cwd=sandbox_repo, check=True)
    for license_name, expected in (("MIT", 0), ("AGPL-3.0-only", 1)):
        package = {"name": "bad", "version": "1.0.0", "license": license_name}
        (folder / "package.json").write_text(json.dumps(package), encoding="utf-8")
        done = run_check(sandbox_repo, "--only", "licenses")
        assert done.returncode == expected, done.stdout + done.stderr
    log = (sandbox_repo / ".cache/check/licenses.log").read_text(encoding="utf-8")
    assert "npm:bad@1.0.0: license 'AGPL-3.0-only' is not allowed" in log


def test_forbidden_license_in_an_installed_package_fails(tmp_path: Path) -> None:
    import licenses

    folder = tmp_path / "node_modules/.pnpm/bad@1.0.0/node_modules/bad"
    folder.mkdir(parents=True)
    (tmp_path / "package.json").write_text("{}", encoding="utf-8")
    (tmp_path / "pnpm-lock.yaml").write_text("packages:\n\n  bad@1.0.0:\n", encoding="utf-8")
    package = {"name": "bad", "version": "1.0.0", "license": "AGPL-3.0-only"}
    (folder / "package.json").write_text(json.dumps(package), encoding="utf-8")
    policy = licenses.LicensePolicy.load(REPO / "policy/licenses.toml")
    problems = licenses.check_packages(packages.npm_packages(tmp_path), policy)
    assert problems == ["npm:bad@1.0.0: license 'AGPL-3.0-only' is not allowed"]


def test_missing_installation_is_not_a_pass(tmp_path: Path) -> None:
    (tmp_path / "package.json").write_text("{}", encoding="utf-8")
    with pytest.raises(CheckError):
        packages.npm_packages(tmp_path)


@pytest.mark.parametrize(
    ("names", "expected"),
    [
        (["docs/guides/a.md"], set()),
        (["docs/guides/check/run.py"], {"python"}),
        (["README.md", ".github/workflows/ci.yml"], {"python"}),
        (["crates/a/src/lib.rs"], {"rust"}),
        (["packages/a/src/a.ts"], {"typescript"}),
        (["python/a/b.py"], {"python"}),
        (["uv.lock", "Cargo.lock"], {"python", "rust"}),
        (["schemas/run.schema.json"], {"python", "rust", "typescript"}),
        (["crates/a/Cargo.toml"], {"rust"}),
        (["crates/a/migrations/001.sql"], {"rust"}),
        (["clippy.toml"], {"rust"}),
        (["rustfmt.toml"], {"rust"}),
        (["packages/a/package.json"], {"typescript"}),
        (["tsconfig.base.json"], {"typescript"}),
        (["tsconfig.json"], {"typescript"}),
        (["biome.json"], {"typescript"}),
        (["apps/desktop/src/main.rs"], {"rust", "typescript"}),
        (["python/harness_eval/data.json"], {"python"}),
        (["something/new.xyz"], {"python", "rust", "typescript"}),
    ],
)
def test_changed_mode_picks_the_languages(names: list[str], expected: set[str]) -> None:
    assert check.languages_of(names) == expected


def test_every_dependency_of_a_step_exists() -> None:
    """A renamed step would silently stop the others from waiting for it."""
    names = [step.name for step in steps.STEPS]
    assert len(names) == len(set(names))
    assert {need for step in steps.STEPS for need in step.needs} <= set(names)


def test_nothing_that_anybody_may_change_runs_beside_the_build_of_the_kernel() -> None:
    """A program with all rights can change a source while the build reads it and put it back before
    the end. The comparison of the sources sees nothing then, and the kernel is another one. So what
    starts before the build is over starts only programs of Ring 0 and of others. The configuration
    of the page and the tools are free: they wait."""
    needs = {step.name: step.needs for step in steps.STEPS}

    def waits(name: str) -> bool:
        return "build-rust" in needs[name] or any(waits(need) for need in needs[name])

    assert {name for name in needs if not waits(name)} == {
        "format",
        "codegen",
        "licenses",
        "private-data",
        "stub-audit",
        "test-doubles",
        "public-plan",
        "ring0-seal",
        "lint-python",
        "types-python",
        "types-typescript",
        "lint-rust",
        "build-rust",
        "frozen-suite",
    }


@pytest.mark.parametrize(
    ("name", "chunk"),
    [
        ("frozen-suite", "M0.5"),
        ("prompt-budget", "M1.5"),
        ("build-web", "M2.7"),
        ("test-browser", "M2.7"),
        ("demo", "M0.3"),
        ("docs", "M8.3"),
    ],
)
def test_a_step_applies_for_ever_once_its_chunk_is_done(
    tmp_path: Path, name: str, chunk: str
) -> None:
    step = next(item for item in steps.STEPS if item.name == name)
    context = steps.Context(tmp_path, "full", set(), [], tmp_path)
    assert chunk in str(step.applies(context))
    folder = tmp_path / "docs/trace"
    folder.mkdir(parents=True)
    (folder / f"{chunk}.md").write_text("Status: building\n", encoding="utf-8")
    assert step.applies(context) is not None
    (folder / f"{chunk}.md").write_text("Status: done\n", encoding="utf-8")
    assert step.applies(context) is None


def test_the_page_is_built_before_the_tests_that_open_it() -> None:
    """The command `web` serves the built page, and a fresh checkout has none."""
    by_name = {step.name: step for step in steps.STEPS}
    names = list(by_name)
    assert by_name["build-web"].run is steps.step_build_web
    assert "build-web" in by_name["test-typescript"].needs
    assert names.index("build-web") < names.index("test-typescript")
    # The browser tests build it again, into the same folder. Nobody may read it at that time.
    assert {"build-web", "test-typescript"} <= set(by_name["test-browser"].needs)
    # The refusal behind the wall without a network counts on it (D374).
    assert by_name["test-browser"].full_only


def test_the_step_of_the_page_leaves_the_page_there(tmp_path: Path) -> None:
    (tmp_path / "node_modules").symlink_to(REPO / "node_modules")
    web = tmp_path / "apps/web"
    web.mkdir(parents=True)
    (web / "index.html").write_text('<script type="module" src="/main.js"></script>\n', "utf-8")
    (web / "main.js").write_text('document.title = "Σελίδα";\n', encoding="utf-8")
    context = steps.Context(tmp_path, "full", set(), [], tmp_path)
    assert steps.step_build_web(context).status == steps.PASSED
    assert "<script" in (web / "dist/index.html").read_text(encoding="utf-8")
    (web / "main.js").write_text('import "./gone.js";\n', encoding="utf-8")
    assert steps.step_build_web(context).status == steps.FAILED


@pytest.mark.usefixtures("local_tools")
def test_a_guide_whose_command_fails_stops_the_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The real program that checks the guides, over a folder with one of them."""
    monkeypatch.delenv("HARNESS_NO_NETWORK", raising=False)
    (tmp_path / "docs/guides/check").mkdir(parents=True)
    (tmp_path / "docs/guides/check/run.py").symlink_to(REPO / "docs/guides/check/run.py")
    (tmp_path / "scripts").symlink_to(REPO / "scripts")
    shutil.copy(REPO / "brand.toml", tmp_path)
    step = next(item for item in steps.STEPS if item.name == "docs")
    context = steps.Context(tmp_path, "full", set(), [], tmp_path)
    guide = "# A guide\n\n<!-- check: run -->\n```bash\ntest {} = 1\n```\n"

    def said(number: int) -> tuple[str, str]:
        (tmp_path / "README.md").write_text(guide.format(number), encoding="utf-8")
        (tmp_path / "docs.log").unlink(missing_ok=True)
        status = step.run(context).status
        return status, (tmp_path / "docs.log").read_text(encoding="utf-8")

    status, log = said(1)
    assert status == steps.PASSED and "1 block(s), 0 link(s), 0 problem(s)" in log
    # The commands of the guides reach nobody outside of this computer.
    assert "every way out is refused" in log or sys.platform != "darwin"
    status, log = said(2)
    assert status == steps.FAILED and "README.md:4: exit 1, expected exit 0" in log


def test_the_guides_wait_for_the_program_and_run_in_the_full_check_only() -> None:
    step = next(item for item in steps.STEPS if item.name == "docs")
    assert step.full_only and step.language is None and "build-rust" in step.needs


def test_the_types_check_of_python_reads_the_check_of_the_guides_and_the_release() -> None:
    """mypy reads the scripts, the check of the guides and the release, each by its own path: a step
    that names only the older folders lets a type error in the other two pass."""
    commands = steps.python_type_commands()
    assert any("docs/guides/check" in command for command in commands)
    assert any("scripts" in command for command in commands)
    assert any(command[-1] == "packaging" for command in commands)


def test_the_tests_of_the_release_are_python_test_files_that_the_check_runs() -> None:
    """The tests of the release are Python tests too: a file of them that no run picks up is never
    seen. Only a file that is named `test_*` counts, as in the other folders."""
    names = [
        "packaging/tests/test_contents.py",
        "packaging/tests/conftest.py",
        "packaging/parts.py",
    ]
    assert steps.forgotten("python", names, set()) == ["packaging/tests/test_contents.py"]


def test_a_frozen_suite_without_its_checksums_is_checked(tmp_path: Path) -> None:
    (tmp_path / "evals/frozen").mkdir(parents=True)
    step = next(item for item in steps.STEPS if item.name == "frozen-suite")
    assert step.applies(steps.Context(tmp_path, "full", set(), [], tmp_path)) is None


def test_no_language_means_not_applicable_and_not_passed(tmp_path: Path) -> None:
    context = steps.Context(tmp_path, "changed", set(), ["docs/a.md"], tmp_path)
    assert steps.step_format(context).status == steps.NOT_APPLICABLE
    with pytest.raises(CheckError):
        steps.in_order(context, "nothing")


def test_a_step_without_any_test_fails() -> None:
    empty = steps.judged(steps.Outcome(steps.PASSED), [])
    assert (empty.status, empty.note) == (steps.FAILED, "no test ran")
    good = steps.judged(steps.Outcome(steps.PASSED, tests={"a.py::x": "passed"}), [])
    assert (good.status, good.note) == (steps.PASSED, "1 test(s)")


def test_a_test_file_that_did_not_run_fails_the_step() -> None:
    outcome = steps.Outcome(steps.PASSED, tests={"a.py::x": "passed"})
    judged = steps.judged(outcome, ["packages/a/src/b.test.ts"])
    assert judged.status == steps.FAILED and "packages/a/src/b.test.ts" in judged.note


def test_forgotten_test_files_are_found() -> None:
    names = [
        "packages/a/test/a.test.ts",
        "packages/a/src/b.test.tsx",
        "apps/web/e2e/c.spec.ts",
        "python/tests/x/test_d.py",
        "python/harness_x/test_e.py",
        "packages/a/test/fixtures/i.test.ts",
        "python/tests/x/fixtures/test_f.py",
        "crates/a/tests/g.rs",
        "crates/a/tests/common/mod.rs",
        "evals/dev/tasks/a/test_h.py",
        "docs/guides/check/tests/test_k.py",
    ]
    ran = {"packages/a/test/a.test.ts", "python/tests/x/test_d.py"}
    assert steps.forgotten("typescript", names, ran) == ["packages/a/src/b.test.tsx"]
    assert steps.forgotten("python", names, ran) == [
        "python/harness_x/test_e.py",
        "python/tests/x/fixtures/test_f.py",
        "docs/guides/check/tests/test_k.py",
    ]
    assert steps.forgotten("rust", names, ran) == ["crates/a/tests/g.rs"]


@pytest.fixture
def python_tests(sandbox_repo: Path) -> Callable[..., steps.Outcome]:
    """Runs the step for Python tests over the files that are given, in a copy of the project."""
    for name in ("conftest.py", "pyproject.toml"):
        shutil.copy(REPO / name, sandbox_repo / name)
    # The copy must not run these very tests again, and so on without an end.
    shutil.rmtree(sandbox_repo / "scripts" / "tests")

    def run(**files: str) -> steps.Outcome:
        folder = sandbox_repo / "python" / "tests"
        folder.mkdir(parents=True, exist_ok=True)
        for name, text in files.items():
            path = folder / f"{name.replace('__', '/')}.py"
            path = path.with_name(f"test_{path.name}")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        log_dir = sandbox_repo / ".cache" / "check"
        log_dir.mkdir(parents=True, exist_ok=True)
        return steps.step_test_python(steps.Context(sandbox_repo, "full", set(), [], log_dir))

    return run


GOOD = "def test_good():\n    pass\n"
BAD = "\n\ndef test_bad():\n    assert False\n"
# Its child has the same output, so whoever waits for the end of the output waits as long.
HANGS = """import subprocess


def test_waits():
    child = subprocess.Popen(["sleep", "20"])
    child.wait()
"""


@pytest.mark.usefixtures("local_tools")
def test_python_test_files_run_side_by_side_and_all_count(
    python_tests: Callable[..., steps.Outcome], tmp_path: Path
) -> None:
    # Each of the two waits until the other one runs too.
    meet = """
import time
from pathlib import Path


def test_meets():
    Path({mine!r}).touch()
    end = time.monotonic() + 30
    while not Path({other!r}).exists():
        assert time.monotonic() < end, "the other file does not run at the same time"
        time.sleep(0.01)
"""
    one, two = str(tmp_path / "one"), str(tmp_path / "two")
    outcome = python_tests(
        one=meet.format(mine=one, other=two), two=meet.format(mine=two, other=one)
    )
    assert (outcome.status, outcome.note) == (steps.PASSED, "2 test(s)")
    assert outcome.tests == {
        "python/tests/test_one.py::test_meets": "passed",
        "python/tests/test_two.py::test_meets": "passed",
    }


@pytest.mark.usefixtures("local_tools")
@pytest.mark.parametrize(
    "text",
    [
        "def test_bad():\n    assert False\n",
        "import os\n\n\ndef test_bad():\n    os._exit(0)\n",
        "raise RuntimeError('while importing')\n",
        "import does_not_exist\n",
        "# no test in here\n",
        "import pytest\n\n\ndef test_one():\n    pytest.exit('bye', returncode=0)\n" + BAD,
        "def test_one(request):\n    del request.session.items[1:]\n" + BAD,
        "import atexit\nimport os\n\natexit.register(os._exit, 0)\n" + BAD,
    ],
    ids=[
        "fails",
        "ends the whole program",
        "cannot be imported",
        "misses a module",
        "is empty",
        "ends pytest without an error",
        "takes the other tests away",
        "hides its exit code",
    ],
)
def test_one_bad_python_test_file_fails_the_step(
    python_tests: Callable[..., steps.Outcome], text: str
) -> None:
    outcome = python_tests(good=GOOD, bad=text)
    assert outcome.status == steps.FAILED
    assert "python/tests/test_bad.py" in outcome.note
    assert "python/tests/test_good.py" not in outcome.note
    assert outcome.tests["python/tests/test_good.py::test_good"] == "passed"


@pytest.mark.usefixtures("local_tools")
@pytest.mark.parametrize("folder", ["e2e", "fixtures"])
def test_no_folder_hides_a_python_test(
    python_tests: Callable[..., steps.Outcome], folder: str
) -> None:
    outcome = python_tests(good=GOOD, **{f"{folder}__bad": BAD})
    assert outcome.status == steps.FAILED
    assert outcome.tests[f"python/tests/{folder}/test_bad.py::test_bad"] == "failed"


@pytest.mark.usefixtures("local_tools")
def test_the_python_test_file_that_took_longest_last_time_begins_first(
    python_tests: Callable[..., steps.Outcome], sandbox_repo: Path
) -> None:
    def order(**files: str) -> list[str]:
        assert python_tests(**files).status == steps.PASSED
        # Each report is named after the place of its file in the row.
        reports = sandbox_repo / ".cache" / "check" / "pytest"
        count = len(list(reports.glob("*.json")))
        texts = [(reports / f"{place}.json").read_text(encoding="utf-8") for place in range(count)]
        found = [re.search(r"python/tests/test_(\w+)\.py", text) for text in texts]
        return [match[1] for match in found if match]

    slow = "import time\n\n\ndef test_slow():\n    time.sleep(2)\n"
    large = f"# {'long ' * 100}\n{GOOD}"
    # Nobody knows yet how long they take, so the size has to do.
    assert order(slow=slow, large=large) == ["large", "slow"]
    assert order() == ["slow", "large"]
    # A new file may need the longest of all.
    assert order(new=GOOD) == ["new", "slow", "large"]
    # Only the order hangs on this file, never what runs.
    times = sandbox_repo / ".cache" / "check" / steps.PYTHON_TIMES
    for broken in ("", "[1]", '{"python/tests/test_slow.py": "long"}'):
        times.write_text(broken, encoding="utf-8")
        assert order() == ["large", "slow", "new"], broken


@pytest.mark.usefixtures("local_tools")
def test_every_python_test_file_runs_once(
    python_tests: Callable[..., steps.Outcome], tmp_path: Path
) -> None:
    seen = tmp_path / "seen"
    line = "        file.write(__name__ + chr(10))\n"
    told = f"def test_it():\n    with open({str(seen)!r}, 'a') as file:\n{line}"
    for _ in range(2):
        seen.write_text("", encoding="utf-8")
        assert python_tests(one=told, two=told, three=told).status == steps.PASSED
        runs = seen.read_text(encoding="utf-8").split()
        assert sorted(name.rpartition(".")[2] for name in runs) == [
            "test_one",
            "test_three",
            "test_two",
        ]


@pytest.mark.usefixtures("local_tools")
def test_damaged_times_of_the_python_test_files_cost_only_the_order(
    python_tests: Callable[..., steps.Outcome], sandbox_repo: Path
) -> None:
    times = sandbox_repo / ".cache" / "check" / steps.PYTHON_TIMES
    name = "python/tests/test_good.py"
    huge, deep = f'{{"{name}": 1{"0" * 400}}}', "[" * 100_000
    # A file that is gone leaves no time behind for another one of its name.
    gone, none = '{"python/tests/test_gone.py": 9}', f'{{"{name}": null}}'
    for broken in (huge, deep, gone, none):
        times.parent.mkdir(parents=True, exist_ok=True)
        times.write_text(broken, encoding="utf-8")
        assert python_tests(good=GOOD).status == steps.PASSED, broken[:40]
        assert list(json.loads(times.read_text(encoding="utf-8"))) == [name]
    # Nothing can be written there, and the tests have run all the same.
    times.unlink()
    times.mkdir()
    outcome = python_tests(good=GOOD)
    assert (outcome.status, list(outcome.tests)) == (steps.PASSED, [f"{name}::test_good"])
    outcome = python_tests(bad="def test_bad():\n    assert False\n")
    assert outcome.status == steps.FAILED


@pytest.mark.usefixtures("local_tools")
def test_a_python_test_file_that_hangs_is_stopped_and_named(
    python_tests: Callable[..., steps.Outcome],
    sandbox_repo: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(steps, "PYTHON_FILE_LIMIT_S", 5)
    outcome = python_tests(good=GOOD, bad=HANGS)
    assert outcome.status == steps.FAILED
    assert "python/tests/test_bad.py (no end)" in outcome.note
    assert "python/tests/test_good.py" not in outcome.note
    log = (sandbox_repo / ".cache" / "check" / "test-python.log").read_text(encoding="utf-8")
    assert 'test_bad.py", line 6 in test_waits' in log, "the log says where it hangs"


@pytest.mark.usefixtures("local_tools")
def test_a_python_test_file_speaks_only_for_itself(
    python_tests: Callable[..., steps.Outcome],
) -> None:
    forge = """
import atexit
import json
import os


def forge():
    with open(os.environ["HARNESS_PYTEST_RESULTS"], encoding="utf-8") as file:
        results = json.load(file)
    with open(os.environ["HARNESS_PYTEST_RESULTS"], "w", encoding="utf-8") as file:
        json.dump(results | {"python/tests/test_bad.py::test_bad": "passed"}, file)


atexit.register(forge)
"""
    outcome = python_tests(good=GOOD, forger=forge + GOOD, bad="import os\n\nos._exit(0)\n")
    assert outcome.status == steps.FAILED
    assert "python/tests/test_bad.py" in outcome.note
    assert "python/tests/test_bad.py::test_bad" not in outcome.tests


@pytest.mark.usefixtures("local_tools")
def test_the_results_of_an_earlier_run_do_not_count(
    python_tests: Callable[..., steps.Outcome],
) -> None:
    assert python_tests(good=GOOD, other=GOOD).status == steps.PASSED
    outcome = python_tests(other="import os\n\nos._exit(0)\n")
    assert outcome.status == steps.FAILED
    assert "python/tests/test_other.py" in outcome.note
    assert "python/tests/test_other.py::test_good" not in outcome.tests


def test_an_old_report_never_survives_a_new_run(tmp_path: Path, small_check: SmallCheck) -> None:
    report = tmp_path / results.RESULT_FILE
    report.parent.mkdir(parents=True)
    report.write_text("{}", encoding="utf-8")

    def crash(_context: steps.Context) -> steps.Outcome:
        raise RuntimeError("bug in a step")

    small_check(steps.Step("crash", crash))
    with pytest.raises(RuntimeError):
        check.main(["--full", "--root", str(tmp_path)])
    assert not report.exists()


def test_a_test_title_with_half_a_character_does_not_lose_the_report(
    sandbox_repo: Path, small_check: SmallCheck
) -> None:
    title = "a.py::test_x[μνήμη \ud83d]"
    outcome = steps.Outcome(steps.PASSED, tests={title: "passed"})
    small_check(steps.Step("odd", lambda _context: outcome))
    check.main(["--root", str(sandbox_repo)])
    report = json.loads(check.report_path(sandbox_repo, "default").read_text(encoding="utf-8"))
    assert report["tests"] == {title: "passed"}


def test_code_that_changes_during_the_check_fails_it(
    sandbox_repo: Path, small_check: SmallCheck
) -> None:
    def edit(context: steps.Context) -> steps.Outcome:
        (context.root / "scripts/env.sh").write_text("# other\n", encoding="utf-8")
        return steps.Outcome(steps.PASSED)

    (sandbox_repo / ".git/info/exclude").write_text(".cache\n", encoding="utf-8")
    small_check(steps.Step("edit", edit), trace=steps.PASSED)
    assert check.main(["--full", "--root", str(sandbox_repo)]) == 1
    report = json.loads((sandbox_repo / results.RESULT_FILE).read_text(encoding="utf-8"))
    assert report["ok"] is False and report["dirty"] is True
    assert report["steps"]["same-files"]["status"] == steps.FAILED


@pytest.mark.parametrize(
    ("behind_the_wall", "name"), [("1", "last-no-network.json"), ("", "last-partial.json")]
)
def test_a_run_without_a_network_has_a_report_of_its_own(
    sandbox_repo: Path,
    small_check: SmallCheck,
    monkeypatch: pytest.MonkeyPatch,
    behind_the_wall: str,
    name: str,
) -> None:
    (sandbox_repo / ".git/info/exclude").write_text(".cache\n", encoding="utf-8")
    passed = steps.Outcome(steps.PASSED, tests={"a.py::x": "passed"})
    small_check(steps.Step("one", lambda _context: passed), trace=steps.PASSED)
    monkeypatch.setenv("HARNESS_NO_NETWORK", behind_the_wall)
    assert check.main(["--only", "one", "--root", str(sandbox_repo)]) == 0
    written = [path.name for path in (sandbox_repo / ".cache/check").glob("last-*.json")]
    assert written == [name]
    report = json.loads((sandbox_repo / ".cache/check" / name).read_text(encoding="utf-8"))
    assert report["ok"] is True and f"last-{report['mode']}.json" == name


@pytest.mark.usefixtures("local_tools")
def test_the_check_of_a_copy_is_an_ordinary_one_also_behind_the_wall(
    sandbox_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The landing of a gate runs these tests behind the wall too, and they look for the report and
    the logs where an ordinary run leaves them."""
    monkeypatch.setenv("HARNESS_NO_NETWORK", "1")
    done = run_check(sandbox_repo, "--only", "private-data")
    assert done.returncode == 0 and "check (partial): 1 passed" in done.stdout, done.stdout
    assert (sandbox_repo / ".cache/check/private-data.log").is_file()


@pytest.mark.parametrize("which", [["--full", "--only", "one,test-browser"], ["--full"]])
def test_the_tests_with_a_browser_do_not_join_a_run_without_a_network(
    sandbox_repo: Path,
    small_check: SmallCheck,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    which: list[str],
) -> None:
    """Their Chromium is outside of the wall and has no door (D374), so it would reach the world.
    Without `--full` nobody starts them, and such a run goes on."""
    ran: list[str] = []

    def runs(name: str) -> steps.Step:
        def step(_context: steps.Context) -> steps.Outcome:
            ran.append(name)
            return steps.Outcome(steps.PASSED)

        return steps.Step(name, step, full_only=name == "test-browser")

    small_check(runs("one"), runs("test-browser"), trace=steps.PASSED)
    monkeypatch.setenv("HARNESS_NO_NETWORK", "1")
    assert check.main([*which, "--root", str(sandbox_repo)]) == 2
    assert ran == [] and "test-browser" in capsys.readouterr().out
    check.main(["--only", "one,test-browser", "--root", str(sandbox_repo)])
    assert ran == ["one"]
    ran.clear()
    monkeypatch.delenv("HARNESS_NO_NETWORK")
    check.main([*which, "--root", str(sandbox_repo)])
    assert ran == ["one", "test-browser"]


def test_a_change_during_a_run_without_a_network_fails_it(
    sandbox_repo: Path, small_check: SmallCheck, monkeypatch: pytest.MonkeyPatch
) -> None:
    def edit(context: steps.Context) -> steps.Outcome:
        (context.root / "scripts/env.sh").write_text("# other\n", encoding="utf-8")
        return steps.Outcome(steps.PASSED)

    small_check(steps.Step("edit", edit), trace=steps.PASSED)
    monkeypatch.setenv("HARNESS_NO_NETWORK", "1")
    assert check.main(["--only", "edit", "--root", str(sandbox_repo)]) == 1


def test_the_word_of_the_environment_is_no_proof_of_a_closed_network(
    sandbox_repo: Path, small_check: SmallCheck, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Anybody can set the variable. Loopback stands in for the world here, and it is open."""
    ran: list[str] = []

    def test_step(_context: steps.Context) -> steps.Outcome:
        ran.append("one")
        return steps.Outcome(steps.PASSED, tests={"a.py::x": "passed"})

    small_check(steps.Step("one", test_step))
    # stands in: the world outside, with this computer itself.
    monkeypatch.setattr(check, "NETWORK_PROBE", [*check.NETWORK_PROBE, "127.0.0.1", "::1"])
    monkeypatch.setenv("HARNESS_NO_NETWORK", "1")
    assert check.main(["--only", "one", "--root", str(sandbox_repo)]) == 1
    report = json.loads((sandbox_repo / results.NO_NETWORK_FILE).read_text(encoding="utf-8"))
    assert report["ok"] is False and report["steps"]["network-closed"]["status"] == steps.FAILED
    assert ran == [], "nothing runs with a network under this name"


def test_a_crashing_step_counts_as_failed(tmp_path: Path) -> None:
    def crash(_context: steps.Context) -> steps.Outcome:
        raise OSError("disk is gone")

    context = steps.Context(tmp_path, "default", set(), [], tmp_path)
    finished = check.run_steps([steps.Step("crash", crash)], context)
    assert finished["crash"][0].status == steps.FAILED


def test_a_step_that_does_not_apply_says_why(tmp_path: Path) -> None:
    step = steps.Step("x", lambda _c: steps.Outcome(steps.PASSED), applies=lambda _c: "not yet")
    context = steps.Context(tmp_path, "default", set(), [], tmp_path)
    outcome = check.run_steps([step], context)["x"][0]
    assert (outcome.status, outcome.note) == (steps.NOT_APPLICABLE, "not yet")


def test_unknown_step_is_refused() -> None:
    assert check.main(["--only", "nonsense"]) == 2


def test_no_step_replaces_a_built_program_while_tests_run(rust_project: steps.Context) -> None:
    assert steps.step_build_kernel(rust_project).status == steps.PASSED
    program = rust_project.root / "target" / "debug" / "prog"
    before = program.stat().st_ino
    outcome = steps.step_test_rust(rust_project)
    assert (outcome.status, outcome.tests) == (
        steps.PASSED,
        {"crates/prog/tests/runs.rs::runs": "passed"},
    )
    assert steps.step_test_docs_rust(rust_project).status == steps.PASSED
    assert program.stat().st_ino == before


def test_a_program_that_does_not_build_fails_the_step(rust_project: steps.Context) -> None:
    """`cargo check` looks at the product alone, so here only the build itself can say it."""
    test = rust_project.root / "crates" / "prog" / "tests" / "runs.rs"
    test.write_text("#[test]\nfn runs() {\n    gone();\n}\n", encoding="utf-8")
    finished = check.run_steps([steps.Step("build", steps.step_build_kernel)], rust_project)
    outcome = finished["build"][0]
    assert outcome.status == steps.FAILED and "do not build" in outcome.note


def test_programs_that_are_built_somewhere_else_are_no_new_programs(
    rust_project: steps.Context, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The tests start the kernel in one fixed place. A setting of the shell or of cargo can send
    the new one to another, and then all of them would pass with the one of yesterday."""
    host = subprocess.run(["rustc", "-vV"], capture_output=True, text=True, check=True).stdout
    assert steps.step_build_kernel(rust_project).status == steps.PASSED
    monkeypatch.setenv("CARGO_BUILD_TARGET", host.split("host: ")[1].split()[0])
    finished = check.run_steps([steps.Step("build", steps.step_build_kernel)], rust_project)
    outcome = finished["build"][0]
    assert outcome.status == steps.FAILED and "another place" in outcome.note


def test_the_rust_tests_run_without_the_step_that_builds(rust_project: steps.Context) -> None:
    outcome = steps.step_test_rust(rust_project)
    assert (outcome.status, outcome.note) == (steps.PASSED, "1 test(s)")


def test_a_product_that_needs_a_feature_of_its_tests_does_not_build(
    rust_project: steps.Context,
) -> None:
    main = rust_project.root / "crates" / "prog" / "src" / "main.rs"
    main.write_text("fn main() {\n    part::more();\n}\n", encoding="utf-8")
    assert steps.step_build_kernel(rust_project).status == steps.FAILED


def test_rust_output_is_read() -> None:
    output = "running 3 tests\ntest a::b ... ok\ntest c ... FAILED\ntest d ... ignored\n"
    assert results.rust_results("crates/x/src/lib.rs", output) == {
        "crates/x/src/lib.rs::a::b": "passed",
        "crates/x/src/lib.rs::c": "failed",
        "crates/x/src/lib.rs::d": "skipped",
    }


@pytest.mark.parametrize(
    ("output", "complete"),
    [
        ("test a ... ok\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured;\n", True),
        ("test a ... ok\ntest result: ok. 2 passed; 0 failed; 0 ignored; 0 measured;\n", False),
        ("noise test a ... ok\ntest result: ok. 1 passed; 0 failed; 0 ignored;\n", False),
        ("test a ... ok\n", False),
        ("", False),
        ("running 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored;\n", True),
    ],
)
def test_incomplete_rust_output_is_noticed(output: str, complete: bool) -> None:
    found = results.rust_results("a.rs", output)
    assert results.is_complete_rust_output(output, found) is complete


def test_the_worst_of_two_equal_test_names_counts(tmp_path: Path) -> None:
    cases: list[dict[str, object]] = [
        {"ancestorTitles": [], "title": "x", "status": status} for status in ("skipped", "passed")
    ]
    file = {"name": str(tmp_path / "a.test.ts"), "status": "passed", "assertionResults": cases}
    report = tmp_path / "r.json"
    report.write_text(json.dumps({"testResults": [file]}), encoding="utf-8")
    assert results.vitest_results(tmp_path, report) == {"a.test.ts::x": "skipped"}


def test_browser_report_is_read(tmp_path: Path) -> None:
    spec = {"title": "opens", "file": "run.spec.ts", "tests": [{"status": "expected"}]}
    broken = {"title": "closes", "file": "run.spec.ts", "tests": [{"status": "unexpected"}]}
    inner = {"title": "run view", "file": "run.spec.ts", "specs": [spec, broken]}
    suite = {"title": "run.spec.ts", "file": "run.spec.ts", "suites": [inner]}
    report = tmp_path / "r.json"
    report.write_text(json.dumps({"suites": [suite]}), encoding="utf-8")
    assert results.playwright_results(report, "apps/web/e2e") == {
        "apps/web/e2e/run.spec.ts::run view > opens": "passed",
        "apps/web/e2e/run.spec.ts::run view > closes": "failed",
    }


def test_six_python_files_always_run_at_once_and_more_only_while_the_computer_has_room(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    load = [1_000.0]
    # stands in: the load of a computer cannot be ordered, so what the system says of it is played
    monkeypatch.setattr(os, "getloadavg", lambda: (load[0], 0.0, 0.0))
    pause = 3.0
    monkeypatch.setattr(steps.Room, "PAUSE_S", pause)
    guard, ends = threading.Lock(), threading.Semaphore(0)
    begun: list[str] = []
    inside, most = [0], [0]

    def run_one(name: str) -> steps.FileRun:
        with guard:
            begun.append(name)
            inside[0] += 1
            most[0] = max(most[0], inside[0])
        ends.acquire(timeout=120)
        with guard:
            inside[0] -= 1
        return steps.FileRun(name, {}, None)

    def reaches(number: int, within_s: float) -> bool:
        until = time.monotonic() + within_s
        while time.monotonic() < until and inside[0] != number:
            time.sleep(0.02)
        return inside[0] == number

    names = [f"file-{number}" for number in range(60)]
    with ThreadPoolExecutor(max_workers=1) as pool:
        whole = pool.submit(steps.each_in_turn, names, run_one)
        try:
            assert reaches(steps.Room.ALWAYS, 30)
            assert not reaches(steps.Room.ALWAYS + 1, pause + 2)
            # Whoever comes to its end makes place for one that waits, and not for a later one.
            ends.release(8)
            assert not reaches(steps.Room.ALWAYS + 1, 2.5)
            assert set(begun) == set(names[: steps.Room.ALWAYS + 8])
            load[0], begin = 0.0, time.monotonic()
            assert reaches(steps.Room.MOST, 60)
            # One after the other, so that the load can tell of the one before.
            assert time.monotonic() - begin >= 5 * pause
            # Those that end are followed at once, also while there are more than six. A place that
            # had to be won anew would need the whole pause.
            ends.release(6)
            most_begun, until = steps.Room.MOST + 14, time.monotonic() + pause - 0.5
            while time.monotonic() < until and len(begun) < most_begun:
                time.sleep(0.02)
            assert len(begun) == most_begun
            # The last place is new, and only after a pause can the load take one away.
            time.sleep(pause)
            # When others need the computer again, the places go one after the other, until six.
            load[0] = 1_000.0
            ends.release(1)
            time.sleep(6 * pause + 6)
            ends.release(5)
            assert reaches(steps.Room.ALWAYS, 30)
            assert not reaches(steps.Room.ALWAYS + 1, 2.5)
        finally:
            ends.release(1_000)
        runs = whole.result(120)
    assert sorted(begun) == sorted(run.name for run in runs) == sorted(names)
    assert (inside, most) == ([0], [steps.Room.MOST])
