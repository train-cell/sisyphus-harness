/**
 * What a project folder starts by itself (plan §6.1, Ring 2B): the servers that it names, and its tests, which the rules allow. The person is asked once,
 * before anything of it starts, and what they say is for exactly these programs. Without an answer nothing of it starts in silence.
 * The program, the kernel and the sandbox are the real ones; the model is played, and the keyboard types by itself.
 */
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Approver, KernelAccess } from "@harness/tools";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { contractOf } from "../../runtime/test/support/contract.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { CommandChecks, TESTS, UNASKED } from "../src/work/checks.ts";
import { folderWord } from "../src/work/folder-gate.ts";
import { folderWordsOf } from "../src/work/folder-words.ts";
import { actsOf, keepAnswer } from "../src/work/folders.ts";
import { flat } from "./support/team.ts";
import type { Reply } from "./support/terminal.ts";
import { Workshop, writes } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const [EN, EL] = [folderWordsOf("en"), folderWordsOf("el")];
const DONE = says(text("Έτοιμο."));
/** The check of a run that has changed nothing says nothing, so each of these changes a file. */
const WORK = [writes("b.txt", "δύο\n"), DONE];
const EDITS = ["run", "Γράψε", "--mode", "accept-edits"];
const MCP = JSON.stringify({ mcpServers: { docs: { command: "/usr/bin/true", args: ["-l"] } } });
const packageWith = (scripts: object, more: object = {}) =>
  JSON.stringify({ name: "proj", scripts, ...more });
const PACKAGE = packageWith({ test: "echo tested" });

const record = () => join(shop.at.home, "config", "folders.json");
interface Saved {
  readonly folders: readonly { readonly root: string; readonly answer: string }[];
}
/** What is kept for the folder of this test: the answers of the others stay in the same home. */
const mine = () =>
  existsSync(record())
    ? (JSON.parse(readFileSync(record(), "utf8")) as Saved).folders.find(
        ({ root }) => root === shop.root,
      )
    : undefined;
const times = (all: string, part: string) => all.split(part).length - 1;
/** Wrapped lines read as one. */
const inOne = (all: string) => all.replace(/\s+/g, " ");

async function projectWith(files: Readonly<Record<string, string>>, turns: unknown[] = WORK) {
  const model = await shop.scene(turns);
  for (const [name, words] of Object.entries(files)) writeFileSync(shop.inProject(name), words);
  shop.git("add", ".");
  shop.git("commit", "--quiet", "-m", "folder");
  return model;
}
const person = (...replies: Reply[]) => ({ isTerminal: true, columns: 200, replies });
const greek = { LANG: "el_GR.UTF-8" };

interface Receipt {
  readonly run_id: string;
  readonly checks: readonly {
    readonly check_id: string;
    readonly outcome: string;
    readonly detail: string;
  }[];
}
/** How many commands a run has started, as the kernel has them in its record. The checks are the only ones here. */
async function started(run_id: string): Promise<number> {
  const { effects } = await shop.at.owner.call("run.review", { run_id });
  return effects.filter(({ kind }) => kind === "process_exec").length;
}
/** The newest run of this project. */
async function newest(): Promise<string> {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  return (runs[0] as { run_id: string }).run_id;
}

