/**
 * "Always for commands like this" (plan §6.2, H12): a yes that counts from now on is a rule of the person. It is narrow, it is shown before it is
 * given, only a person at a terminal can give it, and they can take it back. The kernel judges the real file; the model is played.
 */
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { kindOf, ruleOf } from "../src/work/always.ts";
import { alwaysWordsOf } from "../src/work/always-words.ts";
import { flat } from "./support/team.ts";
import type { Reply } from "./support/terminal.ts";
import { bash, Workshop } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
const own = () => join(shop.at.home, "config", "rules.toml");
beforeEach(() => rmSync(own(), { force: true }));
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const [EN, EL] = [alwaysWordsOf("en"), alwaysWordsOf("el")];
const DONE = says(text("Έτοιμο."));
const EDITS = ["run", "Χτίσε", "--mode", "accept-edits", "--check", "true"];
const ONCE = "Allow this once?";
const person = (...replies: Reply[]) => ({ isTerminal: true, columns: 200, replies });
const rules = () => (existsSync(own()) ? readFileSync(own(), "utf8") : "");
const inOne = (all: string) => all.replace(/\s+/g, " ");

/** A project whose tasks are small lines of a Makefile, so that the record of the file says how often each one ran. */
async function project(...commands: string[]) {
  const model = await shop.scene([...commands.map((one, at) => bash(one, `c${at}`)), DONE]);
  writeFileSync(
    shop.inProject("Makefile"),
    "docs:\n\t@echo docs >> ran.txt\nother:\n\t@echo other >> ran.txt\n",
  );
  return model;
}
const ran = () =>
  existsSync(shop.inProject("ran.txt"))
    ? readFileSync(shop.inProject("ran.txt"), "utf8").trim().split("\n")
    : [];

