/** A command in the foreground that runs as a job (M1.9 point 2, §7.6): its answer is the one of a command of its own, what it prints is there while
 * it works, and one that takes longer than the call waits goes on. The real kernel and sandbox. */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandContract, KernelRunStore, SessionMessages, withSnapshots } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { KernelTools } from "../src/kernel/access.ts";
import { PrintedLines } from "../src/run/printed.ts";
import { toolSettings } from "../src/settings.ts";
import { read, removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);

const PROGRAMS = {
  "say.pl": "$| = 1;\nprint qq(\\e[31mγειά\\e[0m\\n);\n",
  "fail.pl": "print qq(one\\rtwo\\n); exit 3;\n",
  "lost.pl": "print STDERR qq(ENOTFOUND example.com\\n); exit 1;\n",
  "killed.pl": "$| = 1;\nprint qq(before\\n);\nkill 'KILL', $$;\nsleep 5;\n",
  "much.pl": "print qq(line $_ of many, so that it is long enough\\n) for 1..2000;\n",
  "huge.pl": "print qq(line $_ of many, so that it is long enough\\n) for 1..9000;\n",
  "both.pl": "$| = 1;\nprint qq(out\\n);\nprint STDERR qq(err\\n);\nprint qq(out again\\n);\n",
  "slow.pl": "$| = 1;\nprint qq(began\\n);\nsleep 1 until -e 'go.txt';\nprint qq(done\\n);\n",
};
const never = new AbortController().signal;
/** How long it took, and where the rest of a long output is, are the only words that may differ. */
const same = (text: string) =>
  text.replace(/\d+\.\d s/, "T s").replace(/All of it: .*?\]/, "All of it: …]");

async function until(check: () => Promise<boolean> | boolean, ms = 15_000): Promise<void> {
  for (const stop = Date.now() + ms; !(await check()); ) {
    if (Date.now() > stop) throw new Error("it did not happen in time");
    await new Promise((done) => setTimeout(done, 50));
  }
}
type World = Awaited<ReturnType<typeof world>>;
const jobsWaiting = async ({ system, grant }: World) =>
  (await new SessionMessages(system, grant.run.session_id).waiting()).filter(
    ({ kind }) => kind === "job",
  );
const allow = (at: World) => {
  for (const name of Object.keys(PROGRAMS)) at.rules.command("allow", ["perl", name]);
};