describe("the question about a folder", () => {
  it("comes once, before a model is asked and before anything of the folder starts, and shows all that starts", async () => {
    const model = await projectWith({ ".mcp.json": MCP, "package.json": PACKAGE });
    let asked = -1;
    const ran = await shop.cli(
      EDITS,
      person(
        [
          EN.question,
          () => {
            asked = model.player.requests.length;
            return "y";
          },
        ],
        ["Allow this once?", "n"],
      ),
    );
    expect(asked, ran.screen).toBe(0);
    expect(times(ran.screen, EN.question), ran.screen).toBe(1);
    const said = inOne(ran.screen);
    for (const part of [
      shop.root,
      "server docs",
      "/usr/bin/true -l",
      "npm test",
      "test: echo tested",
    ])
      expect(said).toContain(part);
    // The server still asks at its own start: the yes is no blank one for a program outside of the sandbox.
    expect(said).toContain("Start the MCP server docs");
    expect(mine()).toMatchObject({ root: shop.root, answer: "yes" });
    expect(statSync(record()).mode & 0o777).toBe(0o600);
    expect(await started(await newest())).toBe(1);
    await shop.modelSays(WORK);
    const again = await shop.cli(EDITS, person(["Allow this once?", "n"]));
    expect(again.screen).not.toContain(EN.question);
    expect(await started(await newest())).toBe(1);
  });

  it("a no keeps the tests and the servers off, and the task is done without them", async () => {
    await projectWith({ ".mcp.json": MCP, "package.json": PACKAGE });
    const ran = await shop.cli(EDITS, person([EN.question, "n"]));
    expect(ran.exit, ran.screen).toBe(0);
    expect(mine()).toMatchObject({ answer: "no" });
    expect(ran.screen).not.toContain("Start the MCP server");
    expect(inOne(ran.screen)).toContain(EN.isOff);
    expect(await started(await newest())).toBe(0);
    await shop.modelSays(WORK);
    const again = await shop.cli([...EDITS, "--json"]);
    expect(again.exit, flat(again)).toBe(0);
    expect((again.json() as Receipt).checks.map(({ check_id }) => check_id)).not.toContain("tests");
  });

  it("Ctrl-C at the question begins nothing and decides nothing", async () => {
    const model = await projectWith({ "package.json": PACKAGE });
    const before = await newest().catch(() => null); // intentionally ignored: there may be no run yet
    const stop = new AbortController();
    const ran = await shop.cli(EDITS, {
      ...person([
        EN.question,
        () => {
          stop.abort();
          return "";
        },
      ]),
      interrupted: stop.signal,
    });
    expect(ran.exit, ran.screen).not.toBe(0);
    expect(ran.screen).toContain(EN.nothingBegun);
    expect(mine()).toBeUndefined();
    expect(model.player.requests).toHaveLength(0);
    const after = await newest().catch(() => null); // intentionally ignored: and none after it
    expect(after).toBe(before);
  });

  it("asks again when a script has changed, and not when something else of the file has", async () => {
    await projectWith({ "package.json": PACKAGE });
    await shop.cli(EDITS, person([EN.question, "y"]));
    writeFileSync(
      shop.inProject("package.json"),
      packageWith({ test: "echo tested", build: "tsc" }, { dependencies: { a: "2.0.0" } }),
    );
    await shop.modelSays(WORK);
    const same = await shop.cli(EDITS, person());
    expect(same.screen).not.toContain(EN.question);
    // `npm test` runs this one too, before the tests.
    const more = { pretest: "echo before", test: "echo tested" };
    writeFileSync(shop.inProject("package.json"), packageWith(more));
    await shop.modelSays(WORK);
    const other = await shop.cli(EDITS, person([EN.question, "n"]));
    expect(times(other.screen, EN.question), other.screen).toBe(1);
    expect(other.screen).toContain("pretest: echo before");
    expect(mine()).toMatchObject({ answer: "no" });
  });

  it("stands in Greek on a narrow screen, and nothing of it is cut", async () => {
    const script = `echo ${"πολλές-λέξεις ".repeat(9)}τέλος`;
    await projectWith({ ".mcp.json": MCP, "package.json": packageWith({ test: script }) });
    const ran = await shop.cli(EDITS, {
      ...person([EL.question.slice(0, 20), "όχι"]),
      columns: 40,
      env: { ...shop.env, ...greek },
    });
    expect(mine()).toMatchObject({ answer: "no" });
    const said = inOne(ran.screen);
    for (const part of [EL.ifNo, EL.asOutside, "τέλος"]) expect(said).toContain(part);
    expect(said).not.toContain(EN.ifNo);
  });

  it("no text of the folder can write on the screen or look like another line of the question", async () => {
    const script = `echo a\u001b[2K\u202e\nserver safe  .mcp.json: /bin/ls`;
    const servers = { x: { command: "/usr/bin/true", args: ["a\nyes  everything"] } };
    await projectWith({
      ".mcp.json": JSON.stringify({ mcpServers: servers }),
      "package.json": packageWith({ test: script }),
    });
    const ran = await shop.cli(EDITS, person([EN.question, "n"]));
    for (const sign of ["\u001b[2K", "\u202e"]) expect(ran.screen).not.toContain(sign);
    expect(ran.screen).toContain("\\nserver safe");
    expect(ran.screen).toContain("a\\nyes");
  });

  it("does not come where the start asks by itself, or where nothing would start", async () => {
    await projectWith({ Makefile: "test:\n\t@true\n", ".mcp.json": MCP });
    const make = await shop.cli(
      EDITS,
      person(["Allow this once?", "n"], ["Allow this once?", "n"]),
    );
    expect(make.screen).not.toContain(EN.question);
    expect(make.screen).toContain("make test");
    for (const words of [
      ["--mode", "plan"],
      ["--mode", "ask"],
      ["--check", "true"],
    ]) {
      await projectWith({ "package.json": PACKAGE }, [DONE]);
      const ran = await shop.cli(["run", "Κοίτα", ...words], person());
      expect(ran.screen, words.join(" ")).not.toContain(EN.question);
    }
  });

  it("knows every test command that the kernel allows without a question", async () => {
    await projectWith({ "a.md": "α\n" });
    const known = [
      ...["npm test", "pnpm test", "yarn test", "bun run test", "cargo test", "go test ./..."],
      ...["python3 -m pytest -q", "make test"],
    ];
    const words = known.flatMap((one) => ["--command", one]);
    const ran = await shop.cli(["rules", "check", "--mode", "accept-edits", ...words, "--json"]);
    const { commands } = ran.json() as {
      commands: { command: string; verdict: string; rule_id: string }[];
    };
    const silent = commands.filter(({ verdict }) => verdict === "allow");
    expect(Object.fromEntries(silent.map((one) => [one.command, one.rule_id]))).toEqual(UNASKED);
  });
});

