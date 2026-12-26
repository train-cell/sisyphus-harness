/** `jobs` from the command line while a run is open: the model starts a job, the person lists, reads and stops it, and the next run hears
 * its end once (plan H12, §7.6). The program and the kernel are the real ones; the replay server stands in for the model. */
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, says, text } from "../../runtime/test/support/replay.ts";
import { atTerminal } from "./support/stand-ins.ts";
import { Workshop } from "./support/workshop.ts";

/** The whole way with the real program: a run in which the model starts a job, and the person looks at it from the command line. */
const WAITS = "$| = 1;\nprint qq(\\e[31mbegan\\e[0m\\n);\nsleep 30;\n";

async function until(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const stop = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > stop) throw new Error("it did not happen in time");
    await new Promise((done) => setTimeout(done, 100));
  }
}

describe("jobs from the command line, while a run is open", () => {
  let shop: Workshop;
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterAll(() => shop.close());

  it("the person lists, reads and stops the job, in text and as JSON, and the next run hears its end once", async () => {
    await shop.scene([
      calls(
        call("c1", "bash"),
        args({ command: "perl wait.pl \u001b[31mtitle", background: true }),
      ),
      // The second question keeps the run open until the person has looked at the job.
      calls(call("c2", "bash"), args({ command: "touch hold" })),
      says(text("Ξεκίνησα τη δουλειά.")),
    ]);
    writeFileSync(shop.inProject("wait.pl"), WAITS);
    const going = shop.cli([
      "run",
      "Ξεκίνα τη δουλειά στο παρασκήνιο",
      "-m",
      "accept-edits",
      "--wait-minutes",
      "5",
    ]);
    expect((await shop.cli(["approve", await shop.questionCode(), "--yes"])).exit).toBe(0);
    const jobId = async () =>
      ((await shop.cli(["jobs", "--json"])).json() as { job_id: string }[])[0]?.job_id ?? "";
    await until(async () => (await jobId()) !== "");
    const id = await jobId();
    await until(async () =>
      ((await shop.cli(["jobs", "read", id, "--json"])).json() as { text: string }).text.includes(
        "began",
      ),
    );

    const listed = await shop.cli(["jobs"]);
    expect(listed.out).toContain(`${id}  running`);
    expect(listed.out).toContain("shell: perl wait.pl");
    expect(listed.out).not.toContain("\u001b");

    const read = await shop.cli(["jobs", "read", id]);
    expect(read.out).toContain("[31mbegan");
    expect(read.out).not.toContain("\u001b");
    const readAsJson = (await shop.cli(["jobs", "read", id, "--json"])).json() as { text: string };
    expect(readAsJson.text).toContain("\u001b[31mbegan");

    const stopped = await shop.cli(["jobs", "stop", id]);
    expect(stopped.exit).toBe(0);
    expect(stopped.out).toContain(`${id} is being stopped`);
    expect((await shop.cli(["approve", await shop.questionCode(), "--yes"])).exit).toBe(0);
    const finished = await going;
    expect(finished.exit).toBe(0);
    // The end of the job is one line in the plain output of the run, in the words of the person.
    expect(finished.out).toContain(`The background job ${id} was stopped`);
    const asJson = (await shop.cli(["jobs", "--json"])).json() as {
      job_id: string;
      state: string;
      end: { end: string };
    }[];
    expect(asJson[0]).toMatchObject({ job_id: id, state: "ended", end: { end: "stopped" } });

    const server = await shop.modelSays([says(text("Το είδα."))]);
    const next = await shop.cli(["run", "Τι έγινε με τη δουλειά;", "--continue", "--json"]);
    expect(next.exit).toBe(0);
    const heard = JSON.stringify(server.player.requests).split(`background job ${id}`).length - 1;
    expect(heard).toBe(1);
    // The end is in the record of the conversation, once: this is what the terminal shows as one line.
    const { session_id } = next.json() as { session_id: string };
    const { runs } = await shop.at.system.call("run.list", { session_id, limit: 10 });
    const ends: unknown[] = [];
    for (const { run_id: each } of runs) {
      const { events } = await shop.at.system.call("run.events", { run_id: each, after_seq: 0 });
      ends.push(
        ...events
          .map(({ payload }) => payload)
          .filter((payload) => (payload as { phase?: unknown }).phase === "job"),
      );
    }
    expect(ends).toEqual([expect.objectContaining({ phase: "job", job_id: id, end: "stopped" })]);
  });

  it("a key that nobody has stored goes neither to the model nor into the record with the end of a job", async () => {
    // The two parts are one key only in the output, so that nothing but the output can give it away.
    const key = `sk-ant-${"a1b2c3d4".repeat(4)}`;
    const command = `printf 'το κλειδί: sk-ant-%s' ${key.slice("sk-ant-".length)}; touch done`;
    const server = await shop.scene([
      calls(call("c1", "bash"), args({ command, background: true })),
      calls(call("c2", "bash"), args({ command: "while [ ! -e done ]; do sleep 0.1; done" })),
      calls(call("c3", "bash"), args({ command: "sleep 1" })),
      says(text("Τέλος.")),
    ]);
    const said = await shop.cli(["run", "Ξεκίνα", "-m", "accept-edits"], atTerminal());
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("το κλειδί: [key removed]");
    const asked = JSON.stringify(server.player.requests);
    expect(asked).toContain("[key removed]");
    expect(asked + said.out).not.toContain(key);
  });
});
