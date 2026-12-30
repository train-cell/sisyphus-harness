/** What the terminal shows as the change of a task that goes on where another one of the same conversation has worked. The kernel is real. */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import type { FileChange } from "../../src/tui/changes.ts";
import { edits, Workshop, writes } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

async function begins(sessionId?: string): Promise<Opened> {
  const one = new Opened(shop);
  open.push(one);
  await one.desk.open(sessionId);
  return one;
}

/** What stands on the screen as the change of each task, the first one first. */
const shown = ({ view }: Opened): string[][] =>
  view.blocks.flatMap((block) => (block.kind === "changes" ? [block.files.map(linesOf)] : []));
const linesOf = ({ path, how, lines }: FileChange): string =>
  [
    `${path} ${how}`,
    ...lines.flatMap(({ sign, text }) => (sign === "+" || sign === "-" ? [`${sign}${text}`] : [])),
  ].join(" ");

it("a question after a change shows no change, and the next task shows its own lines only, also in the background", async () => {
  await shop.scene([
    ...[writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))],
    ...[says(text("Έχει μία γραμμή."))],
    ...[edits("b.txt", "δύο\n", "δύο\nτρία\n", "c2"), says(text("Πρόσθεσα μία γραμμή."))],
    ...[edits("b.txt", "τρία\n", "3\n", "c3"), says(text("Την άλλαξα."))],
  ]);
  const at = await begins();
  await at.desk.submit("/mode worktree");
  await at.desk.submit("Γράψε το b.txt");
  expect(shown(at)).toEqual([["b.txt new +δύο"]]);
  await at.desk.submit("Τι έχει το b.txt;");
  expect(shown(at)).toEqual([["b.txt new +δύο"]]);
  await at.desk.submit("Πρόσθεσε μία γραμμή στο b.txt");
  expect(shown(at)).toEqual([["b.txt new +δύο"], ["b.txt changed +τρία"]]);
  await at.desk.submit("/background");
  await at.desk.submit("Κάνε το τρία 3");
  expect(shown(at).at(-1)).toEqual(["b.txt changed -τρία +3"]);
});
