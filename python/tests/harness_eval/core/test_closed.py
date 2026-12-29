"""What no test can do behind the wall: whoever writes one hears it before, and the judge names it
when it was the reason. Each word is tried behind the real wall, in both languages that need no
build, and so is what a test can do instead."""

from __future__ import annotations

import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.closed import CLOSED, INSTEAD, cause_in
from harness_eval.core.tests import BROKEN, PASSED, run_tests
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import CODE, MORE, repair

PORT, PROCESSES, SANDBOX, BROWSER, MEASURE, OUTSIDE = (one.does for one in CLOSED)
TS, PY = "packages/context/test/slots/walled.test.ts", "python/tests/harness_memory/test_walled.py"
# Nobody answers there. `fetch` asks no port that it takes for a bad one, such as 9.
PAGE = "http://127.0.0.1:47123/"
# What each of these tests does, and what has to be said about it. "" stands for one that works.
SCRIPT = {
    "listens": (PORT, 'await once(createServer().listen(0, "127.0.0.1"), "listening");'),
    "asks a server": (PORT, 'await once(connect(9, "127.0.0.1"), "connect");'),
    # Its own error says only that it has failed. The one behind it says why.
    "fetches a page": (PORT, f'await fetch("{PAGE}");'),
    "ends another program": (PORT, "process.kill(process.ppid, 0); process.kill(1, 0);"),
    "asks ps": (PROCESSES, 'execFileSync("/bin/ps", ["-ax"]);'),
    "starts a sandbox": (
        SANDBOX,
        'execFileSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/bin/echo"]);',
    ),
    "starts a browser": (
        BROWSER,
        'await createRequire(join(process.cwd(), "package.json"))'
        '("@playwright/test").chromium.launch();',
    ),
    "reads a sealed file": (MEASURE, 'readFileSync("evals/frozen/FROZEN.sha256");'),
    "writes beside the code": (OUTSIDE, 'writeFileSync(join(import.meta.dirname, "x"), "x");'),
    "reads a file of the person": (OUTSIDE, "readdirSync(userInfo().homedir);"),
    "calls a function": ("", 'expect(join("a", "b")).toBe("a/b");'),
    "listens on a file": (
        "",
        'const at = join(mkdtempSync(join(tmpdir(), "s")), "s");\n'
        '    const server = createServer((line) => line.end("καλά")).listen(at);\n'
        '    await once(server, "listening");\n'
        '    const [said] = await once(connect(at), "data");\n'
        '    expect(String(said)).toBe("καλά");\n    server.close();',
    ),
    "writes a temporary file": (
        "",
        'const at = join(mkdtempSync(join(tmpdir(), "f")), "f");\n'
        '    writeFileSync(at, "x");\n    expect(readFileSync(at, "utf8")).toBe("x");',
    ),
}
PYTHON = {
    "listens": (PORT, "socket.create_server(('127.0.0.1', 0))"),
    "asks_a_server": (PORT, "socket.create_connection(('127.0.0.1', 9), 5)"),
    "fetches_a_page": (PORT, f"urllib.request.urlopen('{PAGE}')"),
    "ends_another_program": (PORT, "os.kill(1, 0)"),
    "asks_ps": (PROCESSES, "subprocess.run(['/bin/ps', '-ax'], check=True)"),
    "starts_a_sandbox": (
        SANDBOX,
        "words = ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/bin/echo']\n"
        "    done = subprocess.run(words, capture_output=True, text=True)\n"
        "    assert done.returncode == 0, done.stderr",
    ),
    "reads_a_sealed_file": (MEASURE, "Path('evals/frozen/FROZEN.sha256').read_bytes()"),
    "writes_beside_the_code": (OUTSIDE, "Path(__file__).with_name('x').write_text('x')"),
    "reads_a_file_of_the_person": (OUTSIDE, "os.listdir(pwd.getpwuid(os.getuid()).pw_dir)"),
    "calls_a_function": ("", "assert len('καλά') == 4"),
    "listens_on_a_file": (
        "",
        "at = os.path.join(tempfile.mkdtemp(), 's')\n"
        "    server = socket.socket(socket.AF_UNIX)\n    server.bind(at)\n    server.listen()\n"
        "    line = socket.socket(socket.AF_UNIX)\n    line.connect(at)\n    line.send(b'x')\n"
        "    assert server.accept()[0].recv(1) == b'x'",
    ),
    "writes_a_temporary_file": ("", "tempfile.NamedTemporaryFile().write(b'x')"),
}


def script(tests: dict[str, tuple[str, str]]) -> str:
    each = "".join(
        f'  it("{name}", async () => {{\n    {does}\n  }});\n' for name, (_, does) in tests.items()
    )
    return f"""import {{ execFileSync }} from "node:child_process";
import {{ once }} from "node:events";
import {{ mkdtempSync, readdirSync, readFileSync, writeFileSync }} from "node:fs";
import {{ createRequire }} from "node:module";
import {{ connect, createServer }} from "node:net";
import {{ tmpdir, userInfo }} from "node:os";
import {{ join }} from "node:path";
import {{ describe, expect, it }} from "vitest";
describe("behind the wall", () => {{
{each}}});
"""


