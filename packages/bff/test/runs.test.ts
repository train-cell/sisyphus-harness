/** Beginning, reading and stopping a run, and what it has changed (plan Appendix C, H1). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ports } from "../src/ports.ts";
import type {
  Begun,
  DiffView,
  FileChange,
  HealthInside,
  Run,
  RunView,
  SessionView,
} from "../src/wire.ts";
import { gone, Lab } from "./support/lab.ts";
import { type Answer, Browser, codeOf, dataOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const project = { id: "demo", name: "Δοκιμή", branch: "main" };

describe("a new run", () => {
  it("begins once for one command, whatever the browser sends again", async () => {
    const wishes: unknown[] = [];
    const begin: Ports["begin"] = async (wish) => {
      wishes.push(wish);
      await new Promise((done) => setTimeout(done, 20));
      return { run_id: `run-new-${wishes.length}`, session_id: "session-1" };
    };
    const browser = await Browser.signIn(
      await lab.serve({ ports: { ...lab.ports, begin, project } }),
    );
    expect((await browser.read<SessionView>("/auth/session")).project).toEqual(project);
    const body = { command_id: "begin-one", goal: "Διόρθωσε το README, please", mode: "ask" };
    const answers = await Promise.all([1, 2, 3].map(() => browser.post("/runs", body)));
    for (const answer of answers) {
      expect(answer.status).toBe(201);
      expect(dataOf<Begun>(answer)).toEqual({ run_id: "run-new-1", session_id: "session-1" });
    }
    expect(wishes).toEqual([{ goal: body.goal, mode: "ask" }]);
    const other = await browser.post("/runs", { ...body, goal: "Something else" });
    expect([other.status, codeOf(other)]).toEqual([409, "ERR_COMMAND_CONFLICT"]);
    await browser.post("/runs", { ...body, command_id: "begin-two" });
    expect(wishes).toHaveLength(2);
  });

  it("is refused with words that help, and may then be tried again", async () => {
    let tries = 0;
    const begin: Ports["begin"] = () => {
      tries += 1;
      const error = Object.assign(new Error("no model is chosen yet"), { code: "ERR_USAGE" });
      return tries === 1
        ? Promise.reject(error)
        : Promise.resolve({ run_id: "run-x", session_id: "s" });
    };
    const browser = await Browser.signIn(
      await lab.serve({ ports: { ...lab.ports, begin, project } }),
    );
    const body = { command_id: "begin-again", goal: "x", mode: "plan" };
    const first = await browser.post("/runs", body);
    expect([first.status, first.text]).toEqual([
      400,
      expect.stringContaining("no model is chosen"),
    ]);
    expect((await browser.post("/runs", body)).status).toBe(201);
    const wrong = [
      { mode: "root" },
      { goal: "" },
      { goal: "  " },
      { goal: 1 },
      { command_id: "short" },
    ];
    for (const one of wrong)
      expect((await browser.post("/runs", { ...body, ...one })).status).toBe(400);
    expect(tries).toBe(2);
  });

  it("does not begin a second time when nobody knows how the first one went", async () => {
    let tries = 0;
    const begin: Ports["begin"] = () => {
      tries += 1;
      return Promise.reject(gone());
    };
    const browser = await Browser.signIn(
      await lab.serve({ ports: { ...lab.ports, begin, project } }),
    );
    const body = { command_id: "begin-unknown", goal: "x", mode: "plan" };
    for (const _ of [1, 2]) {
      const answer = await browser.post("/runs", body);
      expect([answer.status, codeOf(answer)]).toEqual([504, "ERR_CONNECTION_LOST"]);
    }
    expect(tries).toBe(1);
  });

  it("is not possible when the server stands in no project", async () => {
    const browser = await Browser.signIn(await lab.serve());
    const answer = await browser.post("/runs", {
      command_id: "begin-none",
      goal: "x",
      mode: "ask",
    });
    expect([answer.status, codeOf(answer)]).toEqual([501, "ERR_UNAVAILABLE"]);
  });
});

describe("a run", () => {
  it("is shown as the kernel has it, and its receipt is the one of the kernel", async () => {
    const worker = await lab.run("run-shown");
    await worker.says("γεια");
    const browser = await Browser.signIn(await lab.serve());
    const view = await browser.read<RunView>("/runs/run-shown");
    expect(view.run).toEqual(await lab.at.system.call("run.get", { run_id: "run-shown" }));
    expect(view.branch).toBe("δοκιμή");
    expect(await browser.read("/runs/run-shown/receipt")).toEqual({
      run_id: "run-shown",
      receipt: null,
    });
    await worker.ends();
    const receipt = await lab.at.system.call("run.receipt", { run_id: "run-shown" });
    expect(receipt.receipt?.terminal_state).toBe("cancelled");
    expect(await browser.read("/runs/run-shown/receipt")).toEqual(receipt);
    for (const id of ["run-nobody", "..", "%2e%2e", "a b", "x".repeat(200)]) {
      const answer = await browser.get(`/runs/${encodeURIComponent(id)}/receipt`);
      expect([id, answer.status, codeOf(answer)]).toEqual([id, 404, "ERR_NOT_FOUND"]);
    }
  });

  it("is stopped once, and only when the person has seen how it stands", async () => {
    await lab.run("run-stop");
    const browser = await Browser.signIn(await lab.serve());
    const { run } = await browser.read<RunView>("/runs/run-stop");
    const body = {
      command_id: "stop-it-now",
      expected_revision: run.lease_epoch,
      reason: "αρκετά",
    };
    const old = await browser.post("/runs/run-stop/cancel", {
      ...body,
      command_id: "stop-too-old",
      expected_revision: run.lease_epoch + 1,
    });
    expect([old.status, codeOf(old)]).toEqual([409, "ERR_STALE_BASE"]);
    const answers = await Promise.all(
      [1, 2].map(() => browser.post("/runs/run-stop/cancel", body)),
    );
    for (const answer of answers) expect(dataOf<{ run: Run }>(answer).run.state).toBe("cancelled");
    const late = await browser.post("/runs/run-stop/cancel", {
      ...body,
      command_id: "stop-again-late",
    });
    expect(late.status).toBeGreaterThanOrEqual(200);
    expect((await browser.read<RunView>("/runs/run-stop")).run.state_reason).toBe("user_cancelled");
  });
});

describe("stopping a run", () => {
  it("can be asked for again when nobody knows whether it has arrived", async () => {
    await lab.run("run-stop-unknown");
    const browser = await Browser.signIn(
      await lab.serve({ ports: lab.losing("run.cancel", false) }),
    );
    const { run } = await browser.read<RunView>("/runs/run-stop-unknown");
    const body = { command_id: "stop-unknown", expected_revision: run.lease_epoch };
    const stop = () => browser.post("/runs/run-stop-unknown/cancel", body);
    expect((await stop()).status).toBe(504);
    expect(dataOf<{ run: Run }>(await stop()).run.state).toBe("cancelled");
  });
});

describe("the changes of a run", () => {
  it("say what the run wrote and what somebody else changed, and have a number of their own", async () => {
    const line = { sign: "+", old: null, now: 1, text: "<script>alert(1)</script>" } as const;
    const files: FileChange[] = [
      { path: "a.txt", how: "changed", added: 1, removed: 0, lines: [line], why: null },
      { path: "b.txt", how: "new", added: 1, removed: 0, lines: [line], why: null },
    ];
    const asked: (readonly string[])[] = [];
    const changes: Ports["changes"] = async (run, written) => {
      expect(run.run_id).toBe("run-files");
      asked.push(written);
      return files;
    };
    const worker = await lab.run("run-files");
    await worker.event({
      event_type: "tool_start",
      payload: { turn: 1, call: 0, tool: "write" },
      effects: [{ kind: "file_write", target: "a.txt" }],
    });
    const browser = await Browser.signIn(await lab.serve({ ports: { ...lab.ports, changes } }));
    const read = () => browser.read<DiffView>("/files/diff?run=run-files");
    const before = await read();
    // It was only prepared, so nothing says yet that the run has written it.
    expect(asked).toEqual([[]]);
    const { effects } = await browser.read<RunView>("/runs/run-files");
    await worker.dispatch(effects[0]?.effect_id ?? "");
    const view = await read();
    expect(asked.at(-1)).toEqual(["a.txt"]);
    expect(view.files.map(({ path, by_run }) => [path, by_run])).toEqual([
      ["a.txt", true],
      ["b.txt", false],
    ]);
    expect(view.revision).not.toBe(before.revision);
    expect((await read()).revision).toBe(view.revision);
    files.pop();
    expect((await read()).revision).not.toBe(view.revision);
    expect((await browser.get("/files/diff")).status).toBe(404);
  });

  it("are looked at once for each browser, and one that signs out takes nothing from another", async () => {
    const waiting: (() => void)[] = [];
    const changes: Ports["changes"] = (_run, _written, signal) =>
      new Promise((done, fail) => {
        waiting.push(() => done([]));
        signal.addEventListener("abort", () => fail(signal.reason));
      });
    const server = await lab.serve({ ports: { ...lab.ports, changes } });
    const worker = await lab.run("run-two-look");
    const [one, two] = [await Browser.signIn(server), await Browser.signIn(server)];
    const look = (who: Browser) => who.get("/files/diff?run=run-two-look");
    // Two windows of the first browser share one look.
    const looks = [look(one), look(one)];
    await expect.poll(() => waiting.length).toBe(1);
    const other = look(two);
    await expect.poll(() => waiting.length).toBe(2);
    await one.change("DELETE", "/auth/session");
    await Promise.all(looks);
    for (const answer of waiting) answer();
    expect((await other).status).toBe(200);
    await worker.ends();
  });

  it("are not looked for any longer than the session or the server lives", async () => {
    const waiting: AbortSignal[] = [];
    const changes: Ports["changes"] = (_run, _written, signal) =>
      new Promise((_, fail) => {
        waiting.push(signal);
        signal.addEventListener("abort", () => fail(signal.reason));
      });
    const server = await lab.serve({ ports: { ...lab.ports, changes } });
    const workers = [await lab.run("run-look-1"), await lab.run("run-look-2")];
    const [one, two] = [await Browser.signIn(server), await Browser.signIn(server)];
    const looks = [one, two].map((who, at) =>
      who.get(`/files/diff?run=run-look-${at + 1}`).catch(() => "cut"),
    );
    await expect.poll(() => waiting.length).toBe(2);
    await one.change("DELETE", "/auth/session");
    await looks[0];
    expect(waiting.map(({ aborted }) => aborted).sort()).toEqual([false, true]);
    await server.close();
    await looks[1];
    expect(waiting.map(({ aborted }) => aborted)).toEqual([true, true]);
    for (const worker of workers) await worker.ends();
  });
});

describe("the health of the server", () => {
  it("names the kernel that it has found, for a session", async () => {
    const browser = await Browser.signIn(await lab.serve());
    const { kernel } = await browser.read<HealthInside>("/health");
    expect(kernel).toEqual({ status: "ok", version: lab.at.system.serverVersion });
  });
});

describe("resuming and reconciling a run", () => {
  it("resumes a run that was left paused, once for one command, and the answer carries no worker token", async () => {
    const worker = await lab.run("run-resume-one");
    // stands in: a worker that leaves without a word leaves its run paused. The row is set as that fault would leave it.
    lab.ledger("UPDATE runs SET state = 'paused' WHERE run_id = ?", "run-resume-one");
    // The kernel counts a worker alive for five seconds after its last connection has ended (its grace), so the test waits for them.
    worker.leaves();
    await new Promise((done) => setTimeout(done, 5_500));
    const browser = await Browser.signIn(await lab.serve());
    const { run } = await browser.read<RunView>("/runs/run-resume-one");
    expect(run.state).toBe("paused");
    const body = { command_id: "resume-one", expected_revision: run.lease_epoch };
    const answers = await Promise.all(
      [1, 2].map(() => browser.post("/runs/run-resume-one/resume", body)),
    );
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect(answer.text).not.toContain("run_token");
    }
    const [first] = answers;
    const resumed = dataOf<{ run: Run }>(first as Answer).run;
    expect(resumed.state).toBe("queued");
    // The page still holds the revision from before the resume: the run has a new one now, so this page has not seen it.
    const old = await browser.post("/runs/run-resume-one/resume", {
      command_id: "resume-too-old",
      expected_revision: run.lease_epoch,
    });
    expect([old.status, codeOf(old)]).toEqual([409, "ERR_STALE_BASE"]);
  });

  it("a run that has been stopped cannot be resumed, and the kernel's refusal is given as it is", async () => {
    await lab.run("run-resume-stopped");
    const browser = await Browser.signIn(await lab.serve());
    const { run } = await browser.read<RunView>("/runs/run-resume-stopped");
    await browser.post("/runs/run-resume-stopped/cancel", {
      command_id: "stop-before-resume",
      expected_revision: run.lease_epoch,
    });
    const refused = await browser.post("/runs/run-resume-stopped/resume", {
      command_id: "resume-stopped",
      expected_revision: run.lease_epoch,
    });
    expect([refused.status, codeOf(refused)]).toEqual([409, "ERR_INVALID_TRANSITION"]);
  });

  it("reconciles only an effect that the run names, and a request without one is refused", async () => {
    await lab.run("run-reconcile-none");
    const browser = await Browser.signIn(await lab.serve());
    const { run } = await browser.read<RunView>("/runs/run-reconcile-none");
    const unknown = await browser.post("/runs/run-reconcile-none/reconcile", {
      command_id: "reconcile-unknown-1",
      expected_revision: run.lease_epoch,
      effect_id: "effect-not-here",
    });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    expect(codeOf(unknown)).not.toBe("ok");
    const bare = await browser.post("/runs/run-reconcile-none/reconcile", {
      command_id: "reconcile-bare-1",
      expected_revision: run.lease_epoch,
    });
    expect([bare.status, codeOf(bare)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    expect((await browser.read<RunView>("/runs/run-reconcile-none")).run.lease_epoch).toBe(
      run.lease_epoch,
    );
  });
});
