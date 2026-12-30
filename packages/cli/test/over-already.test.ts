/** What a person asks for can be over already (plan H1, H12): they hear that in words, and not that nothing goes from one state to another. */
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { PROGRAM } from "./support/gateway-process.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const inOne = (said: string) => said.replace(/\s+/g, " ");
const GREEK = { LANG: "el_GR.UTF-8" };

/** The same program in another window, from its beginning to its end. */
function elsewhere(...words: readonly string[]): void {
  const { PATH = "", TMPDIR = "" } = process.env;
  const env = { PATH, TMPDIR, ...shop.env };
  const done = spawnSync(process.execPath, [PROGRAM, ...words], { env, cwd: shop.root });
  if (done.status !== 0) throw new Error(`${words.join(" ")}: ${done.stderr}`);
}

describe("cancel", () => {
  it("of a run that has ended says as what and when, and that nothing was to stop", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    expect((await shop.cli(["run", "Πες το"])).exit).toBe(0);
    const said = await shop.cli(["cancel", "last"]);
    expect([said.exit, said.out]).toEqual([2, ""]);
    expect(inOne(said.err)).toMatch(
      /this run has ended already \(succeeded, \d{4}-\d\d-\d\d \d\d:\d\d\), so there is nothing to stop/,
    );
    expect(said.err).not.toContain("nothing goes from");
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    expect(runs[0]).toMatchObject({ state: "succeeded" });
    const program = await shop.cli(["cancel", "last", "--json"]);
    expect(program.json()).toMatchObject({ error: { code: "ERR_USAGE", exit_code: 2 } });
  });

  it("said twice tells the second time that the first one has done it", async () => {
    await shop.scene([bash("touch x"), says(text("Έτοιμο."))]);
    const going = shop.cli(["run", "Κάνε το", "--wait-minutes", "5"]);
    await shop.questionCode();
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const run = runs[0]?.run_id ?? "";
    expect((await shop.cli(["cancel", run])).exit).toBe(0);
    await going;
    const again = await shop.cli(["cancel", run]);
    expect(again.exit).toBe(2);
    expect(inOne(again.err)).toContain("this run has ended already (cancelled, ");
  });
});

describe("approve", () => {
  it.each([
    [["deny"], "it was refused already"],
    [["approve", "--yes"], "it was allowed already"],
    [["cancel"], "its run has ended (cancelled, "],
  ])(
    "approve, while another window says %j: the person hears it",
    async ([other = "", ...more], how) => {
      await shop.scene([bash("touch made.txt"), says(text("Έτοιμο."))]);
      const going = shop.cli(["run", "Κάνε το", "--wait-minutes", "5"]);
      const code = await shop.questionCode();
      const { runs } = await shop.at.system.call("run.list", { limit: 1 });
      const said = await shop.cli(["approve", code], {
        isTerminal: true,
        replies: [
          [
            "Allow this once?",
            () => {
              elsewhere(other, other === "cancel" ? (runs[0]?.run_id ?? "") : code, ...more);
              return "y";
            },
          ],
        ],
      });
      await going;
      expect(said.exit).toBe(2);
      expect(inOne(said.err)).toContain("this question waits no more");
      expect(inOne(said.err)).toContain(how);
      expect(said.err).not.toContain("nothing goes from");
    },
  );
});

describe("cron run", () => {
  it.each([
    [{}, "is paused, so it does not run now. It goes on with: cron resume "],
    [GREEK, "είναι σε παύση, οπότε δεν τρέχει τώρα. Συνεχίζει με: cron resume "],
  ])("of a paused job says that it is paused and how it goes on: %j", async (language, words) => {
    const env = { ...shop.env, ...language };
    const name = `Νερό ${Object.keys(language).length}`;
    await shop.cli(["cron", "add", "κάθε μέρα στις 9", "--does", name, "--yes"], { env });
    const jobs = (await shop.cli(["cron", "--json"], { env })).json() as {
      job_id: string;
      name: string;
    }[];
    const id = jobs.find((one) => one.name === name)?.job_id ?? "";
    expect((await shop.cli(["cron", "pause", id], { env })).exit).toBe(0);
    const said = await shop.cli(["cron", "run", id], { env });
    expect([said.exit, said.out]).toEqual([2, ""]);
    expect(inOne(said.err)).toContain(`${words}${id}`);
    expect(said.err).toContain(name);
    expect((await shop.cli(["cron", "resume", id], { env })).exit).toBe(0);
    expect((await shop.cli(["cron", "run", id], { env })).exit).toBe(0);
  });
});
