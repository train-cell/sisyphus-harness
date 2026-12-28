/** What the receipt says beside the end of the run (plan H1): whether `rewind` can bring something back, and what the person said while it worked. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";
import { withSnapshots } from "../../src/interaction/snapshots.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, OLD_NOTE, Place, sharedKernel } from "../support/task.ts";

const SLOW = 120_000;

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const done = says(text("Έτοιμο"));
const writes = (path: string, words: string) =>
  calls(...[call(`w-${path}`, "write"), args({ path, text: words })]);
const reads = calls(...[call("r1", "read"), args({ path: "note.md" })]);
const replaces = (words: string) =>
  calls(...[call("w-note", "write"), args({ ...OLD_NOTE, text: words })]);

/** The tools as the program has them: the files before and after each change are kept. */
const kept = async (at: Place) => {
  const { home } = await sharedKernel();
  const scratch = join(home, "scratch", at.runId);
  return { host: withSnapshots({ host: at.host, store: at.store, scratch }) };
};

it("says that rewind can bring back a file that is new, and one that was there before", async () => {
  for (const answer of [writes("νέο.md", "ένα"), replaces("άλλο κείμενο")]) {
    const { adapter } = await replay("openai", [answer, done]);
    const at = await Place.make();
    await at.run(adapter, await kept(at));
    expect((await at.receipt())?.rollback_available).toBe(true);
  }
});

it("does not say it when nothing was changed, and when the files were not kept", async () => {
  const asked = await replay("openai", [reads, done]);
  const still = await Place.make();
  await still.run(asked.adapter, await kept(still));
  expect((await still.receipt())?.rollback_available).toBe(false);

  const { adapter } = await replay("openai", [writes("νέο.md", "ένα"), done]);
  const off = await Place.make();
  await off.run(adapter);
  expect(off.text("νέο.md")).toBe("ένα");
  expect((await off.receipt())?.rollback_available).toBe(false);
});

it("does not say it when the person has changed or taken away the file since", async () => {
  for (const act of [
    (path: string) => writeFileSync(path, "του ανθρώπου"),
    (path: string) => rmSync(path),
  ]) {
    const { adapter } = await replay("openai", [writes("νέο.md", "ένα"), reads, done]);
    const at = await Place.make();
    at.before.set("read", () => act(join(at.root, "νέο.md")));
    await at.run(adapter, await kept(at));
    expect((await at.receipt())?.rollback_available).toBe(false);
  }
});

it(
  "counts what a worker before this one has changed and has heard",
  async () => {
    const first = await replay("openai", [
      writes("νέο.md", "ένα"),
      reads,
      { chunks: [text("μισή")], finish: "cut" },
    ]);
    const at = await Place.make();
    const inbox = (of: Place) => ({ inbox: of.messages.inboxOf(of.runId) });
    at.before.set("read", async () => void (await at.messages.steer(at.runId, "Στα ελληνικά.")));
    const stop = new AbortController();
    const cut = at.run(first.adapter, {
      ...(await kept(at)),
      ...inbox(at),
      observe: ({ kind }) => {
        // The worker is gone in the middle of its last answer.
        if (kind === "text") void at.store.close();
      },
      signal: stop.signal,
    });
    await expect(cut).rejects.toThrow();

    const next = await at.takeOver();
    const { adapter } = await replay("openai", [done]);
    await next.run(adapter, { ...(await kept(next)), ...inbox(next) });
    expect(await next.receipt()).toMatchObject({
      terminal_state: "succeeded",
      rollback_available: true,
      corrections: ["Στα ελληνικά."],
    });
  },
  SLOW,
);

it("does not count what another run of the conversation has done in another folder", async () => {
  const at = await Place.make();
  await at.store.open();
  const { session_id, project } = at.contract;
  const copy = join(at.root, "..", "αντίγραφο");
  mkdirSync(copy);
  const away = await Place.make({ contract: { session_id, project: { ...project, root: copy } } });
  const { adapter } = await replay("openai", [writes("νέο.md", "ένα"), done]);
  await away.run(adapter, await kept(away));
  expect((await away.receipt())?.rollback_available).toBe(true);
  // The person has the same file here, and no run has written it.
  writeFileSync(join(at.root, "νέο.md"), "ένα");
  expect(await at.store.canRewind()).toBe(false);
});

it("has the words of the person in their order, and not those of the program", async () => {
  const { adapter } = await replay("openai", [
    reads,
    // An answer that is too long for the model: the program says so, and that is no word of the person.
    { chunks: [text("μισή")], finish: "length" },
    done,
  ]);
  const at = await Place.make();
  at.before.set("read", async () => {
    await at.messages.steer(at.runId, "Όχι αυτό.");
    await at.messages.helped(at.runId, "helper-1", "Το βρήκα.");
    await at.messages.steer(at.runId, "The other file.");
  });
  await at.run(adapter, { inbox: at.messages.inboxOf(at.runId) });
  expect(await at.said("program")).toHaveLength(2);
  expect((await at.receipt())?.corrections).toEqual(["Όχι αυτό.", "The other file."]);
});

it("cuts a message that is longer than a receipt takes, and keeps its letters whole", async () => {
  const { adapter } = await replay("openai", [reads, done]);
  const at = await Place.make();
  at.before.set("read", async () => {
    await at.messages.steer(at.runId, `άλφα ${"😀".repeat(5_000)}`.slice(1));
  });
  await at.run(adapter, { inbox: at.messages.inboxOf(at.runId) });
  const [said = ""] = (await at.receipt())?.corrections ?? [];
  expect(said.startsWith("λφα 😀")).toBe(true);
  expect(said.endsWith("😀…")).toBe(true);
  expect(said.length).toBeLessThanOrEqual(4_096);
  expect(said.isWellFormed()).toBe(true);
});