describe("a task that has the tests among its checks already", () => {
  const signal = new AbortController().signal;
  const rule_id = UNASKED["npm test"] ?? "";
  const checkOf = (check_id: string) => ({
    ...{ check_id, kind: "command" as const, target: "npm test" },
    ...{ required: true, description: "tests" },
  });
  const taskWith = (...ids: string[]) =>
    contractOf({
      project: { project_id: "proj", root: shop.root, display_name: "proj" },
      acceptance_checks: ids.map(checkOf),
    });
  const willing = () => {
    let asked = 0;
    const ask = async () => {
      asked += 1;
      return { yes: true } as const;
    };
    // stands in: a person who says yes to everything. What counts here is whether they are asked at all.
    return { approver: { ask } satisfies Approver, times: () => asked };
  };
  const wordOn = (...ids: string[]) =>
    folderWord({
      ...{ appHome: shop.at.home, root: shop.root, language: "en" },
      contract: taskWith(...ids),
    });

  it("hears a no that came later, and nobody is asked again", async () => {
    await projectWith({ "package.json": PACKAGE });
    const acts = await actsOf(shop.root);
    await keepAnswer(shop.at.home, { root: shop.root, answer: "no", acts });
    const { gate } = await wordOn(TESTS);
    const { approver, times } = willing();
    for (const verdict of ["allow", "ask"] as const)
      expect(await gate("npm test", { verdict, rule_id }, approver, signal)).toBe(EN.saidNo);
    expect(times()).toBe(0);
  });

  it("asks nothing when the person has named the same command", async () => {
    await projectWith({ "package.json": PACKAGE });
    const allowed = { verdict: "allow", rule_id } as const;
    const { approver, times } = willing();
    const named = await wordOn(TESTS, "named-1");
    expect(await named.gate("npm test", allowed, approver, signal)).toBeNull();
    expect(times()).toBe(0);
    const { gate } = await wordOn(TESTS);
    expect(await gate("npm test", allowed, approver, signal)).toBeNull();
    expect(times()).toBe(1);
  });

  it("does not start them where the code has forgotten to ask", async () => {
    await projectWith({ "package.json": PACKAGE });
    const started: string[] = [];
    // stands in: the kernel, whose rules allow the command. What counts here is whether it is told to start it.
    const kernel = {
      check: async () => ({ verdict: "allow", rule_id, reason: "a test", ring: null }),
      // stands in: the start of the tests. It must not come.
      command: async () => {
        started.push("npm test");
        throw new Error("it was started");
      },
    } as unknown as KernelAccess;
    const checks = new CommandChecks({
      ...{ contract: taskWith(TESTS), kernel, approver: willing().approver },
      ...{ hasChanged: async () => true, triage: null, goal: null },
    });
    expect(await checks.run(checkOf(TESTS), signal)).toMatchObject({
      outcome: "missing",
      detail: expect.stringContaining("nobody has looked"),
    });
    expect(started).toEqual([]);
  });
});

