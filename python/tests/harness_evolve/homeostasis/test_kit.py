"""The conformance kit refuses trivial generated tests (plan §11.5 G3). The kit is the one in
`packages/organ-sdk`; it is run as a program, with its own kernel, and its report is read."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

KIT = REPO_ROOT / "packages" / "organ-sdk" / "src" / "cli.ts"
TEMPLATE = REPO_ROOT / "templates" / "organs" / "tokenizer_template"
# The kit starts a kernel for each check, so it takes minutes on a slow machine.
KIT_PATIENCE_S = 600
# The code that the kit's fixed probe refuses every input with (`PROBE_CODE` in check.ts).
PROBE_CODE = "ERR_PROBE"


def _kit(folder: Path) -> tuple[int, dict[str, Any], str]:
    """Runs the kit on a folder; returns its exit code, its report and its stderr."""
    env = {**os.environ, "HARNESS_KERNEL_BIN": str(kernel_binary())}
    done = subprocess.run(
        ["node", str(KIT), "check", str(folder)],
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=KIT_PATIENCE_S,
    )
    report: dict[str, Any] = json.loads(done.stdout) if done.stdout.strip() else {}
    return done.returncode, report, done.stderr


def _named(report: dict[str, Any], name: str) -> dict[str, Any]:
    found: list[dict[str, Any]] = [check for check in report["checks"] if check["id"] == name]
    assert len(found) == 1, f"the report has no check {name!r}"
    return found[0]


def _copy_of_template(into: Path) -> Path:
    folder = into / "tokenizer-template"
    shutil.copytree(TEMPLATE, folder)
    return folder


def test_the_template_negative_cases_are_counted_and_refused() -> None:
    with tempfile.TemporaryDirectory(prefix="homeo-kit-") as where:
        folder = _copy_of_template(Path(where))
        _, report, _ = _kit(folder)
    assert report["negative_trivial"] == 0
    assert report["negative_total"] >= 10
    assert report["negative_refused"] == report["negative_total"]
    assert _named(report, "negative_battery")["ok"] is True


def test_a_plugin_whose_cases_pass_whatever_it_does_is_refused() -> None:
    """Every case says the code that the kit's fixed probe gives, so the controls match each case
    and the cases count for nothing: the plugin holds no counted negative case, and is refused."""
    with tempfile.TemporaryDirectory(prefix="homeo-kit-") as where:
        folder = Path(where) / "trivial-generated"
        shutil.copytree(TEMPLATE, folder)
        organ = json.loads((folder / "organ.json").read_text(encoding="utf-8"))
        organ["organ_id"] = "trivial-generated"
        (folder / "organ.json").write_text(json.dumps(organ, ensure_ascii=False), encoding="utf-8")
        # The program refuses nothing: it accepts every input, so the cases are not met by it.
        # Its own test reads the README and passes whatever the program does.
        (folder / "entry.mjs").write_text("export {};\n", encoding="utf-8")
        cases = {
            "positive": [{"case_id": "p-1", "input": {"text": "accepted"}}],
            "negative": [
                {"case_id": f"t-{number}", "input": {"text": str(number)}, "refuse": PROBE_CODE}
                for number in range(10)
            ],
        }
        (folder / "cases.json").write_text(json.dumps(cases), encoding="utf-8")
        code, report, stderr = _kit(folder)
    assert code == 1, stderr
    # The file is well formed, so only the trivial cases refuse the plugin.
    assert _named(report, "cases_file")["ok"] is True
    assert report["negative_total"] == 0
    assert report["negative_trivial"] == 10
    assert _named(report, "negative_minimum")["ok"] is False
    assert _named(report, "negative_minimum")["code"] == "ERR_TOO_FEW_NEGATIVE"
