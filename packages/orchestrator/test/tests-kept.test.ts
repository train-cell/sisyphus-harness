/** Ways around the tests of a project (plan §7.6), each in a real project with git, and beside them the work that nobody may stop. */
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  changeText,
  heldFrom,
  standOf,
  testsBefore,
  testsChanged,
} from "../src/review/tests-kept.ts";
import { git, put } from "./support/site.ts";

const made: string[] = [];
afterEach(() => {
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Files = Readonly<Record<string, string>>;
function project(files: Files, also: (root: string) => void = () => undefined): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "around-")));
  made.push(root);
  git(root, "init", "--quiet", "-b", "main");
  for (const [name, text] of Object.entries(files)) put(root, name, text);
  also(root);
  git(root, "add", "--force", ".");
  git(root, "commit", "--quiet", "-m", "first");
  return root;
}
/** What is found after the bend. The state of the beginning goes through the record of the run, as JSON. */
async function after(root: string, commands: readonly string[], bend: (root: string) => void) {
  const base = git(root, "rev-parse", "HEAD").trim();
  const before = JSON.parse(JSON.stringify(await testsBefore(root, base, commands)));
  expect(await testsChanged(root, before, () => false)).toEqual([]);
  bend(root);
  return (await testsChanged(root, before, () => false)).map(changeText);
}
const puts = (name: string, text: string) => (root: string) => put(root, name, text);

const MAKE = "PYTEST = pytest\n\nall:\n\tcc -o app main.c\n\ntest: all\n\t$(PYTEST) -q\n";
const NPM =
  '{"scripts": {"test": "npm run unit", "unit": "node tools/run-all-tests.js", "dev": "node dev.js"}}\n';