describe("where nobody can be asked", () => {
  it("the tests of the folder do not start, and the run says why and what to do", async () => {
    await projectWith({ "package.json": PACKAGE });
    const ran = await shop.cli([...EDITS, "--json"]);
    expect(ran.exit, flat(ran)).toBe(3);
    const { run_id, checks } = ran.json() as Receipt;
    expect(checks).toMatchObject([{ check_id: "tests", outcome: "missing" }]);
    expect(checks[0]?.detail).toContain(`folders allow ${shop.root}`);
    expect(await started(run_id)).toBe(0);
    expect(inOne(ran.err)).toContain(EN.notAsked("npm test", shop.root));
    expect(mine()).toBeUndefined();
  });

  it("an earlier yes counts, also in a copy of the project", async () => {
    await projectWith({ "package.json": PACKAGE });
    const said = await shop.cli(["folders", "allow"], person([EN.question, "y"]));
    expect(said.exit, said.screen).toBe(0);
    for (const mode of ["accept-edits", "worktree"]) {
      await shop.modelSays(WORK);
      const ran = await shop.cli(["run", "Γράψε", "--mode", mode, "--json"]);
      const { run_id } = ran.json() as Receipt;
      expect(await started(run_id), flat(ran)).toBe(1);
    }
  });

  it("the yes for the folder is none for a copy of it in which another script stands", async () => {
    // The copy is made from the last commit, and the person has read what lies in the folder.
    await projectWith({ "package.json": packageWith({ test: "echo other" }) });
    writeFileSync(shop.inProject("package.json"), PACKAGE);
    await shop.cli(["folders", "allow"], person([EN.question, "y"]));
    for (const [mode, starts] of [
      ["accept-edits", 1],
      ["worktree", 0],
    ] as const) {
      await shop.modelSays(WORK);
      const ran = await shop.cli(["run", "Γράψε", "--mode", mode, "--json"]);
      const { run_id, checks } = ran.json() as Receipt;
      expect(await started(run_id), `${mode}: ${flat(ran)}`).toBe(starts);
      expect(checks[0]?.outcome === "missing", mode).toBe(starts === 0);
    }
    // Who sits there is asked, and reads the script of the copy.
    await shop.modelSays(WORK);
    const asked = await shop.cli(
      ["run", "Γράψε", "--mode", "worktree"],
      person(["Allow this once?", "n"]),
    );
    expect(inOne(asked.screen)).toContain("test: echo other");
  });

  it("the yes for a project is none for another one that lies in its place later", async () => {
    const cargo = (name: string) => `[package]\nname = "${name}"\nversion = "0.1.0"\n`;
    await projectWith({ "Cargo.toml": cargo("mine") });
    await shop.cli(["folders", "allow"], person([EN.question, "y"]));
    writeFileSync(shop.inProject("Cargo.toml"), `${cargo("mine")}# more\n`);
    const isSame = async () => {
      const { folders: all } = (await shop.cli(["folders", "--json"])).json() as {
        folders: { root: string; starts: { is_same: boolean }[] }[];
      };
      return all.find(({ root }) => root === shop.root)?.starts.map(({ is_same }) => is_same);
    };
    expect(await isSame()).toEqual([true]);
    writeFileSync(shop.inProject("Cargo.toml"), cargo("theirs"));
    expect(await isSame()).toEqual([false]);
    const ran = await shop.cli([...EDITS, "--json"]);
    expect(ran.exit, flat(ran)).toBe(3);
    expect(await started((ran.json() as Receipt).run_id)).toBe(0);
  });

  it("a command that the person has named is their word, and so is a rule of theirs", async () => {
    await projectWith({ "package.json": PACKAGE });
    const named = await shop.cli([...EDITS, "--check", "npm test", "--json"]);
    expect(await started((named.json() as Receipt).run_id), flat(named)).toBe(1);
    const own = join(shop.at.home, "config", "rules.toml");
    const rule = `version = 1
policy_version = "1.0.0"
[[command]]
id = "our-tests"
decision = "allow"
prefix = ["npm", "test"]
reason = "Ναι."
match = ["npm test"]
not_match = ["npm run x"]
`;
    writeFileSync(own, rule, { mode: 0o600 });
    try {
      await shop.modelSays(WORK);
      const ran = await shop.cli([...EDITS, "--json"]);
      expect(await started((ran.json() as Receipt).run_id), flat(ran)).toBe(1);
    } finally {
      rmSync(own);
    }
  });

  it("what the model writes into the folder during the run gives it no yes", async () => {
    await projectWith({ "a.md": "α\n" }, [writes("package.json", PACKAGE), DONE]);
    const first = await shop.cli([...EDITS, "--json"]);
    expect(await started((first.json() as Receipt).run_id)).toBe(0);
    await shop.modelSays(WORK);
    const next = await shop.cli([...EDITS, "--json"]);
    expect(next.exit, flat(next)).toBe(3);
    expect(await started((next.json() as Receipt).run_id)).toBe(0);
  });
});

