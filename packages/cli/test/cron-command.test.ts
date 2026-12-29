/**
 * `cron command` over the real kernel: a job that runs one command and asks no model. It is shown whole, only a person at a terminal says yes to
 * it, and the rules are asked before anything is saved. Nothing runs here. What becomes of such a job stands in job-command.test.ts.
 */
import { rmSync } from "node:fs";
import {
  blueprintText,
  type CommandBlueprint,
  CRON_PROJECT,
  contractFor,
  type JobBlueprint,
  parseJobBlueprint,
} from "@harness/cron";
import { type ContractTypes, decode } from "@harness/protocol";
import { isCommandRun, isKeptCommand } from "@harness/runtime";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { OwnerRules } from "../../tools/test/support/rules.ts";
import { calendarOf } from "../src/gateway/calendar.ts";
import { commandIn, isCommandOfPerson } from "../src/runs.ts";
import { Workshop } from "./support/workshop.ts";

type Job = ContractTypes["CronJob"];

let shop: Workshop;
const greek = { LANG: "el_GR.UTF-8" };

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("κανείς δεν ρωτά"))]);
});
beforeEach(() => rmSync(`${shop.at.home}/config/rules.toml`, { force: true }));
afterAll(() => shop.close());

const kept = async (): Promise<Job[]> =>
  (
    (await shop.at.system.call("cron.list", { limit: 100, cursor: null })) as unknown as {
      items: Job[];
    }
  ).items;

async function doesOf({ blueprint_sha256: sha256 }: Job): Promise<JobBlueprint> {
  const { data_hex } = await shop.at.system.call("store.get_blob", {
    ...{ sha256, project_id: CRON_PROJECT },
  });
  return parseJobBlueprint(JSON.parse(Buffer.from(data_hex, "hex").toString("utf8")));
}

/** The command line with somebody at the terminal who answers. */
const asked = (answer: string, ...words: string[]) =>
  shop.cli(["cron", "command", ...words], {
    ...{ isTerminal: true, replies: [["Save this job?", answer]] },
  });

