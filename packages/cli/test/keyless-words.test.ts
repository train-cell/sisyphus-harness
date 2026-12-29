/**
 * A key that the kernel keeps does not stand in the words of a model: not on the screen, not in a file below the home, and not in the next
 * request (plan Appendix B, "Redaction"). The program, the kernel, its store and the record are the real ones. The model is played, and it cuts
 * the key where it wants.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { shortDigest } from "../../tools/src/files/edit-format.ts";
import { sha256Of } from "../../tools/src/files/text-file.ts";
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

const inOne = (all: string) => all.replace(/\s+/g, " ");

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

  it("is hidden in a file and in changes that the person names, and stays in the file that the model writes back", async () => {
    const before = `DB=${KEY}\nPORT=1\n`;
    const path = "compose.txt";
    const back = {
      path,
      text: "DB=***\nPORT=2\n",
      digest: shortDigest(sha256Of(before)),
    };
    const model = await shop.scene([calls(call("c1", "write"), args(back)), says(text("Έγινε."))]);
    const file = shop.inProject(path);
    writeFileSync(file, before);
    // So git shows its lines as changes.
    execFileSync("git", ["-C", shop.root, "add", "--intent-to-add", path]);
    const words = `Άλλαξε το PORT στο @${path}, δες και @diff`;
    const done = await shop.cli(["run", "--mode", "accept-edits", "--no-snapshots", words]);
    expect(done.exit, done.err).toBe(0);
    const [first = "", second = ""] = model.player.requests.map((one) => JSON.stringify(one));
    // Once as the file, and once as git shows it.
    expect(first.match(/DB=\*+/gu)).toHaveLength(2);
    expect(second).toContain("has a key that you were not shown");
    expect(first + second).not.toContain(HALVES[1]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(filesWithKey()).toEqual([]);
  });

  it("ends a task when the kernel cannot read it, says why also in the terminal, and the task goes on after that", async () => {
    await shop.scene([says(text("Ναι.")), says(text("Ναι.")), says(text("Ναι."))]);
    // The kernel takes no list of the names that others can read. That has the code of a locked keychain, and no test may lock a real one.
    const names = join(shop.at.home, "secrets", "names.json");
    chmodSync(names, 0o644);
    const WHY = "so that it can take it out of what a model says and reads";
    const ended = await shop.cli(["run", "Πες ναι"]);
    expect(ended.exit).not.toBe(0);
    expect(ended.err).toContain("(ERR_SECRET_STORE)");
    expect(inOne(ended.err)).toContain(WHY);
    expect(inOne(ended.err)).toContain("chmod 600");
    // A command that is no task names none that could go on.
    const alone = await shop.cli(["key", "set", "demo-key"], { input: KEY });
    expect(alone.err).toContain("(ERR_SECRET_STORE)");
    expect(alone.err).not.toContain("resume");
    expect(ended.out).not.toContain("Ναι.");
    const at = new Opened(shop, {});
    open.push(at);
    await at.desk.open(undefined);
    await at.desk.submit("Πες ναι");
    expect(inOne(at.lines.join("\n"))).toContain(WHY);
    chmodSync(names, 0o600);
    const [, run = ""] = /resume ([0-9a-f]{12})/u.exec(inOne(ended.err)) ?? [];
    const later = await shop.cli(["resume", run]);
    expect([later.exit, later.out], later.err).toEqual([0, expect.stringContaining("Ναι.")]);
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