describe("the kind of a command", () => {
  it("is exactly this command, and more may follow only where every option that leads away is known", () => {
    const kinds = {
      make: [["make"], false],
      "make docs": [["make", "docs"], false],
      "npm run build": [["npm", "run", "build"], false],
      "npm run build -- --fast": [["npm", "run", "build", "--", "--fast"], false],
      "eslint src": [["eslint", "src"], false],
      "go vet ./...": [["go", "vet", "./..."], false],
      "python3 -m ruff check a.py": [["python3", "-m", "ruff", "check", "a.py"], false],
      "cargo fmt": [["cargo", "fmt"], false],
      "cargo fmt --all": [["cargo", "fmt"], true],
      "ruff check a.py": [["ruff", "check"], true],
      "black a.py": [["black"], true],
      "git add a.py": [["git", "add"], true],
      "git commit -m 'το πρώτο; και άλλα'": [["git", "commit"], true],
    } as const;
    for (const [shell, [prefix, isOpen]] of Object.entries(kinds))
      expect(kindOf(shell), shell).toMatchObject({ prefix, isOpen });
  });

  it("lets nothing past that the question has not named: the kernel judges what a model could try next", async () => {
    const tries: Readonly<Record<string, readonly string[]>> = {
      "go test ./... -v": ["go test -exec ./x.sh ./...", "go test -toolexec=./x.sh ./... -v"],
      "go build ./...": ["go build -toolexec ./x.sh ./...", "go build -modfile=x.json ./..."],
      "go vet ./...": ["go vet -vettool=./x.sh ./..."],
      "pytest -q tests": ["pytest -c x.json", "pytest -p x -q tests", "pytest -q tests -p x"],
      "eslint src": ["eslint -c x.js src", "eslint --parser ./x.js src", "eslint -f ./x.js src"],
      "jest --ci": ["jest --ci --globalSetup ./x.js", "jest -c x.json"],
      "mocha test": ["mocha test -r ./x.js"],
      "tsc --noEmit": ["tsc -p x", "tsc --noEmit --outDir x"],
      "pylint src": ["pylint --init-hook=x src", "pylint src --load-plugins=x"],
      "ctest --verbose": ["ctest -S x.sh", "ctest --verbose --test-dir x"],
      "swift build -v": ["swift build -v --disable-sandbox", "swift build --package-path x"],
      "npm run build -- --x": ["npm run build --userconfig x.json", "npm run build -C x"],
      "bun run build --x": ["bun run build --preload ./x.js"],
      "git add a.py": ["git add -f a.py", "git add --forc a.py", "git add -e", "git add -vf a.py"],
      "git commit -m x": ["git commit --amend", "git commit -nm x", "git commit -m x --no-verify"],
      "cargo fmt --all": ["cargo fmt --manifest-path=x", "cargo fmt -- --config x=y"],
      "ruff check a.py": ["ruff check --config x.json a.py", "ruff check -o x a.py", "ruff clean"],
      "black a.py": ["black --config x.json a.py"],
    };
    await project();
    const kinds = Object.keys(tries).map((shell) => kindOf(shell));
    const file = shop.inProject("draft.toml");
    const head = 'version = 1\npolicy_version = "1.0.0"\n';
    const lines = kinds.map((kind) => (kind === null ? "" : ruleOf(kind, "2026-12-28")));
    writeFileSync(file, `${head}\n${lines.join("\n")}`, { mode: 0o600 });
    const judged = async (commands: readonly string[]) => {
      const words = commands.flatMap((one) => ["--command", one]);
      const said = await shop.cli([
        ...["rules", "check", file, "--mode", "accept-edits", ...words, "--json"],
      ]);
      const { commands: all } = said.json() as { commands: { command: string; verdict: string }[] };
      return all.filter(({ verdict }) => verdict === "allow").map(({ command }) => command);
    };
    expect(await judged(Object.keys(tries))).toEqual(Object.keys(tries));
    expect(await judged(Object.values(tries).flat())).toEqual([]);
  });

  it("is none where a rule would allow more than one line can say", () => {
    const none = [
      // More than one command, or words that a shell puts in.
      ...["make docs; rm -rf x", "make docs && make other", "make docs | sh", "make docs > a"],
      ...["make $(id)", "make `id`", 'git commit -m "$HOME"', "make docs\nid", "eslint *.ts"],
      ...["A=b make docs", "./make docs", "/bin/make docs", "make 'docs", "make {a,b}", "(make)"],
      // More jobs, options in the place of the job, values for variables.
      ...["make docs other", "make -C ../x", "make SHELL=/bin/sh", "npm --prefix x run build"],
      // Programs that start others, fetch, delete or lead somewhere.
      ...["sh a.sh", "bash -c id", "env make docs", "xargs make", "npx eslint", "node a.js"],
      ...["python3 a.py", "python3 -c 'x'", "python3 -m http.server", "python3 -m pip install x"],
      ...["rm -rf build", "mv a b", "curl x", "git push", "git reset --hard", "npm install x"],
      ...[
        "cargo install x",
        "cargo publish",
        "npm publish",
        "npm exec x",
        "sudo make",
        "docker run x",
      ],
      // Other settings than those of the project.
      ...["eslint --config ../x src", "cargo fmt --config-path=/x", "git commit --template x"],
      ...["go test -exec ./x.sh ./...", "go build -toolexec=./x.sh", "black --config x a.py"],
      // It publishes, whatever its name says.
      ...["python3 -m mkdocs gh-deploy", "python3 -m mkdocs build"],
      // Words that a rule would have to write in another way than they were typed.
      ...["eslint 'a b'", "eslint ''", "pytest '{lines}'"],
      ...["", " ", "δοκιμή", "constructor x"],
    ];
    for (const shell of none) expect(kindOf(shell), shell).toBeNull();
  });

  it("has a name of its own for each kind", () => {
    const shells = [
      "make a-b",
      "make a.b",
      "make a_b",
      "make α",
      "make β",
      "npm run a",
      "yarn run a",
    ];
    const ids = [...shells, "cargo fmt", "cargo fmt --all"].map((shell) => kindOf(shell)?.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^always-[a-z0-9-]{1,57}$/);
  });
});

