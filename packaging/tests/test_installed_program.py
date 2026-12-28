"""The installed program at work: the whole archive, installed by the kit that lies beside it, far
from the checkout (plan section 16.6, card M8.1, review points 1 and 15).

Only its kernel is another one than in a release: it was built for tests, so it keeps no secret in
the keychain of whoever runs this."""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import urllib.request
from pathlib import Path

import pytest
from conftest_archive import whole_release
from contents import Member, Refused, command_name
from installed import Computer
from parts import check_names_nobody
from played import MODEL_ID, played_model, says, set_up

from conftest import ROOT, short_home


def test_the_command_says_its_version_and_its_help(computer: Computer) -> None:
    for words in (("--help",), ("web", "--help"), ("learn", "--help")):
        done = computer.run(*words)
        assert done.returncode == 0 and done.stdout, done.stderr


def test_the_doctor_finds_the_kernel_of_the_installation(computer: Computer) -> None:
    done = computer.run("doctor", "--json")
    assert '"kernel"' in done.stdout, (done.stdout, done.stderr)
    assert "cargo build" not in done.stdout


def test_the_demo_plays_to_its_end_without_a_network(computer: Computer) -> None:
    done = computer.run("demo", "--offline")
    assert done.returncode == 0, (done.stdout[-600:], done.stderr[-600:])


