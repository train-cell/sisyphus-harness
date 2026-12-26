/** Background jobs of the model, with the real kernel and the real sandbox: a job starts and its turn goes on, it is listed and read,
 * it is stopped, and its end is in the line of its session once, in the form that the runtime reads. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SessionMessages } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { KernelTools } from "../src/kernel/access.ts";
import type { Question } from "../src/run/approver.ts";
import { removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);

const WAITS = "$| = 1;\nprint qq(began\\n);\nsleep 30;\n";

/** Asks again until the answer is right, for a job that needs a moment to print or to end. */
async function until(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const stop = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > stop) throw new Error("it did not happen in time");
    await new Promise((done) => setTimeout(done, 100));
  }
}

describe("background jobs", () => {
  it("a command in the background starts a job, and its turn goes on at once", async () => {
    const { call: direct, rules, system, grant } = await world({ files: { "wait.pl": WAITS } });
    rules.command("allow", ["perl", "wait.pl"]);
    // The job tool is on the shelf, as run_status is: the model loads it, then calls it by tool_search.
    await direct("tool_search", { load: ["job"] });
    const job = (arguments_: object) =>
      direct("tool_search", { call: "job", arguments: arguments_ });
    const began = Date.now();
    const started = await direct("bash", { command: "perl wait.pl", background: true });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    expect({ ok: started.ok, found: id !== "" }).toEqual({ ok: true, found: true });
    expect(Date.now() - began).toBeLessThan(10_000);

    expect((await job({ action: "list" })).text).toContain(`${id} running`);
    await until(async () => (await job({ action: "read", job_id: id })).text.includes("began"));

    const stopped = await job({ action: "stop", job_id: id });
    expect(stopped.text).toContain(`job ${id} is being stopped`);
    const session_id = grant.run.session_id;
    await until(async () => {
      const [found] = await system.call("jobs.list", { session_id, limit: 5 });
      return found?.state === "ended";
    });

    // Its end is in the line of the session, once, in the form that the runtime reads.
    const waiting = await new SessionMessages(system, session_id).waiting();
    const told = waiting.filter((message) => message.kind === "job");
    expect(told.map((message) => message.kind === "job" && message.job.jobId)).toEqual([id]);
    expect(told[0]?.text).toContain(`The background job ${id} was stopped`);
    expect((await job({ action: "list" })).text).toMatch(new RegExp(`${id} ended .*\\(stopped\\)`));
  });
});