describe("a person at the terminal", () => {
  it("sees the rule first, says yes to it, and is not asked about the same again", async () => {
    await project("make docs", "make docs", "make other");
    const said = await shop.cli(EDITS, person([ONCE, "a"], [EN.question, "y"], [ONCE, "n"]));
    // The third one is another job, so it is asked about, and the no holds.
    expect(said.screen.split(ONCE).length - 1, said.screen).toBe(2);
    expect(ran()).toEqual(["docs", "docs"]);
    const shown = inOne(said.screen.slice(0, said.screen.indexOf(EN.question)));
    expect(shown).toContain('prefix = ["make", "docs"] most_words = 2');
    for (const part of [EN.everywhere, EN.asBefore, "rules withdraw always-make-docs"])
      expect(shown).toContain(part);
    expect(statSync(own()).mode & 0o777).toBe(0o600);
    // The next task, also one where nobody sits.
    await shop.modelSays([bash("make docs"), DONE]);
    const alone = await shop.cli(EDITS);
    expect(alone.exit, flat(alone)).toBe(0);
    expect(ran()).toEqual(["docs", "docs", "docs"]);
  });

  it("a no to the rule leaves the question about this one time", async () => {
    await project("make docs");
    const said = await shop.cli(EDITS, person([ONCE, "always"], [EN.question, "n"], [ONCE, "y"]));
    expect(ran(), said.screen).toEqual(["docs"]);
    expect(rules()).toBe("");
  });

  it("keeps the rules that they have written, letter for letter", async () => {
    await project("make docs");
    const mine = `# δικοί μου κανόνες
version = 1
policy_version = "1.0.7"

[[command]]
id = "no-other" # ποτέ
decision = "deny"
prefix = ["make", "other"]
reason = "Ποτέ."
match = ["make other"]
not_match = ["make docs"]`;
    writeFileSync(own(), mine, { mode: 0o600 });
    await shop.cli(EDITS, person([ONCE, "a"], [EN.question, "y"]));
    expect(rules().startsWith(`${mine}\n`), rules()).toBe(true);
    expect(rules()).toContain('id = "always-make-docs"');
    const gone = await shop.cli(["rules", "withdraw", "always-make-docs"]);
    expect(gone.exit, flat(gone)).toBe(0);
    expect(rules()).toBe(`${mine}\n`);
  });

  it("in Greek on a narrow screen", async () => {
    await project("make docs");
    const env = { ...shop.env, LANG: "el_GR.UTF-8" };
    const said = await shop.cli(EDITS, {
      ...person([ONCE, "π"], [EL.question.slice(0, 18), "ναι"]),
      ...{ columns: 40, env },
    });
    expect(ran(), said.screen).toEqual(["docs"]);
    expect(inOne(said.screen)).toContain(EL.asBefore);
  });

  it("is offered no such yes for what could be more than it says, for the mode ask and for Ring 3", async () => {
    await project("make docs other");
    const more = await shop.cli(EDITS, person([ONCE, "a"]));
    expect(more.screen).not.toContain(EN.always);
    expect(ran(), more.screen).toEqual([]);
    await project("make docs");
    const asks = await shop.cli(["run", "Χτίσε", "--mode", "ask"], person([ONCE, "a"]));
    expect(asks.screen).not.toContain(EN.offer('"make docs"').slice(0, 12));
    expect(ran(), asks.screen).toEqual([]);
    expect(rules()).toBe("");
  });

  it("no yes of this kind reaches Ring 3, a path outside or what a rule refuses", async () => {
    await project("make docs");
    await shop.cli(EDITS, person([ONCE, "a"], [EN.question, "y"]));
    await shop.cli(["rules", "allow", "git commit -m x"], person([EN.question, "y"]));
    const tries = ["git push", "make docs && git push", "make docs > /etc/x", "sudo make docs"];
    const words = tries.flatMap((one) => ["--command", one]);
    const { commands } = (
      await shop.cli(["rules", "check", "--mode", "accept-edits", ...words, "--json"])
    ).json() as { commands: { command: string; verdict: string }[] };
    expect(commands.filter(({ verdict }) => verdict === "allow")).toEqual([]);
  });
});

