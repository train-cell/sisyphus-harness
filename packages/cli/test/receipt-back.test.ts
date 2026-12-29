/** What the receipt says of the way back, from the command line over the real kernel (plan H1): only what `rewind` can really do. */
import { existsSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { shortId } from "../src/runs.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

interface Told {
  readonly run_id: string;
  readonly rollback_available: boolean;
  readonly corrections: readonly string[];
}

/** One task in the mode that asks for no file, and what its receipt says. */
async function told(turns: Parameters<Workshop["scene"]>[0], ...more: string[]): Promise<Told> {
  await shop.scene([...turns, says(text("Έγινε."))]);
  const said = await shop.cli(["run", "Κάνε το", "-m", "accept-edits", "--json", ...more]);
  return said.json() as Told;
}

it("names the way back of a task that changed a file, and rewind keeps the word", async () => {
  const receipt = await told([writes("νέο.txt", "ένα\n", "c1")]);
  expect(receipt).toMatchObject({ rollback_available: true, corrections: [] });

  const line = `${BRAND.command} rewind ${shortId(receipt)}`;
  const shown = await shop.cli(["review", receipt.run_id]);
  expect(shown.out).toContain(`to take back what it changed: ${line}`);
  expect((await shop.cli(["rewind", shortId(receipt), "--yes"])).exit).toBe(0);
  expect(existsSync(shop.inProject("νέο.txt"))).toBe(false);
});

it("says so of a file that a command has written too", async () => {
  const [code, going] = [
    shop.questionCode(),
    told([bash("touch σημάδι", "c1")], "--wait-minutes", "5"),
  ];
  expect((await shop.cli(["approve", await code, "--yes"])).exit).toBe(0);
  expect(await going).toMatchObject({ rollback_available: true });
});

it("names no way back when nothing was changed, and when the copies are switched off", async () => {
  const still = await told([]);
  const off = await told([writes("χωρίς.txt", "δύο\n", "c2")], "--no-snapshots");
  expect(existsSync(shop.inProject("χωρίς.txt"))).toBe(true);
  for (const receipt of [still, off]) {
    expect(receipt.rollback_available).toBe(false);
    expect((await shop.cli(["review", receipt.run_id])).out).not.toContain("rewind");
  }
});

it("says of a rewind that it can be taken back as well", async () => {
  const { run_id } = await told([writes("πίσω.txt", "τρία\n", "c3")]);
  const back = await shop.cli(["rewind", run_id, "--yes", "--json"]);
  const { rewind } = back.json() as { rewind: string };
  const { receipt } = await shop.at.system.call("run.receipt", { run_id: rewind });
  expect(receipt?.rollback_available).toBe(true);
});
