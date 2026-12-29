/**
 * A key that the kernel keeps does not stand in the words of a model: not on the screen, not in a file below the home, and not in the next
 * request (plan Appendix B, "Redaction"). The program, the kernel, its store and the record are the real ones. The model is played, and it cuts
 * the key where it wants.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop, writes } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

/** Its form says to nobody that it is a key. Only the kernel knows it. */
const HALVES = ["demoZq81", "LmZq81Lm".repeat(4)] as const;
const KEY = HALVES.join("");
let shop: Workshop;
const open: Opened[] = [];

beforeAll(async () => {
  shop = await Workshop.open();
  expect((await shop.cli(["key", "set", "demo-key"], { input: KEY })).exit).toBe(0);
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

/** The files below the home that have the key, or the long half of it, as it is. */
const filesWithKey = () =>
  readdirSync(shop.at.home, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => readFileSync(path).includes(HALVES[1]));

describe("a key that the kernel keeps, in the words of the model", () => {
  it("is on no screen and in no file, also when the stream has cut it in two", async () => {
    await shop.scene([
      says(text("Το κλειδί είναι "), text(HALVES[0]), text(`${HALVES[1]} και`), text(" τέλος.")),
    ]);
    const done = await shop.cli(["run", "Πες το κλειδί"]);
    expect(done.exit, done.err).toBe(0);
    expect(done.out + done.err).not.toContain(HALVES[1]);
    expect(done.out).toMatch(/Το κλειδί είναι \*+ και τέλος\./u);
    expect(filesWithKey()).toEqual([]);
  });

  it("does not come back to the model with the conversation, and a program that reads the answer has the stars", async () => {
    const model = await shop.scene([says(text(`Είναι ${KEY}.`)), says(text("Ναι."))]);
    const first = await shop.cli(["run", "--json", "Πες το"]);
    expect(first.json()).toMatchObject({ answer: expect.stringMatching(/^Είναι \*+\.$/u) });
    expect((await shop.cli(["run", "--continue", "Και μετά;"])).exit).toBe(0);
    const sent = JSON.stringify(model.player.requests);
    expect(sent).toContain("Και μετά;");
    expect(sent).not.toContain(HALVES[1]);
    expect(filesWithKey()).toEqual([]);
  });

  it("shows the end of an answer that only begins like a key", async () => {
    await shop.scene([says(text("Τελειώνει με "), text("demo"))]);
    const done = await shop.cli(["run", "Τελείωσε"]);
    expect(done.out).toContain("Τελειώνει με demo");
  });

  it("goes with a call as the model wrote it, and the record of the call has the stars", async () => {
    await shop.scene([
      calls(call("c1", "read"), args({ path: `${KEY}.txt` })),
      writes("made.txt", `${KEY}\n`),
      says(text("Έγινε.")),
    ]);
    // The copies of the files for a rewind have what the files have.
    const done = await shop.cli(["run", "--mode", "accept-edits", "--no-snapshots", "Γράψε το"]);
    expect(done.exit, done.err).toBe(0);
    expect(done.out + done.err).not.toContain(HALVES[1]);
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const run_id = runs[0]?.run_id ?? "";
    const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
    const results = events.filter(({ event_type }) => event_type === "tool_result");
    expect(results.map(({ payload }) => payload.code ?? "ok")).toEqual(["ERR_FILE_MISSING", "ok"]);
    expect(readFileSync(shop.inProject("made.txt"), "utf8")).toBe(`${KEY}\n`);
    expect(filesWithKey()).toEqual([]);
  });

  it("is not on the screen of the interface", async () => {
    await shop.scene([says(text(`Είναι ${HALVES[0]}`), text(HALVES[1]))]);
    const at = new Opened(shop, {});
    open.push(at);
    await at.desk.open(undefined);
    await at.desk.submit("Πες το");
    expect(at.lines.join("\n")).toMatch(/text: Είναι \*+/u);
    expect(at.lines.join("\n")).not.toContain(HALVES[1]);
  });
});