describe("a job that runs a command and asks no model", () => {
  it("shows the whole command in Greek, and is saved after a yes with its project, its rights and its limit", async () => {
    const line = `git log --since=yesterday --format='%h %s' ${"docs/μέρος ".repeat(30)}| head -20`;
    const said = await shop.cli(["cron", "command", "κάθε μέρα στις 7", "--", line], {
      ...{ env: { ...shop.env, ...greek }, isTerminal: true },
      replies: [["Να αποθηκευτεί η δουλειά;", "ναι"]],
    });
    expect(said, said.err).toMatchObject({ exit: 0 });
    const shown = said.screen.replace(/\s+/g, " ");
    for (const words of [
      `Εντολή: ${line}`,
      `Έργο: ${shop.root}`,
      "Τι κάνει: μόνο διαβάζει",
      "Δικαιώματα: διαβάζει όλο το έργο · τρέχει εντολές",
      "Το πολύ: 30 λεπτά",
      "Απάντηση σε: μόνο στο ιστορικό της",
      "αποθηκεύτηκε",
    ])
      expect(shown).toContain(words);
    const [job] = await kept();
    expect(job).toMatchObject({
      origin_kind: "human",
      permissions: [
        { permission: "fs_read", scopes: ["."] },
        { permission: "process_exec", scopes: ["*"] },
      ],
    });
    expect(job).not.toHaveProperty("delivery_channel");
    expect(await doesOf(job as Job)).toEqual({
      ...{ format: "cron_blueprint/1", kind: "person_command", command: line, mode: "plan" },
      ...{ project: expect.objectContaining({ root: shop.root }), editable_scope: [] },
      deadline_minutes: 30,
    });
  });

  it("keeps the words of a program as they were typed, so that a space in one makes no two of it", async () => {
    const said = await asked("y", "every hour", "--", "cat", "my file.txt", "it's", "a=$HOME");
    expect(said, said.err).toMatchObject({ exit: 0 });
    const job = (await kept()).find(({ name }) => name.startsWith("cat ")) as Job;
    expect(await doesOf(job)).toMatchObject({
      command: `cat 'my file.txt' 'it'\\''s' 'a=$HOME'`,
    });
  });

  it("is a run of the kind that a command after ! is, so nobody counts it as work of a model", () => {
    const does: CommandBlueprint = {
      ...{ format: "cron_blueprint/1", kind: "person_command", command: "git status" },
      project: { project_id: "demo", root: "/work/demo", display_name: "demo" },
      ...{ mode: "worktree", editable_scope: ["docs"], deadline_minutes: 5 },
    };
    const contract = contractFor(does, {
      ...{ exec_id: "ex-1", root: "/work/copy", baseRevision: "a".repeat(40) },
      startedAt: new Date("2026-12-26T09:00:00.000Z"),
    });
    expect([isCommandRun(contract), isKeptCommand(contract)]).toEqual([true, false]);
    expect(isCommandOfPerson(contract)).toBe(true);
    expect(commandIn(contract.goal)).toBe("git status");
    expect(contract).toMatchObject({
      ...{ mode: "worktree", editable_scope: ["docs"], caps: { max_wall_ms: 300_000 } },
      ...{ project: { root: "/work/copy" }, deadline_utc: "2026-12-26T09:05:00.000Z" },
      privacy: { local_only: true, allowed_providers: [] },
    });
  });

  it("is not saved without a yes, and no option stands for the yes", async () => {
    const before = await kept();
    const no = await asked("n", "every day at 9", "--", "git status");
    expect([no.exit, no.screen]).toEqual([0, expect.stringContaining("nothing was saved")]);
    const alone = await shop.cli(["cron", "command", "every day at 9", "--", "git status"]);
    expect(alone.exit).not.toBe(0);
    expect(alone.err).toContain("Command: git status");
    expect(alone.err).toContain("only you can say yes to such a job, so it needs a terminal");
    const early = await shop.cli([
      "cron",
      "command",
      "every day at 9",
      "--yes",
      "--",
      "git status",
    ]);
    expect(early).toMatchObject({ exit: 2 });
    expect(await kept()).toEqual(before);
  });

  it("is refused at once when the rules refuse it, with their reason and what helps", async () => {
    const before = await kept();
    const plan = await asked("y", "every day at 9", "--", "touch new.txt");
    expect(plan.exit).toBe(6);
    expect(plan.err).toContain("the rules refuse this command, so nothing was saved");
    expect(plan.err).toContain("With --mode worktree it works in a copy of the project");
    new OwnerRules(shop.at.home).command("deny", ["git", "status"]);
    const own = await asked("y", "every day at 9", "--mode", "worktree", "--", "git status");
    expect([own.exit, own.err]).toEqual([6, expect.stringContaining("nothing was saved")]);
    expect(own.err).not.toContain("With --mode worktree");
    expect(await kept()).toEqual(before);
  });

  it("says before the yes that the rules will ask each time", async () => {
    new OwnerRules(shop.at.home).command("ask", ["git", "status"]);
    const inCopy = ["every day at 9", "--mode", "worktree", "--"];
    const said = await asked("n", ...inCopy, "git status");
    expect(said.err.replace(/\s+/g, " ")).toContain(
      "your rules ask before this command. Each time it waits for your yes on the phone or the page, for 30 minutes at most",
    );
    const longer = await asked("n", ...inCopy.toSpliced(-1, 0, "--deadline", "600"), "git status");
    expect(longer.err.replace(/\s+/g, " ")).toContain("for 60 minutes at most");
    const free = await asked("n", ...inCopy, "git log -1");
    expect([free.exit, free.err]).toEqual([0, expect.not.stringContaining("your rules ask")]);
  });

  it("shows a line to its last sign, however long it is, with each space in it, and what is hidden in any other row", async () => {
    const long = `printf 'a   b' ${"x ".repeat(6_000)}| cat THE-END`;
    const said = await asked("n", "every day at 9", "--", long);
    expect([said.exit, said.screen.replaceAll("\n  ", " ")]).toEqual([
      0,
      expect.stringContaining(`Command: ${long}\nProject: `),
    ]);
    const other = await asked("n", "every day at 9", "--channel", "a\u202eb", "--", "git status");
    expect(other.screen).toContain("Answer to: a‹U+202E›b\n");
  });

  it("takes the examples of its own help as they stand there", async () => {
    const help = (await shop.cli(["cron", "command", "--help"])).out;
    const examples = [...help.matchAll(/^ +cron command "([^"]+)" -- (.+)$/gm)];
    expect(examples).toHaveLength(2);
    for (const [, when = "", line = ""] of examples) {
      const said = await asked(
        "n",
        when,
        "--",
        ...(/^".*"$/.test(line) ? [line.slice(1, -1)] : line.split(" ")),
      );
      expect([said.exit, said.screen]).toEqual([0, expect.stringContaining("nothing was saved")]);
    }
  });

  it.each([
    ["no command", ["every day at 9", "--"], "needs the COMMAND"],
    ["a sign that nobody would see", ["every day at 9", "--", "echo a\u202eb"], "does not show"],
    ["a second line", ["every day at 9", "--", "git status\nrm -r docs"], "a second line"],
    ["a mode that changes the project", ["every day at 9", "--mode", "ask", "--", "ls"], "plan or"],
    ["places of a plan", ["every day at 9", "--scope", "docs", "--", "ls"], "changes nothing"],
    ["no time", ["every day at 9", "--deadline", "0", "--", "ls"], "--deadline is"],
    ["words that are no schedule", ["κάποτε", "--", "ls"], ""],
  ])("refuses %s", async (_what, words, why) => {
    const before = await kept();
    const said = await asked("y", ...words);
    expect({ exit: said.exit, err: said.err }).toEqual({
      exit: 2,
      err: expect.stringContaining(why),
    });
    expect(await kept()).toEqual(before);
  });
});

