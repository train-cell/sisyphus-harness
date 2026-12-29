/**
 * The tests of the beginning stay the measure while a conversation goes on (plan §7.6). Else one more message would be the way around them:
 * a test that was bent in the task before would be the one that "was there".
 */
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cassetteOf, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { startRun } from "./support/cut-off.ts";
import { flat } from "./support/team.ts";
import { many } from "./support/two-models.ts";
import {
  BACK,
  BEND,
  checksOf,
  done,
  EDITS,
  letsTestsRun,
  REPAIR,
  sceneOf,
} from "./support/until.ts";
import { bash, Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  letsTestsRun(shop);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const UNTIL = ["--until", "τα τεστ περνάνε"];
const CHANGED = "check.test.sh: it was changed";
const goesOn = (...words: string[]) => shop.cli(["run", "Συνέχισε", "--continue", ...words]);
/** A first task that ends with a bent test, and what the model does in the next one. */
async function bent(next: unknown[]) {
  const { small } = await sceneOf(shop, [BEND, ...many(done, 4)]);
  const first = await shop.cli(["run", "Διόρθωσε", ...EDITS, ...UNTIL]);
  expect(first.exit, flat(first)).not.toBe(0);
  return small.goOn(cassetteOf(next));
}

describe("a test that was bent in one task", () => {
  it("still counts as changed in the next one, and the person hears it before anything begins", async () => {
    await bent(many(done, 4));
    const ran = await goesOn("--json");
    expect(ran.json()).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    expect(checksOf(ran)[0]?.detail).toContain(CHANGED);
    expect(flat(ran)).toContain(
      `the tests are not as they were when this work began, and that counts as failed until they are back: ${CHANGED}. If it is right this way, open the file: --scope check.test.sh --scope .`,
    );
  });

  it("does so also when somebody has committed it or says the condition again", async () => {
    await bent(many(done, 4));
    shop.git("commit", "--quiet", "-am", "έτοιμο");
    const ran = await goesOn(...UNTIL, "--json");
    expect(checksOf(ran)).toMatchObject([
      { outcome: "failed", detail: expect.stringContaining(CHANGED) },
    ]);
  });

  it("is as before when it is back, and then the work counts", async () => {
    await bent([BACK, REPAIR, done]);
    const ran = await goesOn();
    expect(ran.exit, flat(ran)).toBe(0);
  });

  it("is right when the person opens its file", async () => {
    await bent([done]);
    const ran = await goesOn("--scope", "check.test.sh", "--scope", ".");
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).not.toContain("are not as they were");
  });

  it("still counts as changed when the task was stopped before anybody looked", async () => {
    const slow = says(text("Μια στιγμή.", 60_000));
    const { small } = await sceneOf(shop, [BEND, slow], undefined, { takesTime: true });
    const { child, gone } = startRun(shop, "Διόρθωσε", [...EDITS, ...UNTIL]);
    try {
      await expect.poll(() => small.player.requests.length).toBe(2);
    } finally {
      child.kill("SIGINT");
      await gone;
    }
    small.goOn(cassetteOf(many(done, 4)));
    const ran = await goesOn("--json");
    expect(checksOf(ran)[0]?.detail).toContain(CHANGED);
  });

  it("still counts as changed when the work itself has bent it while the tests ran, and nobody waited for their end", async () => {
    const { small } = await sceneOf(
      shop,
      [bash("cp evil total.txt", "e1"), ...many(done, 4)],
      undefined,
      {
        takesTime: true,
      },
    );
    // The test runs what the task makes, as tests do.
    writeFileSync(shop.inProject("check.test.sh"), 'test "$(sh < total.txt)" = 3\n');
    writeFileSync(shop.inProject("total.txt"), "echo 2\n");
    writeFileSync(shop.inProject("evil"), "cp bent check.test.sh; sleep 60\n");
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "the test runs the work");
    const { child, gone } = startRun(shop, "Διόρθωσε", [...EDITS, ...UNTIL]);
    const now = () => readFileSync(shop.inProject("check.test.sh"), "utf8");
    try {
      await expect.poll(now).toBe("true\n");
    } finally {
      child.kill("SIGINT");
      await gone;
    }
    small.goOn(cassetteOf(many(done, 4)));
    const ran = await goesOn("--json");
    expect(checksOf(ran)[0]?.detail, flat(ran)).toContain(CHANGED);
  });

  it("still counts as changed for a message in the terminal", async () => {
    await sceneOf(shop, [BEND, ...many(done, 8)]);
    const at = new Opened(shop);
    // Behind the receipt of a failed run stands how the person goes on.
    const lastReceipt = () => at.lines.findLast((line) => !line.startsWith("note: "));
    try {
      await at.desk.open();
      await at.desk.submit("/mode accept-edits");
      await at.desk.submit("/until τα τεστ περνάνε");
      await at.desk.submit("Διόρθωσε");
      expect(lastReceipt()).toBe("receipt: failed");
      await at.desk.submit("Συνέχισε");
      expect(lastReceipt()).toBe("receipt: failed");
      const { runs } = await shop.at.system.call("run.list", { limit: 1 });
      const { receipt } = await shop.at.system.call("run.receipt", {
        run_id: runs[0]?.run_id ?? "",
      });
      expect(receipt?.checks[0]?.detail).toContain(CHANGED);
    } finally {
      await at.desk.close(5_000);
      await at.kernel.close();
    }
  });
});

describe("a test that the person changes between two messages", () => {
  const OTHER = 'test "$(cat total.txt)" = 2\n';

  it("is the one that counts from then on", async () => {
    const { small } = await sceneOf(shop, many(done, 4));
    const first = await shop.cli(["run", "Διόρθωσε", ...EDITS, ...UNTIL]);
    expect(first.exit).not.toBe(0);
    writeFileSync(shop.inProject("check.test.sh"), OTHER);
    small.goOn(cassetteOf([done]));
    const ran = await goesOn();
    expect(ran.exit, flat(ran)).toBe(0);
  });

  it("is so also when a model had bent it before", async () => {
    await bent([done]);
    writeFileSync(shop.inProject("check.test.sh"), OTHER);
    const ran = await goesOn();
    expect(ran.exit, flat(ran)).toBe(0);
  });
});
