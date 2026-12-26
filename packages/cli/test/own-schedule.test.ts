/**
 * `schedule`: a run proposes a job, and only a person makes it one (plan §7.2 deferred tools, H9). The command line, the kernel, the lasting
 * program and its worker are the real ones. stands in: the replay server, for a real model, which would cost money.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ALERT_TARGET } from "../../gateways/src/whatsapp/alerts.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { ALERTS } from "../src/work/job-wish.ts";
import { type DaemonProcess, startDaemon } from "./support/daemon-process.ts";
import { TwoPlaces } from "./support/two-places.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let places: TwoPlaces;
let daemon: DaemonProcess | undefined;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  places = new TwoPlaces(shop);
  expect((await shop.cli(["flags", "set", "tools.schedule", "on"])).exit).toBe(0);
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(async () => {
  await daemon?.kill();
  daemon = undefined;
  for (const code of await codes()) await shop.cli(["deny", code]);
  await places.close();
  await closeReplays();
});
afterAll(() => shop.close());

const DONE = says(text("Εντάξει."));
const EDITS = ["-m", "accept-edits"];
const NEWS = {
  name: "Τι άλλαξε",
  when: "κάθε μέρα στις 8",
  kind: "look",
  text: "Πες μου τι άλλαξε χθες στο έργο",
};
const wish = (values: object, id = "c1") => calls(call(id, "schedule"), args(values));

/** What the model reads after each of its calls, and the tools that it has. */
async function answersTo(turns: unknown[], words: readonly string[] = EDITS) {
  const server = await places.model([...turns, DONE]);
  const run = await places.ran(["Θύμισέ μου.", ...words]);
  const requests = server.player.requests.map(({ request }) => request);
  const told = requests.slice(1).map(({ messages }) => messages.at(-1)?.text ?? "");
  return { ...run, told, tools: requests[0]?.tools.map(({ name }) => name) ?? [] };
}

const questions = async () => (await shop.at.owner.call("trust.approval_list", {})).questions;
const codes = async () => (await questions()).map(({ short_code }) => short_code);
const jobs = async () => (await shop.at.owner.call("cron.list", { limit: 50 })).items;

describe("a run that proposes a job", () => {
  it("asks the person and registers nothing, the yes registers what was shown, and the calendar does it", async () => {
    const { told, said, run_id } = await answersTo([wish(NEWS)]);
    const [question] = await questions();
    const code = question?.short_code ?? "";
    expect(told[0]).toContain(`the code of the question: ${code}`);
    expect(told[0]).toContain("nothing is scheduled before that");
    // The person hears it too, whatever the model says about it.
    expect(said.err).toContain(`approve ${code}`);
    expect(await jobs()).toEqual([]);
    expect(question?.approval.payload.run_id).toBe(run_id);

    // Nobody is taken for a yes, and what the person sees has the next moments and what the job may do.
    const looked = await shop.cli(["approve", code]);
    expect(looked.exit).not.toBe(0);
    // A long line is broken at a space, so the words are compared and not the lines.
    const seen = looked.err.replace(/\s+/g, " ");
    const one = ["one time At most:", "tokens, $", "each time)"];
    for (const part of [
      NEWS.name,
      NEWS.text,
      "08:00",
      "reads the whole project",
      shop.root,
      ...one,
    ])
      expect(seen).toContain(part);
    expect(seen).toContain("goes to only its history");
    expect(looked.err.match(/08:00/g)?.length).toBeGreaterThanOrEqual(3);
    expect(await jobs()).toEqual([]);

    const yes = await shop.cli(["approve", code, "--yes"]);
    expect(yes).toMatchObject({ exit: 0 });
    expect(yes.out).toContain(NEWS.name);
    const [job, ...others] = await jobs();
    expect(others).toEqual([]);
    expect(job).toMatchObject({ name: NEWS.name, enabled: true, origin_kind: "human" });

    daemon = await startDaemon(shop.env);
    await places.model([says(text("Τίποτα δεν άλλαξε."))]);
    expect(await shop.cli(["cron", "run", job?.job_id ?? ""])).toMatchObject({ exit: 0 });
    await expect
      .poll(async () => {
        const wanted = { job_id: job?.job_id ?? "", limit: 1 };
        const [row] = await shop.at.system.call("cron.history", wanted);
        return { status: row?.status, text: row?.summary.text };
      })
      .toEqual({ status: "succeeded", text: "Τίποτα δεν άλλαξε." });
    await shop.cli(["cron", "pause", job?.job_id ?? ""]);
  });

  it("has the limits of its run when these are the smaller ones", async () => {
    const small = ["--max-tokens", "50000", "--max-turns", "7", "--max-minutes", "3"];
    await answersTo([wish({ ...NEWS, name: "Μικρή" })], [...EDITS, ...small, "--max-cost", "0.2"]);
    const [question] = await questions();
    expect(question?.approval.payload.does).toMatchObject({
      caps: { max_tokens: 50_000, max_turns: 7, max_wall_ms: 180_000, max_cost_usd: 0.2 },
    });
  });

  it("a no leaves nothing, and a job of a run that has ended can still be answered", async () => {
    const remind = { name: "Φάρμακο", when: "every day at 21:00", kind: "remind", text: "Πάρε το" };
    await answersTo([wish(remind)]);
    const before = await jobs();
    const [code = ""] = await codes();
    expect(await shop.cli(["deny", code])).toMatchObject({ exit: 0 });
    expect(await jobs()).toEqual(before);
    expect(await codes()).toEqual([]);
  });

  it("the model hears what is wrong with a wish and can say it again", async () => {
    const { told } = await answersTo([
      wish({ ...NEWS, name: "Άλλη", when: "sometimes" }),
      wish(
        { ...NEWS, name: "Άλλη", text: `Το κλειδί είναι sk-${"proj-"}${"a1B2".repeat(8)}` },
        "c2",
      ),
      wish({ ...NEWS, name: "Άλλη", kind: "change" }, "c3"),
      wish({ ...NEWS, name: "Άλλη", kind: "change" }, "c4"),
    ]);
    expect(told[0]).toContain("ERR_TOOL_ARGUMENTS");
    expect(told[1]).toContain("ERR_HAS_SECRET");
    const [question, ...others] = await questions();
    // The same wish is one question.
    expect(others).toEqual([]);
    expect(told[2]).toContain(question?.short_code);
    expect(told[3]).toContain(question?.short_code);
    expect(question?.approval.scopes).toContain("fs_write: .");
  });
});

