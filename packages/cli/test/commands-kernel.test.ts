/** Looking, deciding and stopping over the real kernel (plan H12). */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome, submit } from "../../runtime/test/support/kernel-run.ts";
import { closeReplays, replay, says, text } from "../../runtime/test/support/replay.ts";
import { Place } from "../../runtime/test/support/task.ts";
import { type Around, cli } from "./support/terminal.ts";

let at: KernelHome;
let root: string;
let env: Record<string, string>;
const run = (words: string[], around: Around = {}) => cli(words, { env, ...around });

beforeAll(async () => {
  at = await kernelHome();
  const folder = join(at.home, "..", "έργο");
  mkdirSync(folder);
  root = realpathSync(folder);
  writeFileSync(join(root, "a.txt"), "ναι\n");
  env = { APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary() };
});

afterAll(async () => {
  at.system.close();
  at.owner.close();
  await closeReplays();
  await killKernel(at.kernel);
  await removeHomes();
});

const CHECK = { check_id: "a", kind: "command", description: "a", required: true } as const;
const project = () => ({ project_id: "demo", root, display_name: "Δοκιμή" });

async function asks(runId: string, shell: string) {
  const { grant } = await submit(at.system, runId, {
    project: project(),
    mode: "ask",
    tool_classes: ["read", "shell"],
  });
  const { run_id, lease_epoch } = grant.run;
  return at.system.call("trust.approval_create", {
    run_id,
    lease_epoch,
    request: { permission: "process_exec", tool_class: "shell", command: { shell } },
  });
}

async function toEnd(runId: string) {
  const { grant } = await submit(at.system, runId, {
    project: project(),
    acceptance_checks: [{ ...CHECK, target: "cat a.txt" }],
  });
  const { adapter } = await replay("openai", [
    says(text("Έτοιμο: \u001b[31mthe note"), text(" is fixed.")),
  ]);
  const place = await Place.hold(at, grant);
  const { receipt } = await place.run(adapter);
  await place.close();
  return receipt;
}

describe("watch", () => {
  it("shows a run to its end and answers with its outcome", async () => {
    const receipt = await toEnd("run-watched");
    const human = await run(["watch", "run-watched"]);
    expect(human.exit).toBe(0);
    expect(human.out).toContain("Έτοιμο: [31mthe note is fixed.");
    expect(human.out).not.toContain("\u001b");
    expect(human.out).toContain("✓ succeeded");
    expect(human.out).toContain("a model on this computer, no price");
    const json = await run(["watch", "run-watched", "--json"]);
    expect(json.json()).toEqual(receipt);
    const lines = (await run(["watch", "run-watched", "--jsonl"])).out.trim().split("\n");
    const events = lines.map((line) => JSON.parse(line) as { run_seq: number; event_type: string });
    expect(events.map(({ run_seq }) => run_seq)).toEqual(events.map((_, index) => index + 1));
    expect(events.at(-1)?.event_type).toBe("done");
    const rest = await run(["watch", "run-wat", "--jsonl", "--after", String(events.length - 1)]);
    expect(rest.out.trim()).toBe(lines.at(-1));
  });

  it("leaves the run alone at Ctrl-C", async () => {
    await submit(at.system, "run-goes-on", { project: project() });
    const interrupt = new AbortController();
    const watching = run(["watch", "run-goes-on"], { interrupted: interrupt.signal });
    setTimeout(() => interrupt.abort(), 200);
    const { exit, err } = await watching;
    expect([exit, err]).toEqual([130, expect.stringContaining("the run goes on")]);
    expect((await at.system.call("run.get", { run_id: "run-goes-on" })).state).toBe("accepted");
  });

  it("refuses a run that is not there", async () => {
    expect((await run(["watch", "run-nobody"])).exit).toBe(2);
    expect((await run(["watch", "../x"])).err).toContain("no ID of a run");
  });
});

describe("resume", () => {
  it("says that nobody knows how a run was begun that has not said it, and goes on with it", async () => {
    const { server } = await replay("openai", [says(text("Έτοιμο."))]);
    const model = { id: "replay-model", context_window: 64_000, max_output_tokens: 4_096 };
    const provider = { id: "replay", dialect: "openai", base_url: `${server.url}/v1` };
    const file = { default: "replay/replay-model", providers: [{ ...provider, models: [model] }] };
    mkdirSync(join(at.home, "config"), { recursive: true, mode: 0o700 });
    writeFileSync(join(at.home, "config", "models.json"), JSON.stringify(file));
    const { grant } = await submit(at.system, "run-cut-early", {
      ...{ project: project(), acceptance_checks: [{ ...CHECK, target: "cat a.txt" }] },
      privacy: { local_only: true, allowed_providers: ["replay"] },
    });
    // Whoever worked on it is gone before the run has written down how it was set up.
    await (await Place.hold(at, grant)).close();
    await new Promise((done) => setTimeout(done, 5_500));
    const done = await run(["resume", "run-cut-early", "--model", "replay/replay-model"], {
      cwd: root,
    });
    expect(done.err).toContain("--all-off");
    expect([done.exit, done.out]).toEqual([0, expect.stringContaining("Έτοιμο.")]);
  }, 60_000);
});

