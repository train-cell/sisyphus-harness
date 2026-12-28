/** `sessions tree`: the places where a conversation forked or went back, and how to go on from each (extras §2). The kernel and the runs are real; the model is played. */
import { BRAND } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** A conversation with one run that answers. Its ID is the newest one. */
async function conversation(words: string): Promise<string> {
  await shop.scene([says(text(words))]);
  expect((await shop.cli(["run", words])).exit).toBe(0);
  const [newest] = (await shop.at.system.call("ledger.session_list", { limit: 1 })).sessions;
  return newest?.session_id ?? "";
}

/** The words that the person gave first in a conversation, with the run that wrote them. */
async function firstWords(session: string) {
  const tree = await new SessionTrees(shop.at.system).read(session);
  const node = tree.nodes.find(({ entry }) => entry.role === "user");
  if (node === undefined) throw new Error("the conversation has no words of the person");
  return node;
}

/** A way on from an entry, written into the ledger as the terminal writes it when it goes back. */
async function wayFrom(
  session: string,
  parent_entry_id: string,
  turn_index: number,
  role: string,
  body: string,
): Promise<void> {
  const { project_id } = await shop.at.system.call("ledger.session_get", { session_id: session });
  await shop.at.system.call("ledger.append_entry", {
    session_id: session,
    parent_entry_id,
    turn_index,
    role,
    body,
    project_id,
  });
}

describe("sessions tree", () => {
  it("says that a conversation which goes one way has no place", async () => {
    await conversation("Πες κάτι");
    const shown = await shop.cli(["sessions", "tree", "last"]);
    expect([shown.exit, shown.out]).toEqual([
      0,
      "No place where it forked or went back: the conversation goes one way.\n",
    ]);
  });

  it("gives each turn where the conversation goes on in two ways, with the run that wrote it and the way on", async () => {
    const session = await conversation("Φτιάξε κάτι");
    const first = await firstWords(session);
    const { turn_index } = first.entry;
    await wayFrom(session, first.entry.entry_id, turn_index, "user", "Αλλιώς");
    const shown = await shop.cli(["sessions", "tree", session, "--json"]);
    expect(shown.json()).toEqual({
      session_id: session,
      places: [{ turn: turn_index, ways: 2, summarized: false, run_id: first.run_id }],
    });
    const human = await shop.cli(["sessions", "tree", session]);
    expect(human.out).toBe(
      `turn ${turn_index}: 2 ways from here. To go on from here: ${BRAND.command} fork ${first.run_id} --turn ${turn_index}\n`,
    );
  });

  it("says that a way which was left has a summary behind it, and counts all the ways", async () => {
    const session = await conversation("Κάνε ένα βήμα");
    const first = await firstWords(session);
    const { turn_index } = first.entry;
    await wayFrom(session, first.entry.entry_id, turn_index, "user", "Άλλο");
    await wayFrom(
      session,
      first.entry.entry_id,
      turn_index,
      "summary",
      "Η άλλη δοκιμή έμεινε στη μέση.",
    );
    const shown = await shop.cli(["sessions", "tree", session, "--json"]);
    expect(shown.json()).toMatchObject({
      places: [{ turn: turn_index, ways: 3, summarized: true, run_id: first.run_id }],
    });
    const human = await shop.cli(["sessions", "tree", session]);
    expect(human.out).toContain(
      `turn ${turn_index}: 3 ways from here, and the way that was left has a summary.`,
    );
  });
});
