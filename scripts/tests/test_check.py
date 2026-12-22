"""`scripts/check.sh` fails on every planted problem and names the step that found it."""

import json
import os
import subprocess
from pathlib import Path

import pytest
from harness_dev import check, results
from harness_dev.repo import CheckError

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


def run_check(root: Path, *args: str) -> "subprocess.CompletedProcess[str]":
    """Run the real script of the copy with this environment's tools."""
    environment = {**os.environ, "UV_PROJECT_ENVIRONMENT": str(REPO / ".venv")}
    for name in (".venv", "node_modules"):
        if not (root / name).exists():
            (root / name).symlink_to(REPO / name)
    exclude = root / ".git" / "info" / "exclude"
    exclude.write_text(".venv\nnode_modules\n.cache\n", encoding="utf-8")
    return subprocess.run(
        [str(REPO / ".venv/bin/python"), str(root / "scripts/harness_dev/check.py"), *args],
        cwd=root,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.fixture
def local_tools(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """In the copy there is no project to sync, so `uv run X` becomes X from this environment."""
    folder = tmp_path / "bin"
    folder.mkdir()
    fake = folder / "uv"
    fake.write_text(
        "#!/bin/sh\n# drops: run --frozen --offline\nshift 3\n"
        f'tool="$1"; shift\nexec "{REPO}/.venv/bin/$tool" "$@"\n',
        encoding="utf-8",
    )
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{folder}:{os.environ['PATH']}")
    monkeypatch.setenv("PYTHONPATH", "python")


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


def test_forbidden_license_in_an_installed_package_fails(tmp_path: Path) -> None:
    import licenses

    folder = tmp_path / "node_modules/.pnpm/bad@1.0.0/node_modules/bad"
    folder.mkdir(parents=True)
    (tmp_path / "package.json").write_text("{}", encoding="utf-8")
    package = {"name": "bad", "version": "1.0.0", "license": "AGPL-3.0-only"}
    (folder / "package.json").write_text(json.dumps(package), encoding="utf-8")
    policy = licenses.LicensePolicy.load(REPO / "policy/licenses.toml")
    problems = licenses.check_packages(licenses.npm_packages(tmp_path), policy)
    assert problems == ["npm:bad@1.0.0: license 'AGPL-3.0-only' is not allowed"]


def test_missing_installation_is_not_a_pass(tmp_path: Path) -> None:
    import licenses

    (tmp_path / "package.json").write_text("{}", encoding="utf-8")
    with pytest.raises(CheckError):
        licenses.npm_packages(tmp_path)


@pytest.mark.parametrize(
    ("names", "expected"),
    [
        (["docs/PLAN.md"], set()),
        (["crates/a/src/lib.rs"], {"rust"}),
        (["packages/a/src/a.ts"], {"typescript"}),
        (["python/a/b.py"], {"python"}),
        (["uv.lock", "Cargo.lock"], {"python", "rust"}),
        (["schemas/run.schema.json"], {"python", "rust", "typescript"}),
    ],
)
def test_changed_mode_picks_the_languages(names: list[str], expected: set[str]) -> None:
    assert check.languages_of(names) == expected


def test_a_crashing_step_counts_as_failed(tmp_path: Path) -> None:
    def crash(_context: check.Context) -> check.Outcome:
        raise OSError("disk is gone")

    context = check.Context(tmp_path, "default", set(), [], tmp_path)
    finished = check.run_steps([check.Step("crash", crash)], context)
    assert finished["crash"][0].status == check.FAILED


def test_a_step_that_does_not_apply_says_why(tmp_path: Path) -> None:
    step = check.Step("x", lambda _c: check.Outcome(check.PASSED), applies=lambda _c: "not yet")
    context = check.Context(tmp_path, "default", set(), [], tmp_path)
    outcome = check.run_steps([step], context)["x"][0]
    assert (outcome.status, outcome.note) == (check.NOT_APPLICABLE, "not yet")


def test_unknown_step_is_refused() -> None:
    assert check.main(["--only", "nonsense"]) == 2


def test_rust_output_is_read() -> None:
    output = "running 3 tests\ntest a::b ... ok\ntest c ... FAILED\ntest d ... ignored\n"
    assert results.rust_results("crates/x/src/lib.rs", output) == {
        "crates/x/src/lib.rs::a::b": "passed",
        "crates/x/src/lib.rs::c": "failed",
        "crates/x/src/lib.rs::d": "skipped",
    }


def test_browser_report_is_read(tmp_path: Path) -> None:
    spec = {"title": "opens", "file": "run.spec.ts", "tests": [{"status": "expected"}]}
    broken = {"title": "closes", "file": "run.spec.ts", "tests": [{"status": "unexpected"}]}
    inner = {"title": "run view", "file": "run.spec.ts", "specs": [spec, broken]}
    suite = {"title": "run.spec.ts", "file": "run.spec.ts", "suites": [inner]}
    report = tmp_path / "r.json"
    report.write_text(json.dumps({"suites": [suite]}), encoding="utf-8")
    assert results.playwright_results(tmp_path, report, "apps/web/e2e") == {
        "apps/web/e2e/run.spec.ts::run view > opens": "passed",
        "apps/web/e2e/run.spec.ts::run view > closes": "failed",
    }
