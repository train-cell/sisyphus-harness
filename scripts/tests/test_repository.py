"""Files, rules and settings that every contributor relies on (plan §16, §17, §19.6)."""

import json
import re
import subprocess
import sys
import time
import tomllib
from pathlib import Path

import pytest
from harness_dev import signoff

REPO = Path(__file__).resolve().parents[2]
DOCUMENTS = (
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "README.md",
    "ARCHITECTURE.md",
    "CONTRIBUTING.md",
    "GOVERNANCE.md",
    "CHANGELOG.md",
    "CODE_OF_CONDUCT.md",
    "SECURITY.md",
    ".github/CODEOWNERS",
    "reuse/MANIFEST.toml",
    "docs/PLAN.md",
    "docs/EVIDENCE-LEDGER.md",
    "docs/HANDOFF.md",
    "docs/DECISIONS.md",
)


def text_of(name: str) -> str:
    return (REPO / name).read_text(encoding="utf-8")


def test_required_documents_exist() -> None:
    assert [name for name in DOCUMENTS if len(text_of(name)) < 100] == []
    assert "MIT License" in text_of("LICENSE")
    assert "private" in text_of("SECURITY.md")


def test_readme_states_independence() -> None:
    readme = " ".join(text_of("README.md").split())
    assert "independent personal project" in readme
    assert "not a competing product and is not affiliated with any provider" in readme


def test_issue_form_asks_for_cleaned_diagnostics() -> None:
    form = text_of(".github/ISSUE_TEMPLATE/problem.yml")
    assert "Cleaned diagnostics" in form and form.count("required: true") >= 5


