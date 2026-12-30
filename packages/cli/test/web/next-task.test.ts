/**
 * What the page names as the change of a task that goes on where another one of the same conversation has worked. The page, the kernel and the
 * files are real. stands in: the replay server, for a real model, which would cost money.
 */
import type { DiffView } from "@harness/bff/wire";
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { edits, Workshop, writes } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
let commands = 0;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

interface Begun {
  readonly run_id: string;
  readonly session_id: string;
}

async function task(path: string, body: object): Promise<Begun> {
  const command_id = `cmd-next-task-${++commands}`;
  const answer = await ask(`/api/v1${path}`, { method: "POST", body: { command_id, ...body } });
  const { data } = (await answer.json()) as { data: Begun };
  const { run_id } = data;
  await expect
    .poll(async () => (await shop.at.system.call("run.get", { run_id })).state)
    .toBe("succeeded");
  return data;
}

/** Each file with its new lines, as the page gets them. */
async function changed({ run_id }: Begun): Promise<string[]> {
  const answer = await ask(`/api/v1/files/diff?run=${run_id}`);
  const { data } = (await answer.json()) as { data: DiffView };
  return data.files.map(({ path, lines }) =>
    [path, ...lines.flatMap(({ sign, text }) => (sign === "+" ? [text] : []))].join(" +"),
  );
}

it.each(["worktree", "accept_edits"])(
  "in the mode %s a question after a change names no change, and the next task names only its own lines",
  async (mode) => {
    await shop.modelSays([
      ...[writes(`${mode}.txt`, "δύο\n"), says(text("Το έγραψα."))],
      ...[says(text("Μία γραμμή."))],
      ...[edits(`${mode}.txt`, "δύο\n", "δύο\nτρία\n", "c2"), says(text("Πρόσθεσα."))],
    ]);
    const first = await task("/runs", { goal: "Γράψε το", mode });
    expect(await changed(first)).toEqual([`${mode}.txt +δύο`]);
    const goesOn = `/sessions/${first.session_id}/messages`;
    expect(await changed(await task(goesOn, { text: "Τι έχει;" }))).toEqual([]);
    expect(await changed(await task(goesOn, { text: "Πρόσθεσε μία γραμμή" }))).toEqual([
      `${mode}.txt +τρία`,
    ]);
  },
  120_000,
);
