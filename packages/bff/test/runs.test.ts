/** Beginning, reading and stopping a run, and what it has changed (plan Appendix C, H1). */
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UsageError } from "../../cli/src/errors.ts";
import type { Ports } from "../src/ports.ts";
import type {
  Begun,
  DiffView,
  HealthInside,
  MadeView,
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

const project = { id: "demo", name: "Δοκιμή", branch: async () => "main" };

describe("a new run", () => {
  const runsWith = async (goal: string): Promise<string[]> => {
    const { runs } = await lab.at.system.call("run.list", { limit: 500 });
    const all = runs.map(({ run_id }) => lab.at.system.call("run.get", { run_id }));
    return (await Promise.all(all))
      .filter(({ contract }) => contract.goal === goal)
      .map(({ run_id }) => run_id);
  };

  it("begins once for one command, whatever the browser sends again", async () => {
    const { begin, ports } = lab;
    const browser = await Browser.signIn(await lab.serve({ ports: { ...ports, begin, project } }));
    expect((await browser.read<SessionView>("/auth/session")).project).toEqual({
      ...project,
      branch: "main",
    });
    const body = { command_id: "begin-one", goal: "Διόρθωσε το README, please", mode: "ask" };
    const answers = await Promise.all([1, 2, 3].map(() => browser.post("/runs", body)));
    const [first] = answers.map((answer) => dataOf<Begun>(answer));
    for (const answer of answers) {
      expect(answer.status).toBe(201);
      expect(dataOf<Begun>(answer)).toEqual(first);
    }
    expect(await runsWith(body.goal)).toEqual([first?.run_id]);
    const run = await lab.at.system.call("run.get", { run_id: first?.run_id ?? "" });
    expect([run.session_id, run.contract.mode]).toEqual([first?.session_id, "ask"]);
    const other = await browser.post("/runs", { ...body, goal: "Something else" });
    expect([other.status, codeOf(other)]).toEqual([409, "ERR_COMMAND_CONFLICT"]);
    expect(await runsWith("Something else")).toEqual([]);
    await browser.post("/runs", { ...body, command_id: "begin-two" });
    expect(await runsWith(body.goal)).toHaveLength(2);
  });

  it("is refused with words that help, and may then be tried again", async () => {
    let tries = 0;
    // stands in: the command line when nobody has chosen a model yet, with the error that it gives then.
    const begin: Ports["begin"] = async (wish) => {
      tries += 1;
      if (tries === 1) throw new UsageError("no model is chosen yet");
      return lab.begin(wish);
    };
    const browser = await Browser.signIn(
      await lab.serve({ ports: { ...lab.ports, begin, project } }),
    );
    const body = { command_id: "begin-again", goal: "άλλη μια φορά", mode: "plan" };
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
    expect(await runsWith(body.goal)).toHaveLength(1);
  });

  it("does not begin a second time when nobody knows how the first one went", async () => {
    // stands in: a kernel that dies when it has the run and before it says so.
    const begin: Ports["begin"] = async (wish) => {
      await lab.begin(wish);
      throw gone();
    };
    const browser = await Browser.signIn(
      await lab.serve({ ports: { ...lab.ports, begin, project } }),
    );
    const body = { command_id: "begin-unknown", goal: "μόνο μια φορά", mode: "plan" };
    for (const _ of [1, 2]) {
      const answer = await browser.post("/runs", body);
      expect([answer.status, codeOf(answer)]).toEqual([504, "ERR_CONNECTION_LOST"]);
    }
    expect(await runsWith(body.goal)).toHaveLength(1);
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
    const worker = await lab.run("run-files");
    const write = (name: string, text: string) => writeFileSync(join(lab.root, name), text);
    await worker.event({
      event_type: "tool_start",
      payload: { turn: 1, call: 0, tool: "write" },
      effects: [{ kind: "file_write", target: "a.txt" }],
    });
    write("a.txt", "<script>alert(1)</script>\n");
    write("β.txt", "κάποιος άλλος\n");
    const { changes, ports } = lab;
    const browser = await Browser.signIn(await lab.serve({ ports: { ...ports, changes } }));
    const read = () => browser.read<DiffView>("/files/diff?run=run-files");
    const whose = ({ files }: DiffView) => files.map(({ path, by_run }) => [path, by_run]);
    const before = await read();
    // It was only prepared, so nothing says yet that the run has written it.
    expect(whose(before)).toEqual([
      ["a.txt", false],
      ["β.txt", false],
    ]);
    const { effects } = await browser.read<RunView>("/runs/run-files");
    await worker.dispatch(effects[0]?.effect_id ?? "");
    const view = await read();
    expect(whose(view)).toEqual([
      ["a.txt", true],
      ["β.txt", false],
    ]);
    expect(view.files[0]?.lines.map(({ text }) => text)).toContain("<script>alert(1)</script>");
    expect(view.revision).not.toBe(before.revision);
    expect((await read()).revision).toBe(view.revision);
    rmSync(join(lab.root, "β.txt"));
    const after = await read();
    expect(whose(after)).toEqual([["a.txt", true]]);
    expect(after.revision).not.toBe(view.revision);
    expect((await browser.get("/files/diff")).status).toBe(404);
  });

  it("name the files that the run wrote with their size, and give no size of a place outside of the project", async () => {
    const worker = await lab.run("run-made");
    const wrote = async (target: string, before_sha256: string | null = null) => {
      await worker.event({
        event_type: "tool_start",
        payload: { turn: 1, call: 0, tool: "write" },
        effects: [{ kind: "file_write", target, before_sha256, after_sha256: "b".repeat(64) }],
      });
      const { effects } = await browser.read<RunView>("/runs/run-made");
      const effect_id = effects.find(({ state }) => state === "prepared")?.effect_id ?? "";
      await worker.dispatch(effect_id);
      return effect_id;
    };
    const browser = await Browser.signIn(await lab.serve());
    mkdirSync(join(lab.root, "made"));
    writeFileSync(join(lab.root, "made/αναφορά.md"), "12345");
    writeFileSync(join(lab.root, "made/.env"), "A=1\n");
    const outside = join(lab.root, "..", "outside-made");
    mkdirSync(outside);
    writeFileSync(join(outside, "x.txt"), "not of the project\n");
    symlinkSync(outside, join(lab.root, "made/link"));
    for (const [target, before] of [
      ["made/αναφορά.md"],
      ["made/αναφορά.md", "a".repeat(64)],
      ["made/.env", "a".repeat(64)],
      ["made/link/x.txt"],
      ["../outside-made/x.txt"],
      ["made/gone.txt"],
    ] as const)
      await worker.settle(await wrote(target, before));
    // Nobody has seen how this one ended.
    await wrote("made/open.txt");
    const { run_id, files, more } = await browser.read<MadeView>("/files/made?run=run-made");
    expect([run_id, more]).toEqual(["run-made", 0]);
    expect(files).toEqual([
      { path: "made/αναφορά.md", how: "made", bytes: 5, hidden: false },
      { path: "made/.env", how: "changed", bytes: 4, hidden: true },
      { path: "made/link/x.txt", how: "made", bytes: null, hidden: false },
      { path: "made/gone.txt", how: "made", bytes: null, hidden: false },
    ]);
    expect((await browser.get("/files/made")).status).toBe(404);
    rmSync(join(lab.root, "made"), { recursive: true });
    await worker.ends();
  });

  it("show nothing from outside of the project through a folder that has become a link", async () => {
    const worker = await lab.run("run-link");
    await worker.event({
      event_type: "tool_start",
      payload: { turn: 1, call: 0, tool: "write" },
      effects: [{ kind: "file_write", target: "folder/new.txt" }],
    });
    const { changes, ports } = lab;
    const browser = await Browser.signIn(await lab.serve({ ports: { ...ports, changes } }));
    const { effects } = await browser.read<RunView>("/runs/run-link");
    await worker.dispatch(effects[0]?.effect_id ?? "");
    const outside = join(lab.root, "..", "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "new.txt"), "not of the project\n");
    symlinkSync(outside, join(lab.root, "folder"));
    try {
      const seen = await browser.get("/files/diff?run=run-link");
      expect(seen.text).toContain("folder/new.txt");
      expect(seen.text).not.toContain("not of the project");
    } finally {
      rmSync(join(lab.root, "folder"));
    }
    await worker.ends();
  });

  /** stands in: a project so large that the look at it takes long. It is the real look, held back until the test lets go. */
  function heldLooks() {
    const looks: { readonly go: () => void; readonly signal: AbortSignal }[] = [];
    // watches: the real look at the project, which waits until the test lets it go, as it takes long in a large one.
    const changes: Ports["changes"] = async (run, written, signal) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const leave = () => resolve();
      signal.addEventListener("abort", leave, { once: true });
      looks.push({ go: leave, signal });
      await promise;
      signal.throwIfAborted();
      return lab.changes(run, written, signal);
    };
    return { looks, ports: { ...lab.ports, changes } };
  }

  it("are looked at once for each browser, and one that signs out takes nothing from another", async () => {
    const { looks: waiting, ports } = heldLooks();
    const server = await lab.serve({ ports });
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
    for (const { go } of waiting) go();
    expect((await other).status).toBe(200);
    await worker.ends();
  });

  it("are not looked for any longer than the session or the server lives", async () => {
    const { looks: waiting, ports } = heldLooks();
    const server = await lab.serve({ ports });
    const workers = [await lab.run("run-look-1"), await lab.run("run-look-2")];
    const [one, two] = [await Browser.signIn(server), await Browser.signIn(server)];
    const looks = [one, two].map((who, at) =>
      who.get(`/files/diff?run=run-look-${at + 1}`).catch(() => "cut"),
    );
    await expect.poll(() => waiting.length).toBe(2);
    await one.change("DELETE", "/auth/session");
    await looks[0];
    expect(waiting.map(({ signal }) => signal.aborted).sort()).toEqual([false, true]);
    await server.close();
    await looks[1];
    expect(waiting.map(({ signal }) => signal.aborted)).toEqual([true, true]);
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