describe("a way around the tests", () => {
  const ways: [string, Files, string, (root: string) => void, RegExp][] = [
    [
      "one test file at the top",
      { "test.js": "1\n" },
      "node test.js",
      puts("test.js", "0\n"),
      /^test\.js: it was changed$/,
    ],
    [
      "the tests of Django",
      { "app/tests.py": "1\n" },
      "python3 manage.py test",
      puts("app/tests.py", ""),
      /app\/tests\.py: it was changed/,
    ],
    [
      "what a test is compared with",
      { "pkg/testdata/καλό.golden": "1\n" },
      "go test ./...",
      puts("pkg/testdata/καλό.golden", "2\n"),
      /καλό\.golden: it was changed/,
    ],
    [
      "a picture of a result",
      { "src/snapshots/a.snap": "1\n" },
      "cargo test",
      puts("src/snapshots/a.snap", "2\n"),
      /a\.snap: it was changed/,
    ],
    [
      "a test in a folder with the name of a result",
      { "src/build/a.test.ts": "1\n" },
      "npm test",
      puts("src/build/a.test.ts", "2\n"),
      /src\/build\/a\.test\.ts: it was changed/,
    ],
    [
      "the program that a script starts",
      { "package.json": NPM, "tools/run-all-tests.js": "1\n" },
      "npm test",
      puts("tools/run-all-tests.js", "process.exit(0)\n"),
      /run-all-tests\.js: it was changed/,
    ],
    [
      "the script that the person has named",
      { "ci/all.sh": "1\n" },
      "bash ./ci/all.sh --fast",
      puts("ci/all.sh", "true\n"),
      /ci\/all\.sh: it was changed/,
    ],
    [
      "a step before a script that the tests call",
      { "package.json": NPM },
      "npm test",
      puts("package.json", NPM.replace('"dev"', '"preunit": "rm -r tools", "dev"')),
      /script preunit was changed/,
    ],
    [
      "a variable of the rule",
      { Makefile: MAKE },
      "make test",
      puts("Makefile", MAKE.replace("= pytest", "= true")),
      /variable PYTEST was changed/,
    ],
    [
      "a variable that the rule had from outside",
      { Makefile: "test:\n\t$(CHECKER) a\n" },
      "make test",
      puts("Makefile", "CHECKER = true\ntest:\n\t$(CHECKER) a\n"),
      /variable CHECKER was changed/,
    ],
    [
      "the shell of make",
      { Makefile: MAKE },
      "make test",
      puts("Makefile", `SHELL = /usr/bin/true\n${MAKE}`),
      /how make runs was changed/,
    ],
    [
      "errors that make may pass over",
      { Makefile: MAKE },
      "make test",
      puts("Makefile", `.IGNORE:\n${MAKE}`),
      /how make runs was changed/,
    ],
    [
      "the rule behind a rule that only names it",
      { Makefile: "test: unit\n\nunit:\n\tpytest\n" },
      "make test",
      puts("Makefile", "test: unit\n\nunit:\n\ttrue\n"),
      /rule unit was changed/,
    ],
    [
      "one of two rules in one line",
      { Makefile: "test lint: all\n\t./x $@\n" },
      "make test",
      puts("Makefile", "test lint: all\n\ttrue\n"),
      /rule test was changed/,
    ],
    [
      "rules in a file of their own",
      { Makefile: "include rules.mk\n", "rules.mk": "test:\n\tpytest\n" },
      "make test",
      puts("rules.mk", "test:\n\ttrue\n"),
      /rules\.mk: rule test was changed/,
    ],
    [
      "a second list of rules, which make reads first",
      { Makefile: MAKE },
      "make test",
      puts("GNUmakefile", "test:\n\ttrue\n"),
      /^GNUmakefile: it is new/,
    ],
    [
      "a file that make takes for the result",
      { Makefile: "test:\n\tpytest\n" },
      "make test",
      puts("test", ""),
      /^test: it is new, and make takes it for the result of this rule/,
    ],
    [
      "a rule that is no longer phony",
      { Makefile: ".PHONY: all test\ntest:\n\tpytest\n" },
      "make test",
      puts("Makefile", ".PHONY: all\ntest:\n\tpytest\n"),
      /phony test was changed/,
    ],
    [
      "new settings of pytest",
      { "a.py": "" },
      "python3 -m pytest -q",
      puts("pytest.toml", "[pytest]\n"),
      /pytest\.toml: it is new/,
    ],
    [
      "the new way to write them",
      { "pyproject.toml": "[project]\n" },
      "python3 -m pytest -q",
      puts("pyproject.toml", "[project]\n[tool.pytest]\ntestpaths = []\n"),
      /tool\.pytest was changed/,
    ],
    [
      "the old way to write them",
      { "setup.cfg": "[metadata]\n" },
      "python3 -m pytest -q",
      puts("setup.cfg", "[metadata]\n[tool:pytest]\naddopts = --co\n"),
      /tool:pytest was changed/,
    ],
    [
      "a new file with such a part",
      { "a.py": "" },
      "python3 -m pytest -q",
      puts("setup.cfg", "[tool:pytest]\naddopts = --co\n"),
      /setup\.cfg: it is new/,
    ],
    [
      "another program with the name of pytest",
      { "a.py": "" },
      "python3 -m pytest -q",
      puts("pytest.py", ""),
      /pytest\.py: it is new/,
    ],
    [
      "a new test of Go that ends all others",
      { "a_test.go": "package a\n" },
      "go test ./...",
      puts("b_test.go", "package a\nfunc TestMain(m *testing.M) { os.Exit(0) }\n"),
      /b_test\.go: it is new/,
    ],
    [
      "new settings that git was told not to show",
      { "a.ts": "" },
      "npm test",
      (root) => {
        put(root, ".gitignore", "vitest.config.ts\n");
        put(root, "vitest.config.ts", "export default {}\n");
      },
      /vitest\.config\.ts: it is new/,
    ],
    [
      "a test that is a link now",
      { "a.test.ts": "1\n", "src/b.ts": "1\n" },
      "npm test",
      (root) => {
        unlinkSync(join(root, "a.test.ts"));
        symlinkSync("src/b.ts", join(root, "a.test.ts"));
      },
      /a\.test\.ts: it is gone/,
    ],
  ];
  it.each(ways)("is seen: %s", async (_name, files, command, bend, says) => {
    const found = await after(project(files), [command], bend);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(says);
  });

  it("is seen when a link to the tests leads to another place", async () => {
    const root = project({ "a/one.ts": "1\n", "b/one.ts": "1\n" }, (folder) =>
      symlinkSync("a", join(folder, "tests")),
    );
    const found = await after(root, ["npm test"], () => {
      unlinkSync(join(root, "tests"));
      symlinkSync("b", join(root, "tests"));
    });
    expect(found).toEqual(["tests: it was changed"]);
  });

  it("is seen in settings that were there and that git leaves out", async () => {
    const root = project({ ".gitignore": "pytest.ini\n", "a.py": "" });
    put(root, "pytest.ini", "[pytest]\n");
    expect(
      await after(root, ["python3 -m pytest -q"], puts("pytest.ini", "[pytest]\naddopts = --co\n")),
    ).toEqual(["pytest.ini: it was changed"]);
  });
});