describe("rules allow and rules withdraw", () => {
  it("only a person at a terminal can say it, and a program that types for them is none", async () => {
    await project("make docs");
    const piped = await shop.cli(["rules", "allow", "make docs"], { input: "y\n" });
    expect(piped.exit, flat(piped)).toBe(3);
    expect(rules()).toBe("");
    const said = await shop.cli(["rules", "allow", "make docs"], person([EN.question, "y"]));
    expect(said.exit, said.screen).toBe(0);
    expect(rules()).toContain('id = "always-make-docs"');
    const listed = await shop.cli(["rules", "--json"]);
    expect(listed.json()).toMatchObject({ rules: [{ id: "always-make-docs", decision: "allow" }] });
    const twice = await shop.cli(["rules", "allow", "make docs"], person([EN.question, "y"]));
    expect(inOne(twice.err)).toContain(EN.isAllowed("always-make-docs"));
  });

  it("says why there can be no such rule", async () => {
    await project("make docs");
    for (const shell of ["rm -rf build", "git push origin main", "make a; make b"]) {
      const said = await shop.cli(["rules", "allow", shell], person([EN.question, "y"]));
      expect(said.exit, shell).not.toBe(0);
      expect(inOne(said.err), shell).toContain(EN.noKind);
    }
    // It has a kind, and the kernel would ask all the same: the place is outside of the project.
    const outside = await shop.cli(
      ["rules", "allow", "eslint /etc/hosts"],
      person([EN.question, "y"]),
    );
    expect([outside.exit === 0, inOne(outside.err).includes(EN.stillAsks)]).toEqual([false, true]);
    expect(rules()).toBe("");
  });

  it("does not write into a file that the kernel refuses, or that others can write", async () => {
    await project("make docs");
    const right = 'version = 1\npolicy_version = "1.0.0"\n';
    for (const [words, mode] of [
      ["nope", 0o600],
      [right, 0o666],
    ] as const) {
      writeFileSync(own(), words);
      chmodSync(own(), mode);
      const said = await shop.cli(["rules", "allow", "make docs"], person([EN.question, "y"]));
      expect(said.exit, said.screen).not.toBe(0);
      expect(rules()).toBe(words);
    }
  });

  it("does not write over a rule that came while the question stood there", async () => {
    await project("make docs");
    const other = 'version = 1\npolicy_version = "1.0.3"\n';
    const said = await shop.cli(
      ["rules", "allow", "make docs"],
      person([
        EN.question,
        () => {
          writeFileSync(own(), other, { mode: 0o600 });
          return "y";
        },
      ]),
    );
    expect(inOne(said.err)).toContain(EN.otherFile);
    expect(rules()).toBe(other);
  });

  it("takes only a rule back that was made here", async () => {
    await project("make docs");
    const mine = `version = 1
policy_version = "1.0.0"

[[command]]
id = "our-build"
decision = "allow"
prefix = ["make", "docs"]
reason = "Εδώ."
match = ["make docs"]
not_match = ["make"]
`;
    writeFileSync(own(), mine, { mode: 0o600 });
    const said = await shop.cli(["rules", "withdraw", "our-build"]);
    expect(said.exit, flat(said)).toBe(2);
    expect(inOne(said.err)).toContain(EN.byHand("our-build", "§").split("§")[0]);
    const none = await shop.cli(["rules", "withdraw", "always-x"]);
    expect(none.exit, flat(none)).toBe(2);
    expect(rules()).toBe(mine);
  });
});

describe("a question that waits while a rule comes", () => {
  it("a check of the task runs after such a yes too", async () => {
    await project();
    const words = ["run", "Κοίτα", "--mode", "accept-edits", "--check", "make docs"];
    const said = await shop.cli(words, person([ONCE, "a"], [EN.question, "y"]));
    expect(said.exit, said.screen).toBe(0);
    expect(ran()).toEqual(["docs"]);
  });

  it("the yes still counts, and the command runs once", async () => {
    await project("make docs");
    const said = await shop.cli(
      EDITS,
      person([
        ONCE,
        () => {
          writeFileSync(
            own(),
            'version = 1\npolicy_version = "1.0.0"\n[[command]]\nid = "mine"\ndecision = "allow"\nprefix = ["make", "docs"]\nreason = "Ναι."\nmatch = ["make docs"]\nnot_match = ["make"]\n',
            { mode: 0o600 },
          );
          return "y";
        },
      ]),
    );
    expect(ran(), said.screen).toEqual(["docs"]);
  });
});

describe("in the terminal program", () => {
  it("the third answer shows the rule, and after a yes the task goes on", async () => {
    await project("make docs", "make docs");
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    await at.desk.submit("/mode accept-edits");
    void at.desk.submit("Χτίσε");
    expect(await at.asks()).toContain(`${EN.always}: ${EN.offer('"make docs"')}`);
    expect(at.question?.shown.always).toBe(true);
    at.answers("always");
    await until(() => at.question?.shown.title === EN.question);
    expect(await at.asks()).toContain("most_words = 2");
    expect(rules()).toBe("");
    at.answers(true);
    await until(() => at.desk.task === null);
    expect(ran()).toEqual(["docs", "docs"]);
    expect(at.asked).toHaveLength(2);
  });
});