describe("Ctrl-C", () => {
  it("still gives a program its one JSON value, and in words that belong to it", async () => {
    await submit(at.system, "run-left");
    const interrupted = AbortSignal.timeout(300);
    const left = await run(["watch", "run-left", "--json"], { interrupted });
    expect([left.exit, left.json()]).toEqual([
      130,
      {
        error: {
          code: "ERR_INTERRUPTED",
          message: expect.stringContaining(`${BRAND.command} watch run-left`),
          exit_code: 130,
        },
      },
    ]);
    // A demo that is stopped at its first step says nothing of the program that was hit.
    const demo = await run(["demo", "--json"], { interrupted: AbortSignal.abort() });
    expect(demo.json()).toMatchObject({ error: { code: "ERR_INTERRUPTED", exit_code: 130 } });
  });
});

describe("a question", () => {
  it("is shown exactly, and allowed only by a word of a person", async () => {
    const { approval, short_code } = await asks("run-asks", "cp a.txt 'b γ.txt' && rm a.txt");
    const review = await run(["review", "run-asks"]);
    expect(review.exit).toBe(3);
    for (const part of [short_code, "cp a.txt 'b γ.txt' && rm a.txt", "Waits for you: 1", "Δοκιμή"])
      expect(review.out).toContain(part);
    // Nobody sits at this terminal, so nothing is taken for a yes.
    const alone = await run(["approve", short_code]);
    expect([alone.exit, alone.out]).toEqual([3, ""]);
    expect(alone.err).toContain("rm a.txt");
    const answered = (line: string): Around => ({
      isTerminal: true,
      replies: [["Allow this once?", line]],
    });
    for (const around of [...["", "n", "yes please"].map(answered), { isTerminal: true }]) {
      const no = await run(["approve", short_code], around);
      expect([no.exit, no.err]).toEqual([3, expect.stringContaining("still waits")]);
    }
    const stale = await run(["approve", short_code, "--yes", "--revision", "7"]);
    expect([stale.exit, stale.err]).toEqual([2, expect.stringContaining("revision 0 now")]);
    const yes = await run(["approve", short_code.toLowerCase(), "--json"], answered("ναι"));
    expect(yes.json()).toMatchObject({ approval_id: approval.approval_id, status: "approved" });
    // It can be answered once.
    const again = await run(["deny", approval.approval_id]);
    expect([again.exit, again.err]).toEqual([2, expect.stringContaining("no question waits")]);
  });

  it("is refused without another question, and two answers at once give one decision", async () => {
    const { short_code } = await asks("run-denied", "cp a.txt c.txt");
    const answers = await Promise.all([
      run(["deny", short_code, "--json"]),
      run(["approve", short_code, "--yes", "--json"]),
    ]);
    expect(answers.filter(({ exit }) => exit === 0)).toHaveLength(1);
  });
});

describe("a stop, and what was done", () => {
  it("cancels a run with a word about it", async () => {
    await submit(at.system, "run-stopped", { project: project() });
    const said = await run(["cancel", "run-stopped", "--reason", "Λάθος φάκελος", "--json"]);
    expect([said.exit, said.json()]).toEqual([0, expect.objectContaining({ state: "cancelled" })]);
    const { events } = await at.system.call("run.events", { run_id: "run-stopped" });
    expect(JSON.stringify(events)).toContain("Λάθος φάκελος");
    expect((await run(["review", "run-stopped"])).exit).toBe(130);
    expect((await run(["cancel", "run-stopped", "--reason", "x".repeat(501)])).exit).toBe(2);
  });

  it("lists runs and sessions, the newest first", async () => {
    const { out } = await run(["history"]);
    expect(out.indexOf("run-stopped")).toBeLessThan(out.indexOf("run-watched"));
    expect(out).toContain("Διόρθωσε τη σημείωση");
    const open = (await run(["history", "--open", "--limit", "1", "--json"])).json() as {
      runs: object[];
    };
    expect(open.runs).toHaveLength(1);
    expect((await run(["history", "--project", "other"])).out).toContain("Nothing here yet");
    expect((await run(["sessions", "--limit", "2", "--json"])).json()).toMatchObject({
      sessions: [{ project_id: "demo" }, { project_id: "demo" }],
    });
    for (const columns of [40, 60, 120]) {
      const lines = (await run(["history"], { columns, isTerminal: true })).out.split("\n");
      expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(columns);
    }
  });
});