def test_ci_is_read_only_pinned_and_without_secrets() -> None:
    for path in sorted((REPO / ".github/workflows").glob("*.yml")):
        workflow = path.read_text(encoding="utf-8")
        assert "permissions:\n  contents: read" in workflow
        # A job could give itself more than the file does.
        assert workflow.count("permissions:") == 1
        assert "secrets." not in workflow and "pull_request_target" not in workflow
        uses = re.findall(r"uses: (\S+)", workflow)
        assert uses and all(re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", name) for name in uses)
        assert "persist-credentials: false" in workflow


def test_a_run_of_the_tests_names_what_failed_and_what_did_not_run(tmp_path: Path) -> None:
    for name, body in {"bad": "assert False", "gone": "pytest.skip('no such thing')"}.items():
        text = f"import pytest\n\ndef test_{name}() -> None:\n    {body}\n"
        (tmp_path / f"test_{name}.py").write_text(text, encoding="utf-8")
    words = ["-c", str(REPO / "pyproject.toml"), "--rootdir", str(tmp_path), str(tmp_path)]
    base = ["--basetemp", str(tmp_path / "base")]
    run = [sys.executable, "-m", "pytest", *words, *base]
    said = subprocess.run(run, cwd=tmp_path, check=False, capture_output=True, text=True).stdout
    assert re.search(r"^FAILED test_bad\.py::test_bad", said, re.M), said
    assert re.search(r"^SKIPPED .*no such thing$", said, re.M), said


def test_only_a_computer_of_github_asks_for_a_kernel_of_a_release() -> None:
    """Such a kernel writes into the keychain of whoever starts it. So no script of ours asks for
    the two tests that build one, and whoever leaves them out reads it."""
    switch = "HARNESS_RELEASE_KERNEL"
    workflow = text_of(".github/workflows/ci.yml")
    step = workflow[workflow.index("- name: Check\n") : workflow.index("- name: Keep the logs")]
    assert workflow.count(switch) == step.count(f"{switch}: build\n") == 1
    asked = ["git", "-C", str(REPO), "grep", "-l", switch, "--", ".", ":!docs"]
    named = subprocess.run(asked, check=True, capture_output=True, text=True).stdout.split()
    own = "scripts/tests/test_repository.py"
    assert named == [".github/workflows/ci.yml", "packaging/tests/test_release.py", own]


def test_the_check_on_windows_begins_by_hand_and_needs_nothing_new() -> None:
    """A private repository pays for these computers, and `ci.yml` has every action already."""
    windows, main = (text_of(f".github/workflows/{name}.yml") for name in ("windows", "ci"))
    began = windows[windows.index("\non:\n") : windows.index("\npermissions:")]
    assert began.split() == ["on:", "workflow_dispatch:"]
    actions = set(re.findall(r"uses: (\S+)", windows))
    assert actions and actions <= set(re.findall(r"uses: (\S+)", main))
    toolchain = r"toolchain: (\S+)"
    assert re.findall(toolchain, windows) == re.findall(toolchain, main)
    # Without the tests it would say nothing, and `--locked` keeps the versions that were read.
    assert re.findall(r"run: (.+)", windows) == [
        "cargo clippy --locked -p harness-trust --lib --profile test -- -D warnings",
        "cargo test --locked -p harness-trust --lib",
    ]


def test_ci_has_the_python_that_the_scripts_call() -> None:
    """Hook, seal and landing run `python3.12` without uv; not every CI image has it."""
    workflow = text_of(".github/workflows/ci.yml")
    assert re.search(
        r'uses: actions/setup-python@.*\n\s+with:\n\s+python-version: "3\.12"', workflow
    )
    assert workflow.index("actions/setup-python@") < workflow.index("scripts/setup.sh")


def test_ci_checks_the_sign_off_of_pull_requests() -> None:
    workflow = text_of(".github/workflows/ci.yml")
    step = workflow[workflow.index("- name: Sign-off") : workflow.index("scripts/setup.sh")]
    assert "if: github.event_name == 'pull_request'" in step
    assert 'signoff.py "$BASE" "$HEAD"' in step
    assert "git commit -s" in text_of("CONTRIBUTING.md")


def commit_as(root: Path, author: str, message: str) -> str:
    who = ["-c", f"user.name={author}", "-c", f"user.email={author}@example.com"]
    subprocess.run(
        ["git", "-C", str(root), *who, "commit", "-q", "--allow-empty", "-m", message], check=True
    )
    done = subprocess.run(
        ["git", "-C", str(root), "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


@pytest.mark.parametrize(
    ("message", "signed"),
    [
        ("work\n\nSigned-off-by: Ada <ada@example.com>", True),
        ("work\n\nCo-Authored-By: X <x@example.com>\nSigned-off-by: Ada <ADA@example.com>", True),
        ("work", False),
        ("work\n\nSigned-off-by: Bob <bob@example.com>", False),
        ("work Signed-off-by: Ada <ada@example.com>", False),
        ("work\n\nI never wrote\nSigned-off-by:\n\nand more text", False),
    ],
)
def test_a_commit_needs_the_sign_off_of_its_author(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str], message: str, signed: bool
) -> None:
    base = commit_as(sandbox_repo, "someone", "older work without a sign-off")
    commit_as(sandbox_repo, "ada", "first\n\nSigned-off-by: Ada <ada@example.com>")
    head = commit_as(sandbox_repo, "ada", message)
    code = signoff.main([base, head, "--root", str(sandbox_repo)])
    printed = capsys.readouterr().out
    assert code == (0 if signed else 1)
    assert (head[:12] in printed) is not signed and "@" not in printed


def test_a_sign_off_check_without_commits_is_not_a_pass(sandbox_repo: Path) -> None:
    head = commit_as(sandbox_repo, "ada", "x")
    assert signoff.main([head, head, "--root", str(sandbox_repo)]) == 2
    assert signoff.main(["0" * 40, head, "--root", str(sandbox_repo)]) == 2


def test_supported_systems_are_public_and_honest() -> None:
    text = text_of("CONTRIBUTING.md")
    table = text[text.index("## Supported systems") :].split("\n## ")[0]
    rows = {line.split("|")[1].strip(): line for line in table.splitlines() if line.startswith("|")}
    assert "Tested" in rows["macOS on Apple Silicon"]
    assert "untested" in rows["Linux"] and "optional" in rows["Windows"]
    assert "Maintainer" in text_of("GOVERNANCE.md")


def test_pull_requests_by_programs_have_rules() -> None:
    assert "written by a program" in text_of(".github/PULL_REQUEST_TEMPLATE.md")
    assert re.search(r"at most two pull requests per author", text_of("GOVERNANCE.md"))
    assert "link one reproduced problem" in " ".join(text_of("CONTRIBUTING.md").split())


def block_of(text: str, key: str) -> list[str]:
    match = re.search(rf"(?m)^{key}:(.*)\n((?:[ -].*\n?)*)", text)
    assert match, f"{key} is missing"
    return [line for line in match.group(2).splitlines() if line.strip()]


def test_packages_run_no_code_during_the_install_without_a_reason() -> None:
    text = text_of("pnpm-workspace.yaml")
    assert "strictDepBuilds: true" in text
    assert all("#" in line for line in block_of(text, "allowBuilds"))


def test_the_checks_of_new_packages_are_never_switched_off() -> None:
    """New releases wait one day without exceptions, and the lockfile is always verified."""
    found = re.findall(r"(?m)^minimumReleaseAge\w*:.*$", text_of("pnpm-workspace.yaml"))
    assert found == ["minimumReleaseAge: 1440"]
    names = ["scripts/env.sh", "scripts/setup.sh", "scripts/worktree.sh", "scripts/land.sh"]
    names.append(".github/workflows/ci.yml")
    switches = re.compile(r"trust-?lockfile|minimum-?_?release-?_?age", re.IGNORECASE)
    assert not [name for name in names if switches.search(text_of(name))]
    assert not (REPO / ".npmrc").exists()


def test_tests_run_in_one_fixed_time_zone() -> None:
    assert time.tzname[0] == "UTC" and time.localtime(0).tm_hour == 0


def test_the_type_check_leaves_out_no_code_of_ours() -> None:
    """The patterns are searched anywhere in a path, so each one must start at the top."""
    patterns = tomllib.loads(text_of("pyproject.toml"))["tool"]["mypy"]["exclude"]
    ours = ("python/harness_x/vendor_api.py", "python/harness_evals/a.py", "scripts/vendor.py")
    assert not [name for name in ours for item in patterns if re.search(item, name)]
    assert any(re.search(item, "vendor/x/a.py") for item in patterns)


def test_caches_stay_in_the_project() -> None:
    names = (
        "CARGO_HOME",
        "CARGO_TARGET_DIR",
        "UV_CACHE_DIR",
        "PLAYWRIGHT_BROWSERS_PATH",
        "pnpm_config_store_dir",
        "pnpm_config_cache_dir",
        "UV_PROJECT_ENVIRONMENT",
    )
    show = " ".join(f'"${name}"' for name in names)
    command = f'source scripts/env.sh && printf "%s\\n" "$HARNESS_SHARED_CACHE" {show}'
    done = subprocess.run(
        ["bash", "-c", command], cwd=REPO, capture_output=True, text=True, check=True
    )
    shared, *folders = done.stdout.splitlines()
    assert shared.endswith("/.cache")
    allowed = (Path(shared), REPO.resolve())
    assert len(folders) == len(names)
    assert all(any(Path(f).is_relative_to(base) for base in allowed) for f in folders)


def test_direct_dependencies_have_exact_versions() -> None:
    loose: list[str] = []
    for path in [REPO / "package.json", *REPO.glob("packages/*/package.json")]:
        data = json.loads(path.read_text(encoding="utf-8"))
        for group in ("dependencies", "devDependencies"):
            loose += [
                f"{path.parent.name}:{name}"
                for name, version in data.get(group, {}).items()
                if not re.fullmatch(r"\d+\.\d+\.\d+(-[\w.]+)?|workspace:\*", version)
            ]
    project = tomllib.loads(text_of("pyproject.toml"))
    python = [*project["project"]["dependencies"], *project["dependency-groups"]["dev"]]
    loose += [item for item in python if "==" not in item]
    rust = tomllib.loads(text_of("Cargo.toml"))["workspace"].get("dependencies", {})
    for name, value in rust.items():
        version = value if isinstance(value, str) else value.get("version", "=path")
        if not version.startswith("="):
            loose.append(name)
    assert loose == []
    assert all((REPO / name).is_file() for name in ("Cargo.lock", "pnpm-lock.yaml", "uv.lock"))


def test_nothing_private_is_tracked() -> None:
    listing = subprocess.run(
        ["git", "ls-files"], cwd=REPO, capture_output=True, text=True, check=True
    ).stdout.splitlines()
    assert not [name for name in listing if name.endswith(".local.md") or "/.cache/" in name]