describe("background jobs: reading, time and the words of the tools", () => {
  const GREEK = "$| = 1;\nprint qq(δοκιμή\\n) x 3;\n";
  const ESCAPES = "$| = 1;\nprint qq(\\e[31mβγ\\e[0m\\n);\nsleep 30;\n";
  /** The head of a read: `[job ID state, bytes FROM-TO of TOTAL]`, then the data. */
  const HEAD = /bytes (\d+)-(\d+) of (\d+)\]\n([\s\S]*)$/;

  it("reads a job in pieces of seven bytes: each piece is whole letters, and the pieces together are the output", async () => {
    const { call: direct, rules } = await world({ files: { "greek.pl": GREEK } });
    rules.command("allow", ["perl", "greek.pl"]);
    await direct("tool_search", { load: ["job"] });
    const job = (arguments_: object) =>
      direct("tool_search", { call: "job", arguments: arguments_ });
    const started = await direct("bash", { command: "perl greek.pl", background: true });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    await until(async () => (await job({ action: "list" })).text.includes(`${id} ended`));
    const read = async (offset: number, limit: number) => {
      const out = HEAD.exec((await job({ action: "read", job_id: id, offset, limit })).text);
      if (out === null) throw new Error("a read gives no head");
      return {
        from: Number(out[1]),
        next: Number(out[2]),
        total: Number(out[3]),
        data: out[4] ?? "",
      };
    };
    const whole = await read(0, 4096);
    expect(whole.data).toBe("δοκιμή\nδοκιμή\nδοκιμή\n");
    const pieces: string[] = [];
    for (let offset = 0; offset < whole.total; ) {
      const piece = await read(offset, 7);
      expect(piece.from).toBe(offset);
      expect(piece.data).not.toContain("\ufffd");
      expect(piece.next).toBeGreaterThan(offset);
      pieces.push(piece.data);
      offset = piece.next;
    }
    expect(pieces.join("")).toBe(whole.data);
  });

  it("a read gives at most what the settings allow, and a larger limit is refused", async () => {
    const { call: direct, rules } = await world({
      files: { "wait.pl": WAITS },
      settings: { outputBytes: 64 } as never,
    });
    rules.command("allow", ["perl", "wait.pl"]);
    const started = await direct("bash", { command: "perl wait.pl", background: true });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    await until(async () =>
      (await direct("job", { action: "read", job_id: id })).text.includes("began"),
    );
    const refused = await direct("job", { action: "read", job_id: id, limit: 65 });
    expect({ ok: refused.ok, code: refused.code }).toEqual({
      ok: false,
      code: "ERR_TOOL_ARGUMENTS",
    });
    const alone = await direct("job", { action: "read", job_id: id });
    expect(HEAD.exec(alone.text)?.[4]?.length ?? 0).toBeLessThanOrEqual(64);
    await direct("job", { action: "stop", job_id: id });
  });

  it("a job runs for 30 minutes unless seconds says more, and the kernel takes what the tool sends", async () => {
    const { call: direct, rules, system, grant } = await world({ files: { "wait.pl": WAITS } });
    rules.command("allow", ["perl", "wait.pl"]);
    await direct("tool_search", { load: ["job"] });
    const job = (arguments_: object) =>
      direct("tool_search", { call: "job", arguments: arguments_ });
    const tooLong = await direct("bash", {
      command: "perl wait.pl",
      background: true,
      seconds: 86401,
    });
    expect({ ok: tooLong.ok, code: tooLong.code }).toEqual({
      ok: false,
      code: "ERR_TOOL_ARGUMENTS",
    });
    const notBackground = await direct("bash", { command: "perl wait.pl", seconds: 601 });
    expect({ ok: notBackground.ok, code: notBackground.code }).toEqual({
      ok: false,
      code: "ERR_TOOL_ARGUMENTS",
    });
    const started = await direct("bash", {
      command: "perl wait.pl",
      background: true,
      seconds: 1800,
    });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    expect(started.ok).toBe(true);
    const [found] = await system.call("jobs.list", { session_id: grant.run.session_id, limit: 5 });
    expect({ id: found?.job_id, state: found?.state }).toEqual({ id, state: "running" });
    expect((await job({ action: "stop", job_id: id })).text).toContain("is being stopped");
  });

  it("a job ends no later than the deadline of its run, when that is sooner than its time", async () => {
    const deadline = new Date(Date.now() + 8_000);
    const {
      call: direct,
      rules,
      system,
      grant,
    } = await world({
      files: { "wait.pl": WAITS },
      contract: { deadline_utc: deadline.toISOString() },
    });
    rules.command("allow", ["perl", "wait.pl"]);
    const started = await direct("bash", { command: "perl wait.pl", background: true });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    expect(started.ok).toBe(true);
    await until(async () => {
      const [found] = await system.call("jobs.list", {
        session_id: grant.run.session_id,
        limit: 5,
      });
      return found?.state === "ended";
    }, 30_000);
    const [found] = await system.call("jobs.list", { session_id: grant.run.session_id, limit: 5 });
    expect(found?.job_id).toBe(id);
    expect(Date.parse(found?.ended_at ?? "")).toBeLessThanOrEqual(deadline.getTime() + 2_000);
  });

  it("a yes of a person to a job holds when the deadline of the run is sooner than the time of the job", async () => {
    let approve: (question: Question) => Promise<string>;
    const at = await world({
      files: { "a.txt": "α\n" },
      contract: { deadline_utc: new Date(Date.now() + 120_000).toISOString() },
      // stands in: the person at the screen, who says yes in the real kernel to exactly what the question says.
      approver: { ask: async (question) => ({ yes: true, approvalId: await approve(question) }) },
    });
    approve = async ({ request, wallMs, background }) => {
      if (request === null) throw new Error("this question is not for the kernel");
      const { approval } = await at.system.call("trust.approval_create", {
        run_id: at.contract.run_id,
        lease_epoch: (await at.store.open()).run.lease_epoch,
        request,
        ...(wallMs === undefined ? {} : { wall_ms: wallMs }),
        ...(background === true ? { background } : {}),
      });
      const { approval_id, decision_revision } = approval;
      await at.owner.call("trust.approval_resolve", {
        ...{ approval_id, decision: "approved", decided_by: { kind: "owner", id: "owner" } },
        ...{ decided_by_surface: "tui", decision_revision },
        decided_utc: "2026-12-23T10:00:00.000Z",
      });
      // A person reads the question for a moment, and the deadline comes nearer.
      await new Promise((done) => setTimeout(done, 20));
      return approval_id;
    };
    at.rules.command("ask", ["cp"], { isForPerson: true });
    const started = await at.call("bash", { command: "cp a.txt b.txt", background: true });
    expect(started).toMatchObject({ ok: true });
    await until(async () => existsSync(join(at.root, "b.txt")));
  });

  it("a job without its ID is refused with the code of wrong arguments", async () => {
    const { call: direct } = await world();
    await direct("tool_search", { load: ["job"] });
    const read = await direct("tool_search", { call: "job", arguments: { action: "read" } });
    expect({ ok: read.ok, code: read.code }).toEqual({ ok: false, code: "ERR_TOOL_ARGUMENTS" });
  });

  it("in a plan, a job of another run of the session is listed and read, and is not stopped", async () => {
    const {
      call: direct,
      rules,
      system,
      grant,
      contract,
      home,
    } = await world({
      files: { "wait.pl": WAITS },
    });
    rules.command("allow", ["perl", "wait.pl"]);
    const started = await direct("bash", { command: "perl wait.pl", background: true });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    const plan = await system.call("run.submit", {
      contract: { ...contract, run_id: "run-plan", mode: "plan" },
    });
    expect(plan.run.session_id).toBe(grant.run.session_id);
    const kernel = await KernelTools.connect({ appHome: home, run: plan.run });
    try {
      expect((await kernel.jobs()).map((one) => one.job_id)).toContain(id);
      await expect(kernel.jobStop(id)).rejects.toMatchObject({ code: "ERR_TOOL_PLAN" });
      const [found] = await system.call("jobs.list", {
        session_id: grant.run.session_id,
        limit: 5,
      });
      expect(found?.state).toBe("running");
    } finally {
      kernel.close();
    }
    await direct("tool_search", { load: ["job"] });
    expect(
      (await direct("tool_search", { call: "job", arguments: { action: "stop", job_id: id } }))
        .text,
    ).toContain("is being stopped");
  });

  it("a job of another conversation in the project is not listed, not read and not stopped", async () => {
    const given = await world({ files: { "wait.pl": WAITS } });
    const { call: direct, rules, system, grant, contract, home } = given;
    rules.command("allow", ["perl", "wait.pl"]);
    const started = await direct("bash", { command: "perl wait.pl", background: true });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    const project_id = contract.project.project_id ?? null;
    const { session_id } = await system.call("ledger.session_create", {
      ...{ surface: "tui", mode: "ask", model_profile: "here/small", project_id },
    });
    const other = await system.call("run.submit", {
      contract: { ...contract, run_id: "run-beside", session_id },
    });
    const kernel = await KernelTools.connect({ appHome: home, run: other.run });
    try {
      expect(await kernel.jobs()).toEqual([]);
      const refused = { code: "ERR_NOT_FOUND" };
      await expect(kernel.jobRead(id, 0, 10)).rejects.toMatchObject(refused);
      await expect(kernel.jobStop(id)).rejects.toMatchObject(refused);
    } finally {
      kernel.close();
    }
    const of = { session_id: grant.run.session_id, limit: 5 };
    expect(await system.call("jobs.list", of)).toMatchObject([{ job_id: id, state: "running" }]);
    await system.call("jobs.stop", { job_id: id });
  });

  it("what the model reads has no control sign of a terminal, in the output", async () => {
    const { call: direct, rules } = await world({ files: { "esc.pl": ESCAPES } });
    rules.command("allow", ["perl", "esc.pl"]);
    await direct("tool_search", { load: ["job"] });
    const job = (arguments_: object) =>
      direct("tool_search", { call: "job", arguments: arguments_ });
    // A command with a control sign is never allowed by a rule, so the title is checked by the command line, which asks the person.
    const started = await direct("bash", { command: "perl esc.pl", background: true });
    expect(started.text).toMatch(/\[job \S+ started/);
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    await until(async () => (await job({ action: "read", job_id: id })).text.includes("βγ"));
    const listed = await job({ action: "list" });
    const read = await job({ action: "read", job_id: id });
    expect(listed.text).toContain("shell: perl esc.pl");
    expect(read.text).toContain("[31mβγ");
    expect(read.text).not.toContain("\u001b");
    await job({ action: "stop", job_id: id });
  });

  it("the description of bash says what background does, with its time", async () => {
    const { tools } = await world();
    const bash = tools.tools.find((tool) => tool.name === "bash");
    expect(bash?.description).toContain("background");
    expect(bash?.description).toContain("30 minutes");
    expect(bash?.description).toContain("86400");
  });
});

describe("background jobs: a job that is still running", () => {
  it("a read of a running job gives no letter that is cut, and the next read begins where that letter begins", async () => {
    const PARTIAL = "$| = 1;\nprint qq(a);\nprint qq(\\xCE);\nsleep 30;\n";
    const { call: direct, rules } = await world({ files: { "partial.pl": PARTIAL } });
    rules.command("allow", ["perl", "partial.pl"]);
    await direct("tool_search", { load: ["job"] });
    const job = (arguments_: object) =>
      direct("tool_search", { call: "job", arguments: arguments_ });
    const started = await direct("bash", { command: "perl partial.pl", background: true });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    await until(async () => /of 2\]/.test((await job({ action: "read", job_id: id })).text));
    const read = await job({ action: "read", job_id: id });
    expect(read.text).toMatch(/bytes 0-1 of 2\]/);
    expect(read.text).not.toContain("\ufffd");
    await job({ action: "stop", job_id: id });
  });

  it("the description of the job tool says that a job ends with its run", async () => {
    const { tools } = await world();
    const bash = tools.tools.find((tool) => tool.name === "bash");
    expect(bash?.description).toContain("ends with its run");
  });
});
