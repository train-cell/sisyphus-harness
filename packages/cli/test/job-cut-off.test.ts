/** A watched job and the end of its program (plan §7.6, H1): the kernel ends the job when somebody goes on with the run, and the model hears it.
 * The program, the kernel, the job and the record are the real ones; the model is played. */
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { needsYes, Workshop } from "./support/workshop.ts";

const PRINTS = `$| = 1;
print qq(began\\n);
select(undef, undef, undef, 0.05) until -e "go";
print qq(ERROR in between\\n);
sleep 60;
`;

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

const yes = async () => {
  const done = await shop.cli(["approve", await shop.questionCode(), "--yes"]);
  expect(done.exit, done.err).toBe(0);
};

const jobs = async () => (await shop.cli(["jobs", "--json"])).json() as { job_id: string }[];

async function printed(jobId: string, words: string): Promise<void> {
  for (const until = Date.now() + 20_000; ; ) {
    const read = await shop.cli(["jobs", "read", jobId]);
    if (read.out.includes(words)) return;
    if (Date.now() > until) throw new Error(`the job has not printed ${words}: ${read.out}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

describe("a job that a run watches, when the program of the run is gone", () => {
  it("ends when somebody goes on with the run, who hears its end once, with its last lines, and has no watch that nobody keeps", async () => {
    await shop.scene([
      calls(call("c1", "bash"), args({ command: "perl prints.pl", background: true })),
      needsYes("c2"),
    ]);
    writeFileSync(shop.inProject("prints.pl"), PRINTS);
    let jobId = "";
    const run_id = await cutOff(shop, "Πρόσεχε τη δουλειά", async () => {
      await yes();
      const second = await shop.questionCode();
      jobId = (await jobs())[0]?.job_id ?? "";
      const watch = { action: "watch", job_id: jobId, watch: "ERROR" };
      await shop.modelSays([calls(call("c3", "job"), args(watch)), needsYes("c4")]);
      await yes();
      while ((await shop.questionCode()) === second);
    });
    writeFileSync(shop.inProject("go"), "");
    await printed(jobId, "ERROR in between");

    const server = await shop.modelSays([says(text("Το είδα."))]);
    const done = await shop.cli(["resume", run_id]);
    expect(done.exit, done.err).toBe(0);
    expect((await jobs())[0]).toMatchObject({
      job_id: jobId,
      state: "ended",
      end: { end: "stopped" },
    });
    const asked = JSON.stringify(server.player.requests.at(-1));
    expect(asked).toContain(`watching job ${jobId} for ERROR`);
    expect(asked.split(`background job ${jobId} was stopped`)).toHaveLength(2);
    expect(asked).toContain("ERROR in between");
  });
});