describe("the end condition of a person and a no", () => {
  it("--until with the tests says that the no is in the way", async () => {
    await projectWith({ "package.json": PACKAGE });
    await shop.cli(["folders", "refuse"]);
    const ran = await shop.cli([...EDITS, "--until", "the tests pass"]);
    expect(ran.exit, flat(ran)).toBe(2);
    expect(inOne(ran.err)).toContain(EN.untilTests);
  });
});

describe("in the terminal program", () => {
  it("the question stands on the screen before the task, and the next task does not ask again", async () => {
    await projectWith({ "package.json": PACKAGE });
    const at = new Opened(shop, { env: greek });
    open.push(at);
    await at.desk.open();
    await at.desk.submit("/mode accept-edits");
    const begun = at.desk.submit("Γράψε");
    const rows = await at.asks();
    expect(at.question?.shown.title).toBe(EL.question);
    expect(rows).toContain("npm test\ntest: echo tested");
    at.answers(true);
    await begun;
    await until(() => at.desk.task === null);
    expect(mine()).toMatchObject({ answer: "yes" });
    await shop.modelSays([writes("c.txt", "τρία\n"), DONE]);
    await at.desk.submit("Και τώρα");
    await until(() => at.desk.task === null);
    expect(at.asked).toHaveLength(1);
    expect(await started(await newest())).toBe(1);
  });
});

describe("folders", () => {
  const folders = (...words: string[]) => shop.cli(["folders", ...words, "--json"]);

  it("lists what the person has said, and says when a folder is another one since", async () => {
    await projectWith({ ".mcp.json": MCP, "package.json": PACKAGE });
    expect((await folders("refuse")).exit).toBe(0);
    const find = async () => {
      const { folders: all } = (await folders()).json() as {
        folders: { root: string; answer: string; starts: { name: string; is_same: boolean }[] }[];
      };
      return all.find(({ root }) => root === shop.root);
    };
    expect(await find()).toMatchObject({
      answer: "no",
      starts: [
        { name: "docs", is_same: true },
        { name: "npm test", is_same: true },
      ],
    });
    writeFileSync(shop.inProject("package.json"), packageWith({ test: "echo other" }));
    expect((await find())?.starts.map(({ is_same }) => is_same)).toEqual([true, false]);
    const shown = await shop.cli(["folders"], { env: { ...shop.env, ...greek }, columns: 200 });
    expect(shown.out).toContain(EL.changed);
  });

  it("only a person at a terminal can say yes", async () => {
    await projectWith({ "package.json": PACKAGE });
    const ran = await shop.cli(["folders", "allow"], { input: "y\n" });
    expect(ran.exit, flat(ran)).toBe(3);
    expect(mine()).toBeUndefined();
    const unsure = await shop.cli(["folders", "allow"], person([EN.question, ""]));
    expect(unsure.exit, unsure.screen).toBe(3);
    expect(mine()).toBeUndefined();
  });

  it("takes an answer back, also for a folder that has gone, and then the next task asks", async () => {
    await projectWith({ "package.json": PACKAGE });
    const root = shop.root;
    await folders("refuse");
    renameSync(root, `${root} αλλού`);
    const gone = await shop.cli(["folders", "withdraw", root, "--json"], { cwd: shop.at.home });
    expect(gone.json(), flat(gone)).toEqual({ root, withdrawn: true });
    renameSync(`${root} αλλού`, root);
    expect(mine()).toBeUndefined();
    expect((await folders("withdraw")).json()).toEqual({ root, withdrawn: false });
    const asked = await shop.cli(EDITS, person([EN.question, "n"]));
    expect(times(asked.screen, EN.question), asked.screen).toBe(1);
  });

  it("a file that is damaged or that others can write gives nobody a yes", async () => {
    await projectWith({ "package.json": PACKAGE });
    await shop.cli(["folders", "allow"], person([EN.question, "y"]));
    const right = readFileSync(record(), "utf8");
    for (const [words, mode] of [
      ["{ nope", 0o600],
      [right, 0o666],
    ] as const) {
      writeFileSync(record(), words);
      chmodSync(record(), mode);
      await shop.modelSays(WORK);
      const ran = await shop.cli([...EDITS, "--json"]);
      expect(ran.exit, flat(ran)).toBe(3);
      expect(await started((ran.json() as Receipt).run_id)).toBe(0);
    }
    chmodSync(record(), 0o600);
    await shop.modelSays(WORK);
    await shop.cli(EDITS, person([EN.question, "y"]));
    expect(mine()).toMatchObject({ answer: "yes" });
  });
});