describe("a run that may not propose one", () => {
  it("has no such tool: as a plan, with the switch off, and as a job", async () => {
    expect((await answersTo([], ["-m", "plan"])).tools).not.toContain("schedule");
    expect((await answersTo([])).tools).toContain("schedule");
    await shop.cli(["flags", "set", "tools.schedule", "off"]);
    try {
      const off = await answersTo([]);
      expect(off.tools).not.toContain("schedule");
      const { contract } = await shop.at.system.call("run.get", { run_id: off.run_id });
      expect(contract.tool_classes).not.toContain("cron");
    } finally {
      await shop.cli(["flags", "set", "tools.schedule", "on"]);
    }

    daemon = await startDaemon(shop.env);
    const server = await places.model([says(text("Έγινε."))]);
    const words = ["cron", "task", "every day at 5", "Γράψε το", "--mode", "worktree"];
    const made = await shop.cli([...words, "--yes", "--json"]);
    const { job_id } = made.json() as { job_id: string };
    expect(await shop.cli(["cron", "run", job_id])).toMatchObject({ exit: 0 });
    await expect
      .poll(async () => {
        const [row] = await shop.at.system.call("cron.history", { job_id, limit: 1 });
        return row?.status;
      })
      .toBe("succeeded");
    const tools = server.player.requests[0]?.request.tools.map(({ name }) => name);
    expect(tools).toContain("read");
    expect(tools).not.toContain("schedule");
  });

  // A script of the calendar or of the harness's own work starts the command as a person does. Only the variable says who it was.
  it("has no such tool in a run that the clock or the harness itself has started", async () => {
    for (const origin of ["cron_run", "evolve_trial"]) {
      vi.stubEnv("HARNESS_ORIGIN", origin);
      try {
        const { run_id, tools } = await answersTo([]);
        expect({ origin, tools }).toEqual({
          origin,
          tools: expect.not.arrayContaining(["schedule"]),
        });
        expect(tools).toContain("read");
        const { contract } = await shop.at.system.call("run.get", { run_id });
        expect(contract.tool_classes).not.toContain("cron");
      } finally {
        vi.unstubAllEnvs();
      }
    }
    expect((await answersTo([])).tools).toContain("schedule");
  });
});

it("knows the channel of the alerts by the name that the plugin gives it", () => {
  expect(ALERTS).toBe(ALERT_TARGET);
});