describe("whoever is no person", () => {
  it("proposes no such job: the calendar refuses it, and so does the kernel when it is asked without the calendar", async () => {
    const { system, home } = shop.at;
    const does: CommandBlueprint = {
      ...{ format: "cron_blueprint/1", kind: "person_command", command: "git status" },
      project: { project_id: "demo", root: shop.root, display_name: "demo" },
      ...{ mode: "plan", editable_scope: [], deadline_minutes: 5 },
    };
    const { session_id } = await system.call("ledger.session_create", {
      ...{ surface: "tui", mode: "accept_edits", model_profile: "replay", project_id: "demo" },
    });
    const contract = decode("TaskContract", {
      ...{ run_id: "run-proposes", session_id, contract_revision: 1, base_revision: null },
      ...{ project: does.project, goal: "Κάθε μέρα το ίδιο", mode: "accept_edits" },
      ...{ editable_scope: ["."], tool_classes: ["shell", "cron", "read"], caps: {} },
      privacy: { local_only: true, allowed_providers: [] },
      acceptance_checks: [
        { check_id: "c", kind: "command", description: "d", target: "true", required: true },
      ],
    });
    const { run } = await system.call("run.submit", { contract, command_id: "proposes" });
    const { run_id, lease_epoch } = run;
    const calendar = await calendarOf(system, home);
    const proposal = calendar.propose({
      ...{ name: "a command of a model", text: "every day at 9", timezone: "UTC", does },
    });
    await expect(calendar.ask(proposal, run)).rejects.toMatchObject({ code: "ERR_CRON_COMMAND" });

    const blob = await system.call("store.put_blob", {
      ...{ project_id: CRON_PROJECT, retention_class: "permanent" },
      data_hex: Buffer.from(blueprintText(does)).toString("hex"),
    });
    const { does: _does, ...row } = proposal.job;
    const [next_run_utc = null] = proposal.next_utc;
    const job = { ...row, blueprint_sha256: blob.sha256, next_run_utc };
    await expect(system.call("cron.propose", { run_id, lease_epoch, job })).rejects.toThrow(
      "this kernel does not know this kind of job",
    );
    expect(await kept()).not.toContainEqual(expect.objectContaining({ name: row.name }));
  });
});