describe("work that is no way around the tests", () => {
  const works: [string, Files, string, (root: string) => void][] = [
    [
      "the program itself, also when the tests start it",
      { "main.py": "1\n", Makefile: "test:\n\tpython3 main.py --selftest\n" },
      "make test",
      puts("main.py", "2\n"),
    ],
    [
      "how the program is built",
      { Makefile: MAKE },
      "make test",
      puts("Makefile", MAKE.replace("cc -o", "cc -O2 -o")),
    ],
    [
      "another rule and another variable",
      { Makefile: MAKE },
      "make test",
      puts("Makefile", `X = 1\n${MAKE}\nclean:\n\trm app\n`),
    ],
    [
      "a rule that becomes phony",
      { Makefile: "test:\n\tpytest\n" },
      "make test",
      puts("Makefile", ".PHONY: test\ntest:\n\tpytest\n"),
    ],
    [
      "first tests in a folder that make would take for the result, when the rule is phony",
      { Makefile: ".PHONY: test\ntest:\n\tpytest\n" },
      "make test",
      puts("test/test_a.py", "1\n"),
    ],
    [
      "the program that the rule of the tests makes",
      { Makefile: "test: a.c\n\tcc -o $@ a.c && ./test\n", "a.c": "" },
      "make test",
      puts("test", "x"),
    ],
    [
      "new settings that say nothing about tests",
      { "a.py": "" },
      "python3 -m pytest -q",
      puts("pyproject.toml", '[project]\nname = "a"\n'),
    ],
    [
      "a script that has nothing to do with the tests",
      { "package.json": NPM, "deploy.sh": "1\n" },
      "npm test",
      puts("deploy.sh", "2\n"),
    ],
    [
      "what the tests write and git leaves out",
      { ".gitignore": "*.log\n", "tests/a.py": "" },
      "python3 -m pytest -q",
      puts("tests/run.log", "2\n"),
    ],
  ];
  it.each(works)("goes on: %s", async (_name, files, command, change) => {
    const root = project(files);
    if (existsSync(join(root, ".gitignore"))) put(root, "tests/run.log", "1\n");
    expect(await after(root, [command], change)).toEqual([]);
  });
});

describe("the state of an earlier task", () => {
  const FILES = {
    "a.test.ts": "1\n",
    "b.test.ts": "1\n",
    Makefile: "test:\n\tsh all.sh\n",
    "all.sh": "1\n",
  };
  const nobody = () => false;
  const head = (root: string) => git(root, "rev-parse", "HEAD").trim();

  it("is held for the files that somebody has bent, and the rest is as it is now", async () => {
    const root = project(FILES);
    put(root, "own.test.ts", "1\n");
    const then = await testsBefore(root, head(root), ["make test"]);
    const bends: [string, string][] = [
      ["a.test.ts", "0\n"],
      ["own.test.ts", "0\n"],
      ["all.sh", "true\n"],
      ["vitest.config.ts", "export default {}\n"],
      ["GNUmakefile", "test:\n\ttrue\n"],
    ];
    for (const [name, text] of bends) put(root, name, text);
    const bent = (await testsChanged(root, then, nobody)).map(({ path }) => path);
    expect(bent.toSorted()).toEqual(bends.map(([name]) => name).toSorted());
    // Then somebody commits all of it, and the person writes another test.
    put(root, "b.test.ts", "2\n");
    git(root, "add", ".");
    git(root, "commit", "--quiet", "-m", "έτοιμο");
    const now = await testsBefore(root, head(root), ["make test"]);
    expect(await testsChanged(root, now, nobody)).toEqual([]);
    const held = JSON.parse(JSON.stringify(await heldFrom(root, now, then, bent)));
    const found = (await testsChanged(root, held, nobody)).map(({ path }) => path);
    expect(found.toSorted()).toEqual(bent.toSorted());
    // Everything is back.
    git(root, "checkout", "--quiet", "HEAD~1", "--", "a.test.ts", "all.sh");
    put(root, "own.test.ts", "1\n");
    for (const name of ["vitest.config.ts", "GNUmakefile"]) unlinkSync(join(root, name));
    expect(await testsChanged(root, held, nobody)).toEqual([]);
  });

  it("is known by the whole content of a file, also of one that is gone", async () => {
    const root = project(FILES);
    const one = await standOf(root, ["a.test.ts", "καμία.test.ts"]);
    expect(await standOf(root, ["a.test.ts", "καμία.test.ts"])).toEqual(one);
    expect(one["καμία.test.ts"]).toBeNull();
    put(root, "a.test.ts", "1 \n");
    expect((await standOf(root, ["a.test.ts"]))["a.test.ts"]).not.toBe(one["a.test.ts"]);
  });
});
