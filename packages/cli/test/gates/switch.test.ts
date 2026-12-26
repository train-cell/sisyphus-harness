/**
 * A person goes to another project while a run is replayed, and the page that follows this run loses its stream in the middle
 * (plan H14 "M1.4 to M1.7 and M2"). With the program, its page and the real kernel.
 * stands in: the replay server, for a real model, which would cost money and would not say the same twice.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { startRun } from "../support/cut-off.ts";
import { flat } from "../support/team.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await stopPages();
  await closeReplays();
  await shop.close();
});

interface Frame {
  readonly type: string;
  readonly event?: { readonly run_seq: number };
  readonly raw: string;
}
/** What a page hears about a run after the event with this number. It leaves as soon as `isEnough` says so. */
async function hears(
  ask: Awaited<ReturnType<typeof signedIn>>,
  run: string,
  after: number,
  isEnough: (frame: Frame) => boolean,
): Promise<Frame[]> {
  const headers = { "last-event-id": `${after}` };
  const answer = await ask(`/api/v1/runs/${run}/events`, { headers });
  const frames: Frame[] = [];
  const letters = new TextDecoder();
  let rest = "";
  for await (const piece of answer.body ?? []) {
    const parts = (rest + letters.decode(piece, { stream: true })).split("\n\n");
    rest = parts.pop() ?? "";
    for (const raw of parts) {
      const type = /^event: (.*)$/m.exec(raw)?.[1];
      if (type === undefined) continue;
      const frame = { ...JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? "{}"), type, raw };
      frames.push(frame);
      if (isEnough(frame)) return frames;
    }
  }
  return frames;
}
const seqsOf = (frames: readonly Frame[]) =>
  frames.flatMap(({ event }) => (event === undefined ? [] : [event.run_seq]));

it("a page that lost its stream misses nothing, and neither project hears of the other", async () => {
  expect((await shop.cli(["flags", "set", "context.follow_up_rules", "on"])).exit).toBe(0);
  const server = await shop.scene([
    says(text("Παλιά κουβέντα.")),
    says(text("Άλλη κουβέντα.")),
    bash("echo πρώτο > ένα.txt"),
    writes("δύο.txt", "δεύτερο\n"),
    says(text("Τέλος στο αρχείο.")),
    says(text("Τέλος στην αρχή.")),
  ]);
  const other = join(realpathSync(join(shop.at.home, "..")), "ledger-archive");
  mkdirSync(other);
  execFileSync("git", ["init", "--quiet", "-b", "main", other]);
  expect((await shop.cli(["run", "Μια παλιά ερώτηση"], { cwd: other })).exit).toBe(0);
  const talk = await shop.cli(["run", "Τι έχει εδώ;", "--json"]);
  const { run_id } = talk.json() as { run_id: string };
  const { session_id } = await shop.at.system.call("run.get", { run_id });
  const ask = await signedIn(await startPage(shop));

  const { gone } = startRun(shop, "Γράψε το πρώτο αρχείο", ["--check", "test -f ένα.txt"]);
  const code = await shop.questionCode();
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const first = runs[0]?.run_id ?? "";
  // The stream breaks after three events, and the run goes on while nobody hears it.
  const before = await hears(ask, first, 0, ({ event }) => event?.run_seq === 3);
  const words = "Πάμε στο ledger-archive τώρα.";
  const goesOn = ["run", words, "--session", session_id, "-m", "accept-edits", "--json"];
  const moved = await shop.cli(goesOn);
  expect(moved.exit, flat(moved)).toBe(0);
  const second = (moved.json() as { run_id: string }).run_id;
  expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
  expect(await gone).toBe(0);
  const after = await hears(ask, first, 3, ({ type }) => type === "ended");

  const seqs = [...seqsOf(before), ...seqsOf(after)];
  expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, at) => at + 1));
  expect(after.at(-1)?.type).toBe("ended");
  const heard = [...before, ...after].map(({ raw }) => raw).join("\n");
  expect(heard).toContain("Τέλος στην αρχή.");
  for (const foreign of [second, "Τέλος στο αρχείο", "ledger-archive"])
    expect(heard).not.toContain(foreign);

  const rootOf = async (run_id: string) =>
    (await shop.at.system.call("run.get", { run_id })).contract.project.root;
  expect([await rootOf(first), await rootOf(second)]).toEqual([shop.root, other]);
  expect([shop.root, other].map((root) => existsSync(join(root, "ένα.txt")))).toEqual([
    true,
    false,
  ]);
  expect([shop.root, other].map((root) => existsSync(join(root, "δύο.txt")))).toEqual([
    false,
    true,
  ]);
  const asked = server.player.requests.map(({ request }) => JSON.stringify(request));
  expect(asked).toHaveLength(6);
  for (const request of asked.slice(3, 5)) expect(request).not.toContain("Γράψε το πρώτο αρχείο");
  expect(asked[5]).not.toContain(words);
}, 120_000);