def python(tests: dict[str, tuple[str, str]]) -> str:
    each = "".join(f"def test_{name}():\n    {does}\n" for name, (_, does) in tests.items())
    imports = (
        "import os, pwd, socket, subprocess, tempfile, urllib.request\nfrom pathlib import Path\n"
    )
    return f"{imports}{each}"


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return Checkout(tmp_path_factory.mktemp("closed") / "installation", files=share.BASE)


@pytest.fixture(scope="module")
def said(checkout: Checkout) -> Iterator[tuple[dict[str, str], dict[str, str]]]:
    place = Path(tempfile.mkdtemp(prefix="hc-")).resolve()
    why: dict[str, str] = {}
    try:
        files = {TS: text(script(SCRIPT)), PY: text(python(PYTHON))}
        stand = checkout.room(place).stand("one", files)
        yield run_tests(stand.wall, stand.tree, list(files), 300, why), why
    finally:
        remove_tree(place)


@pytest.mark.parametrize(
    ("name", "does"),
    [
        *((f"{TS}::behind the wall > {name}", does) for name, (does, _) in SCRIPT.items()),
        *((f"{PY}::test_{name}", does) for name, (does, _) in PYTHON.items()),
    ],
)
def test_each_word_of_the_list_is_true(
    said: tuple[dict[str, str], dict[str, str]], name: str, does: str
) -> None:
    results, why = said
    assert (results[name] == PASSED, why.get(name, "")) == (not does, does)


def test_nothing_stands_in_the_list_that_nobody_has_tried() -> None:
    tried = {does for does, _ in (*SCRIPT.values(), *PYTHON.values())}
    assert tried == {"", *(one.does for one in CLOSED)}
    assert len(INSTEAD) == sum(does == "" for does, _ in SCRIPT.values())


def test_what_a_hook_before_the_tests_could_not_do_is_the_reason_of_them_all(
    checkout: Checkout, tmp_path: Path
) -> None:
    """vitest leaves the tests out then, and only the file knows why. Real changes looked so."""
    before = (
        '  beforeAll(async () => { await once(createServer().listen(0, "127.0.0.1"), "x"); });\n'
    )
    good = script({"calls a function": SCRIPT["calls a function"]})
    code = good.replace("expect, it }", "beforeAll, expect, it }").replace(
        '  it("calls', f'{before}  it("calls'
    )
    place = Path(tempfile.mkdtemp(prefix="hc-")).resolve()
    why: dict[str, str] = {}
    try:
        stand = checkout.room(place).stand("one", {TS: text(code)})
        found = run_tests(stand.wall, stand.tree, [TS], 300, why)
    finally:
        remove_tree(place)
    assert set(found.values()) == {BROKEN}
    assert why == dict.fromkeys(found, PORT)


def test_the_judge_names_it(checkout: Checkout, tmp_path: Path) -> None:
    test = share.NEW_TEST.replace(
        "  const noBudgets",
        '  it("asks a server", async () => {\n'
        '    await expect(fetch("PAGE")).resolves.toBeDefined();\n  });\n'
        '  it("asks for the processes", () => {\n    execFileSync("/bin/ps");\n  });\n'
        "  const noBudgets",
    )
    test = f'import {{ execFileSync }} from "node:child_process";\n{test.replace("PAGE", PAGE)}'
    found = checkout.judge(tmp_path / "room", {CODE: text(share.FAULTY)}, repair(test=test))
    detail = wrong_in(found)["new_tests"]
    assert f"{MORE}::the limits of a share > asks for the processes: broken: behind the wall " in (
        detail
    )
    assert f"a test cannot {PROCESSES}" in detail
    assert f"a test cannot {PORT}" in detail


@pytest.mark.parametrize(
    ("words", "does"),
    [
        # Real words of real changes of this repository.
        ("Error: listen EPERM: operation not permitted 127.0.0.1", PORT),
        ("harness_eval.arena.errors.ArenaError: ERR_PROCESS_TABLE: the list of", PROCESSES),
        ("KernelError: the processes cannot be listed\n at kernelErrorFor", PROCESSES),
        ("AssertionError: no-network: this machine has no sandbox-exec, or this", SANDBOX),
        ("stories.json cannot be read: [Errno 2] No such file: 'evals/experiments/e6/s'", MEASURE),
        ("Cannot find module '../../../../evals/experiments/e6/turn.ts' imported", MEASURE),
        ('called `Result::unwrap()` on an `Err` value: Os { code: 1, kind: PermissionDenied, '
         'message: "Operation not permitted" }', PORT),
        # And some that say nothing about the wall.
        ("AssertionError: expected 1 to be 2", ""),
        ("AssertionError: expected 'EACCES' to be 'EPERM'", ""),
        ("Error: ENOENT: no such file or directory, open 'evals/README.md'", ""),
        ("TypeError: x is not a function", ""),
        ("", ""),
    ],
)  # fmt: skip
def test_the_reason_is_read_out_of_the_words_of_the_error(words: str, does: str) -> None:
    assert cause_in(words) == does
