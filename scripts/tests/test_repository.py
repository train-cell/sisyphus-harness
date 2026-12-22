"""Files, rules and settings that every contributor relies on (plan §16, §17, §19.6)."""

import json
import re
import subprocess
import tomllib
from pathlib import Path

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
        assert "secrets." not in workflow and "pull_request_target" not in workflow
        uses = re.findall(r"uses: (\S+)", workflow)
        assert uses and all(re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", name) for name in uses)
        assert "persist-credentials: false" in workflow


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