def test_the_studio_opens_from_the_installed_program(computer: Computer) -> None:
    server = subprocess.Popen(
        computer.command("web", "--port", "0"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=computer.environment,
        cwd=computer.life.person,
    )
    try:
        assert server.stdout is not None and server.stderr is not None
        found = re.search(r"http://127\.0\.0\.1:\d+", server.stdout.readline())
        assert found is not None, server.stderr.read()
        address = found.group(0)
        with urllib.request.urlopen(f"{address}/", timeout=30) as answer:
            page = answer.read().decode("utf-8")
        assets = re.findall(r'(?:src|href)="(/assets/[^"]+)"', page)
        assert len(assets) >= 2, page
        for asset in assets:
            with urllib.request.urlopen(f"{address}{asset}", timeout=30) as answer:
                sent = answer.read()
            built = (computer.version / "apps" / "web" / "dist" / asset.lstrip("/")).read_bytes()
            assert answer.status == 200 and sent and sent == built, asset
    finally:
        server.send_signal(signal.SIGINT)
        out, err = server.communicate(timeout=60)
    assert server.returncode == 0, (out, err)


def test_the_installed_server_reads_the_studio_and_the_phone(computer: Computer) -> None:
    """The phone's page is a second build beside the Studio's, in its own folder under `m`: the
    installed server reads both from the folder of the page, and serves what it reads."""
    script = """
import { PAGE_FOLDER, PHONE_START, START, readPage } from "./packages/bff/src/page.ts";
const page = await readPage(PAGE_FOLDER);
console.log(JSON.stringify({ studio: page.has(START), phone: page.has(PHONE_START) }));
"""
    node = computer.version / ".venv" / "bin" / "node"
    done = subprocess.run(
        [str(node), "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        env=computer.environment,
        cwd=computer.version,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout) == {"studio": True, "phone": True}


def test_the_voice_program_of_the_installation_answers_a_status_request(
    computer: Computer, tmp_path: Path
) -> None:
    """`python -m harness_voice` reads one JSON request on each line and answers on the next one. A
    status starts no model, so it answers on a home without any: the sidecar of the installation
    works, and says what is missing (M8.1 row 10)."""
    request = json.dumps({"id": "1", "op": "status"}) + "\n"
    # The kernel has made the home before anybody asks for the voice.
    home = tmp_path / "voice"
    home.mkdir(mode=0o700)
    done = subprocess.run(
        [
            str(computer.version / ".venv" / "bin" / "python"),
            "-m",
            "harness_voice",
            "--app-home",
            str(home),
        ],
        input=request,
        capture_output=True,
        text=True,
        env=computer.environment,
        cwd=computer.life.person,
        timeout=300,
        check=False,
    )
    assert done.returncode == 0, (done.stdout[-600:], done.stderr[-600:])
    answer = json.loads(done.stdout.splitlines()[0])
    assert answer["id"] == "1" and "ok" in answer, answer
    assert "hearing" in answer["ok"] and "speech" in answer["ok"], answer


def test_an_installed_program_says_it_has_no_checkout_before_it_asks_the_kernel(
    computer: Computer, tmp_path: Path
) -> None:
    """`core`, `bundle` and `overlay` need the git checkout of the program. Without one they stop at
    once with the reason, and the kernel is not asked: its home here has no kernel at all
    (M8.1-R38)."""
    home = tmp_path / "home"
    asked = {
        "core": [
            "core",
            "--case",
            "c",
            "--arm",
            "a.json",
            "--path",
            "python",
            "--author",
            "w.json",
        ],
        "bundle": ["bundle", "--candidate", "c"],
        "overlay": ["overlay", "status", "--checkout", str(computer.version)],
    }
    for command, words in asked.items():
        done = python_of(computer, "-m", "harness_evolve", *words, "--app-home", str(home))
        assert done.returncode == 1, (command, done.stdout, done.stderr)
        assert "ERR_NO_CHECKOUT" in done.stderr and "git checkout" in done.stderr, done.stderr
        assert "connect" not in done.stderr.lower(), done.stderr


@pytest.mark.parametrize(
    ("language", "says"),
    [
        ("en_US.UTF-8", "this needs a git checkout"),
        ("el_GR.UTF-8", "αυτό χρειάζεται ένα git checkout"),
    ],
)
def test_the_overlay_says_what_it_needs_before_it_begins_a_home(
    computer: Computer, language: str, says: str
) -> None:
    home = short_home() / "home"
    env = {**computer.environment, "LANG": language, "APP_HOME": str(home)}
    for words in (("overlay",), ("overlay", "update", "--from", "nowhere", "--yes")):
        done = computer.run(*words, env=env)
        assert done.returncode == 6 and says in done.stderr, (words, done.stderr)
        assert "docs/guides/INSTALL.md" in done.stderr
    assert not home.exists()


def test_the_formula_puts_the_same_program_together(
    release_folder: Path, computer: Computer, tmp_path: Path
) -> None:
    dist = whole_release(release_folder)[1]
    unpacked, prefix = tmp_path / "unpacked", tmp_path / "prefix"
    unpacked.mkdir()
    subprocess.run(["/usr/bin/tar", "-xzf", dist["archive"], "-C", unpacked], check=True)
    # The names that Homebrew has in its own folders.
    runtimes, venv = tmp_path / "opt", computer.version / ".venv" / "bin"
    runtimes.mkdir()
    (runtimes / "node").symlink_to((venv / "node").resolve())
    (runtimes / "python3.12").symlink_to((venv / "python").resolve())
    stand_in = Path(__file__).with_name("homebrew_stand_in.rb")
    done = subprocess.run(
        ["/usr/bin/ruby", stand_in, dist["formula"], prefix, runtimes, runtimes],
        capture_output=True,
        text=True,
        cwd=unpacked,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    ours, theirs = computer.version, prefix / "libexec"
    for folder, names, files in os.walk(ours):
        # Python writes them when it runs a module for the first time. They are not of the release.
        names[:] = [name for name in names if name != "__pycache__"]
        inside = Path(folder).relative_to(ours)
        missing = [name for name in files if not (theirs / inside / name).exists()]
        assert not missing, (inside, missing)
    demo = subprocess.run(
        [prefix / "bin" / command_name(), "demo", "--offline"],
        capture_output=True,
        text=True,
        env=computer.environment,
        cwd=computer.life.person,
        timeout=300,
        check=False,
    )
    assert demo.returncode == 0, (demo.stdout[-600:], demo.stderr[-600:])


def test_the_python_programs_find_the_packages_of_the_installation(computer: Computer) -> None:
    python = computer.version / ".venv" / "bin" / "python"
    names = sorted(path.name for path in (computer.version / "python").iterdir())
    assert len(names) >= 6
    text = f"import pydantic, yaml, {', '.join(names)}; print({names[0]}.__file__)"
    done = subprocess.run(
        [str(python), "-c", text],
        capture_output=True,
        text=True,
        env=computer.environment,
        cwd=computer.life.person,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert Path(done.stdout.strip()).is_relative_to(computer.version)


def test_every_library_that_a_python_program_names_is_there(computer: Computer) -> None:
    """Each `import` of each file, also one inside of a function, asked of the installed Python."""
    script = """
import ast, importlib.util, json, pathlib
asked = {}
for path in sorted(pathlib.Path("python").rglob("*.py")):
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        names = [one.name for one in node.names] if isinstance(node, ast.Import) else []
        if isinstance(node, ast.ImportFrom) and node.level == 0:
            names = [node.module]
        for name in names:
            asked.setdefault(name.partition(".")[0], str(path))
missing = {name: path for name, path in asked.items() if importlib.util.find_spec(name) is None}
print(json.dumps({"asked": len(asked), "missing": missing}))
"""
    python = computer.version / ".venv" / "bin" / "python"
    done = subprocess.run(
        [str(python), "-c", script],
        capture_output=True,
        text=True,
        env=computer.environment,
        cwd=computer.version,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert said["asked"] > 50 and said["missing"] == {}


def test_every_part_of_the_installed_python_can_be_loaded(computer: Computer) -> None:
    """An `import` that is there in the checkout alone breaks the program at its first line, and the
    name of its package can be right all the same."""
    script = """
import importlib, json, pathlib, sys
root = pathlib.Path("python").resolve()
broken, loaded = {}, 0
for path in sorted(root.rglob("*.py")):
    name = ".".join(path.relative_to(root).with_suffix("").parts).removesuffix(".__init__")
    try:
        importlib.import_module(name)
        loaded += 1
    except Exception as problem:
        broken[name] = f"{type(problem).__name__}: {problem}"
print(json.dumps({"loaded": loaded, "broken": broken}))
"""
    done = python_of(computer, "-c", f"import os; os.chdir({str(computer.version)!r})\n{script}")
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout.splitlines()[-1])
    assert said["loaded"] > 200 and said["broken"] == {}, said


def python_of(computer: Computer, *words: str) -> subprocess.CompletedProcess[str]:
    """The Python of the installation, as the program starts its own parts with it: the folder of
    its Node comes behind the PATH (`askPython` in packages/cli/src/trials/python.ts)."""
    node = (computer.version / ".venv" / "bin" / "node").resolve()
    path = f"{computer.environment['PATH']}:{node.parent}"
    return subprocess.run(
        [str(computer.version / ".venv" / "bin" / "python"), *words],
        capture_output=True,
        text=True,
        env={**computer.environment, "PATH": path},
        cwd=computer.life.person,
        timeout=600,
        check=False,
    )


def test_the_program_has_the_tasks_on_which_it_tries_a_change_of_itself(
    computer: Computer,
) -> None:
    """Without them it could propose a change and never judge one, and only the first change of a
    person would show it."""
    script = """
import json
from harness_evolve.prove.tasks import GENERATOR
from harness_evolve.suites import tasks_in
print(json.dumps([tasks_in(), GENERATOR.is_file()]))
"""
    done = python_of(computer, "-c", script)
    assert done.returncode == 0, done.stderr
    tasks, has_generator = json.loads(done.stdout)
    assert tasks > 30 and has_generator


def test_the_program_does_a_task_of_its_judge(computer: Computer, tmp_path: Path) -> None:
    """One attempt as a trial of a change makes them: the installed program works in a home of its
    own, and the installed graders look at what it did."""
    name = "none-limits-conflict"
    suite = tmp_path / "suite"
    shutil.copytree(computer.version / "evals/dev/tasks" / name, suite / "tasks" / name)
    arm = {"name": "ours", "adapter": "ours", "version": "1", "model_id": MODEL_ID}
    arms, out = tmp_path / "arms.json", tmp_path / "out"
    arms.write_text(json.dumps([{**arm, "local": True, "settings": "settings"}]), encoding="utf-8")
    with played_model(tmp_path, [says("I do not know.") for _ in range(4)]) as address:
        set_up(tmp_path, address)
        (tmp_path / "config").rename(tmp_path / "settings")
        done = python_of(
            computer,
            *("-m", "harness_eval.arena", "run", "--suite", str(suite), "--arms-file", str(arms)),
            *("--out", str(out), "--tmp-base", str(short_home()), "--seed", "7"),
        )
    assert done.returncode == 0, done.stderr[-1500:]
    journal = (out / "attempts.jsonl").read_text(encoding="utf-8").splitlines()
    ends = [line for line in map(json.loads, journal) if line["event"] == "end"]
    record = ends[0]["result"]["record"]
    assert len(ends) == 1 and ends[0]["incidents"] == [], ends
    # The answer is wrong, and that is what the graders say. The model was really asked.
    assert (record["task_id"], record["outcome"]) == (name, "failed") and record["turns"] == 1


def test_the_memory_program_answers(computer: Computer) -> None:
    """The kernel starts it for the skills that were learnt; the list of them comes from it."""
    done = computer.run("learn", "--json")
    assert done.returncode == 0, (done.stdout, done.stderr)
    assert "set up" not in done.stdout + done.stderr


def test_every_library_that_the_program_names_is_there(computer: Computer) -> None:
    """Each `import` of each file of the program is looked up from its own place."""
    script = """
      import { readdirSync, readFileSync } from "node:fs";
      import { findPackageJSON, isBuiltin } from "node:module";
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      const [asked, missing] = [new Set(), new Set()];
      for (const top of ["packages", "vendor"])
        for (const one of readdirSync(top, { recursive: true, withFileTypes: true })) {
          if (!one.isFile() || !/\\.(ts|mjs)$/.test(one.name)) continue;
          const path = join(process.cwd(), one.parentPath, one.name);
          const text = readFileSync(path, "utf8");
          const names = /^(?:import|export)[^"';]*from "([^."][^"]*)";$/gm;
          for (const [, name] of text.matchAll(names)) {
            if (isBuiltin(name)) continue;
            asked.add(name);
            let found;
            try { found = findPackageJSON(name, pathToFileURL(path)); } catch { found = undefined; }
            if (found === undefined) missing.add(`${one.name} needs ${name}`);
          }
        }
      console.log(JSON.stringify({ asked: asked.size, missing: [...missing] }));
    """
    node = computer.version / ".venv" / "bin" / "node"
    done = subprocess.run(
        [str(node), "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        env=computer.environment,
        cwd=computer.version,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert said["asked"] > 20 and said["missing"] == []


def test_the_code_index_beside_the_kernel_starts(computer: Computer) -> None:
    """The kernel starts it with the folder of a project, and it ends when nobody asks any more."""
    helper = computer.version / "bin" / "harness-code"
    done = subprocess.run(
        [str(helper), str(computer.version / "schemas")],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stderr


def test_a_node_that_is_gone_is_said_in_words(computer: Computer) -> None:
    link = computer.version / ".venv" / "bin" / "node"
    real = link.readlink()
    link.unlink()
    link.symlink_to("/nowhere/node")
    try:
        done = computer.run("--help")
    finally:
        link.unlink()
        link.symlink_to(real)
    assert done.returncode == 127
    assert "/nowhere/node" in done.stderr and "install" in done.stderr


def test_no_installed_file_names_a_folder_of_this_computer(computer: Computer) -> None:
    """The two programs are the ones for tests here: `parts.py` looks at the real ones. And what
    Python has compiled in the installation, after it, names the folder of the installation."""
    files = [
        Member(path.name, False, source=path)
        for path in computer.version.rglob("*")
        if path.is_file()
        and not path.is_symlink()
        and path.parent.name not in ("bin", "__pycache__")
        and path.name != "pyvenv.cfg"
    ]
    assert len(files) > 3000
    check_names_nobody(files, ROOT, os.environ)
    with pytest.raises(Refused) as caught:
        kernel = computer.version / "bin" / "harness-kernel"
        check_names_nobody([Member(kernel.name, True, source=kernel)], ROOT, os.environ)
    assert caught.value.code == "ERR_PRIVATE"