describe("a command that runs as a job although the call waits for it", () => {
  it("has the answer of a command of its own: the end, the code, the output, what is left out", async () => {
    const [own, job] = [
      await world({ files: PROGRAMS }),
      await world({ files: PROGRAMS, commandsAsJobs: "may go on" }),
    ];
    for (const at of [own, job]) allow(at);
    for (const name of ["say.pl", "fail.pl", "killed.pl", "much.pl", "huge.pl"]) {
      const command = `perl ${name}`;
      const [a, b] = [await own.call("bash", { command }), await job.call("bash", { command })];
      expect({ ...b, text: same(b.text), facts: undefined }, name).toEqual({
        ...{ ...a, text: same(a.text), facts: undefined },
      });
      const { handle: _a, ...known } = a.facts ?? {};
      expect(b.facts, name).toMatchObject(known);
    }
    // Nobody hears a second time of what the answers have said.
    expect(await jobsWaiting(job)).toEqual([]);
  }, 60_000);

  it("has what the command printed and its errors in the order in which they came, and a script gets them apart", async () => {
    const at = await world({ files: PROGRAMS, commandsAsJobs: "may go on" });
    allow(at);
    const { text } = await at.call("bash", { command: "perl both.pl" });
    expect(text).toMatch(/^\[exit 0, \d+\.\d s\]\nout\nerr\nout again$/);
    const lines = 'const { stdout, stderr } = await tools.bash({ command: "perl both.pl" });';
    const script = await at.call("code", { script: `${lines}\nreturn { stdout, stderr };` });
    expect(script.text).toMatch(/"stdout":\s*"out\\nout again\\n"/);
    expect(script.text).toMatch(/"stderr":\s*"err\\n"/);
  });

  it("goes on when it takes longer than the call waits: the answer says so, its changes so far are kept, and its end comes once", async () => {
    const at = await world({ files: PROGRAMS, commandsAsJobs: "may go on" });
    allow(at);
    const host = withSnapshots({
      host: at.tools,
      store: at.store,
      scratch: join(at.home, "scratch"),
    });
    const began = await at.call("bash", { command: "perl slow.pl", seconds: 1 }, never, host);
    expect(began).toMatchObject({ ok: true, effect: "done", goesOn: true });
    const [, id = ""] = /as job (\S+), for 30 minutes at most/.exec(began.text) ?? [];
    expect(began.text).toMatch(/^\[it still works after 1 s .*\]\nbegan$/);
    // A rewind says of it what it says of a job: nobody has seen what it changes from here on.
    expect((await at.events("files_begin")).map(({ background }) => background)).toEqual([
      undefined,
      true,
    ]);
    writeFileSync(join(at.root, "go.txt"), "");
    await until(async () => (await jobsWaiting(at)).length > 0);
    const told = await jobsWaiting(at);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain(`${id} ended with exit code 0`);
    expect(told[0]?.text).toContain("done");
  });

  it("is stopped with the run, and the answer has what it printed before", async () => {
    const at = await world({ files: PROGRAMS, commandsAsJobs: "may go on" });
    allow(at);
    const stop = new AbortController();
    const running = at.call("bash", { command: "perl slow.pl", seconds: 60 }, stop.signal);
    const { session_id } = at.grant.run;
    await until(
      async () => (await at.system.call("jobs.list", { session_id, limit: 1 })).length > 0,
    );
    stop.abort();
    const outcome = await running;
    expect(outcome).toMatchObject({ ok: false, code: "ERR_TOOL_STOPPED", effect: "done" });
    expect(outcome.text).toMatch(/^\[stopped, /);
    expect(await jobsWaiting(at)).toEqual([]);
  });
});

describe("the switch for long commands", () => {
  const flag = {
    ...{ flag_id: "tools.long_commands", model_id: "*", proven_benefit: false },
    ...{ times_fired_30d: 0, updated_at: "2026-03-02T10:00:00Z" },
    default_value: { kind: "switch" as const, value: false },
  };
  const settings = (value: boolean) =>
    toolSettings("m", [{ ...flag, value: { kind: "switch", value } }]);
  const wordsOf = ({ tools }: World) =>
    tools.tools.find(({ name }) => name === "bash")?.description ?? "";

  it("lets a command of the model go on as a job, says so to the model beforehand, and counts how often it did", async () => {
    const at = await world({ files: PROGRAMS, settings: settings(true) });
    allow(at);
    expect(wordsOf(at)).toContain("a command that takes longer goes on as a job");
    expect(wordsOf(at)).toContain("errors stand together");
    expect(await at.call("bash", { command: "perl say.pl" })).toMatchObject({ ok: true });
    expect(at.tools.uses()).toEqual({});
    const began = await at.call("bash", { command: "perl slow.pl", seconds: 1 });
    expect(began).toMatchObject({ ok: true, goesOn: true });
    expect(at.tools.uses()).toEqual({ "tools.long_commands": 1 });
  });

  it("is off as long as nobody turns it on: a long command ends with its time, as before", async () => {
    expect(toolSettings("m", []).longCommands).toBe(false);
    const at = await world({ files: PROGRAMS, settings: settings(false) });
    allow(at);
    expect(wordsOf(at)).toContain("Ends after 120 seconds");
    const { text, code } = await at.call("bash", { command: "perl slow.pl", seconds: 1 });
    expect(code).toBe("ERR_TOOL_TIMEOUT");
    expect(text).toMatch(/^\[stopped, because its time was over/);
  });

  it("refuses no command when all places for jobs are taken: it runs as one of its own, also for a person who looks on", async () => {
    const at = await world({ files: PROGRAMS, settings: settings(true) });
    allow(at);
    for (let n = 0; n < 8; n += 1)
      expect(await at.call("bash", { command: "perl slow.pl", background: true })).toMatchObject({
        ok: true,
      });
    const full = await at.call("bash", { command: "perl slow.pl", background: true });
    expect(full).toMatchObject({ ok: false, code: "ERR_PAUSED" });
    const short = await at.call("bash", { command: "perl fail.pl" });
    expect(same(short.text)).toBe("[exit 3, T s]\ntwo");
    let seen = "";
    const done = await at.tools.ofPerson({ command: "perl say.pl" }, never, (lines) => {
      seen += lines;
    });
    expect(done.ok).toBe(true);
    expect(seen).toBe("γειά\n");
    // What the harness says below the output is no output.
    seen = "";
    const lost = await at.tools.ofPerson({ command: "perl lost.pl" }, never, (lines) => {
      seen += lines;
    });
    expect(lost.text).toContain("ENOTFOUND example.com\n[the output speaks of a missing network");
    expect(seen).toBe("[stderr]\nENOTFOUND example.com\n");
  }, 60_000);
});

describe("the lines of a command for somebody who looks on", () => {
  it("come while it works, whole and as they stand at their end, without a credential", async () => {
    const key = ["ghp", "a".repeat(36)].join("_");
    const at = await world({
      files: {
        "bar.pl": `$| = 1;\nprint "10%"; print "\\r99%\\n"; print "key ${key.slice(0, 20)}"; sleep 1; print "${key.slice(20)}\\n";\nsleep 1 until -e 'go.txt';\nprint 'end';\n`,
      },
      commandsAsJobs: "to its end",
    });
    at.rules.command("allow", ["perl", "bar.pl"]);
    let seen = "";
    const running = at.tools.ofPerson({ command: "perl bar.pl" }, never, (lines) => {
      seen += lines;
    });
    await until(() => seen.includes("key"));
    expect(existsSync(join(at.root, "go.txt"))).toBe(false);
    expect(seen).toMatch(/^99%\nkey .*\n$/);
    expect(seen).not.toContain(key);
    writeFileSync(join(at.root, "go.txt"), "");
    expect((await running).ok).toBe(true);
    expect(seen.endsWith("\nend")).toBe(true);
    expect(read(at.root, "bar.pl")).toContain("10%");
  });
});

describe("a line that never ends", () => {
  it("goes out in pieces, and what is left of it at the end", () => {
    const seen: string[] = [];
    const lines = new PrintedLines((text) => seen.push(text));
    for (let at = 0; at < 5; at += 1) lines.add("x".repeat(5_000));
    expect(seen.map((text) => text.length)).toEqual([20_000]);
    lines.end();
    lines.end();
    expect(seen.map((text) => text.length)).toEqual([20_000, 5_000]);
  });
});

describe("the jobs of a session, as the model has them", () => {
  it("leave out the commands that the person has run by themselves", async () => {
    const at = await world({ files: PROGRAMS });
    allow(at);
    const { session_id } = at.grant.run;
    const { project, privacy } = at.contract;
    const contract = commandContract({
      ...{ run_id: "run-of-person", session_id, project, goal: "! perl say.pl" },
      ...{ mode: at.contract.mode, editable_scope: ["."], privacy, isKept: true },
    });
    const grant = await at.system.call("run.submit", { contract, command_id: "run-of-person" });
    const store = await KernelRunStore.connect({ appHome: at.home, grant });
    const kernel = await KernelTools.connect({ appHome: at.home, run: grant.run });
    try {
      await store.append({ type: "status", payload: { phase: "p" }, nextState: "running" });
      const request = {
        permission: "process_exec",
        tool_class: "shell",
        command: { shell: "perl say.pl" },
      } as const;
      const { job_id } = await kernel.job({ request, wallMs: 60_000 }, never);
      expect((await kernel.jobs()).map((job) => job.job_id)).toEqual([job_id]);
      expect(await at.kernel.jobs()).toEqual([]);
      await until(async () => (await kernel.jobRead(job_id, 0, 1)).job.state !== "running");
      await kernel.jobTold(job_id);
      expect(await jobsWaiting(at)).toEqual([]);
    } finally {
      kernel.close();
      await store.close();
    }
  });
});
