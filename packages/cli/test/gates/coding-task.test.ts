/**
 * A small repair from the terminal, from the goal to the receipt (plan §18 M1): the model reads the program, changes one line of it and
 * says what it did, and the tests of the project decide whether that is true.
 * stands in: the replay server, for a real model, which would cost money and would not say the same twice.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
import { pause, Terminal } from "../tui/support/pty.ts";
import { KEY } from "../tui/support/virtual.ts";

// Whole programs start here, and a busy computer takes its time.
vi.setConfig({ testTimeout: 90_000 });
/** A key that comes too early after a question is no answer. */
const SETTLED_MS = 900;
let shop: Workshop;
let at: Terminal | null = null;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await at?.close();
  await closeReplays();
});
afterAll(() => shop.close());

const PROGRAM = "sum() { echo $(($1 - $2)); }\n";
const TESTS = '. ./sum.sh\ntest "$(sum 2 3)" = 5 || { echo "2 and 3 are not 5"; exit 1; }\n';
const digest = createHash("sha256").update(PROGRAM).digest("hex");
const edit = (line: string) =>
  calls(
    call("c2", "edit"),
    args({ path: "sum.sh", digest, edits: [{ old: PROGRAM.trimEnd(), text: line }] }),
  );

/** Nobody knows what `make test` does, so the person is asked about it. They say yes each time, until the run has its receipt. */
async function yesToTheTests(screen: Terminal) {
  for (;;) {
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const run_id = runs[0]?.run_id;
    const run = run_id === undefined ? null : await shop.at.system.call("run.get", { run_id });
    // The newest run can still be the one of another project.
    if (run?.contract.project.root === shop.root && run.receipt !== undefined) return run.receipt;
    if (screen.text.includes("look closer")) {
      expect(screen.text).toContain("make test");
      await pause(SETTLED_MS);
      screen.type("y");
      await screen.seesNot("look closer");
    }
    await pause(100);
  }
}

it.each([
  ["a repair that is right succeeds", "sum() { echo $(($1 + $2)); }", "succeeded", "✓"],
  ["a repair that only says so does not", "sum() { echo $(($1 * $2)); }", "failed", "✗"],
])("%s", async (_what, line, ending, mark) => {
  const wrong = says(text("Διορθώθηκε."));
  const server = await shop.scene([
    calls(call("c1", "read"), args({ path: "sum.sh" })),
    edit(line),
    ...Array.from({ length: 6 }, () => wrong),
  ]);
  writeFileSync(shop.inProject("sum.sh"), PROGRAM);
  writeFileSync(shop.inProject("check.sh"), TESTS);
  writeFileSync(shop.inProject("Makefile"), "test:\n\t@sh check.sh\n");
  shop.git("add", ".");
  shop.git("commit", "--quiet", "-m", "a sum that is wrong");

  at = new Terminal(shop, { columns: 100, rows: 40 });
  await at.sees("no run yet");
  at.type("/mode accept-edits", KEY.enter);
  await at.sees("the mode of the next task is accept-edits");
  at.type("Το άθροισμα βγαίνει λάθος. Διόρθωσέ το", KEY.enter);
  const receipt = await yesToTheTests(at);
  await at.sees(`${mark} ${ending}`);
  at.save(`coding-${ending}`);

  expect(readFileSync(shop.inProject("sum.sh"), "utf8")).toBe(`${line}\n`);
  expect(JSON.stringify(server.player.requests[1])).toContain("sum() { echo $(($1 - $2)); }");
  expect(receipt).toMatchObject({
    terminal_state: ending,
    checks: [{ check_id: "tests", outcome: ending === "succeeded" ? "passed" : "failed" }],
  });
});
