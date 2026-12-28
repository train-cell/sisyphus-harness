/** `sessions WORDS` finds the conversations by their name and by the words that the person has asked in them (extras §2). The kernel and the runs are real, and the model is played. */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import type { Conversations } from "../src/show/standing.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

const listed = async (...words: string[]) =>
  (await shop.cli(["sessions", "--json", ...words])).json() as Conversations;

describe("sessions WORDS", () => {
  it("finds a conversation by a word of its name, in any case and without the accents", async () => {
    await shop.scene([says(text("Ναι."))]);
    expect((await shop.cli(["run", "Φτιάξε κάτι άλλο"])).exit).toBe(0);
    const [only] = (await listed()).sessions;
    expect(only).toBeDefined();
    expect(
      (await shop.cli(["sessions", "name", only?.session_id ?? "", "Ταξίδι", "στη", "Ρόδο"])).exit,
    ).toBe(0);
    const found = await listed("ροδο");
    expect(found.sessions.map(({ name }) => name)).toEqual(["Ταξίδι στη Ρόδο"]);
    expect((await listed("ΤΑΞΙΔΙ")).sessions).toHaveLength(1);
  });

  it("finds a conversation by the words that the person has asked, and by no other", async () => {
    await shop.scene([says(text("Τώρα είναι ώρα."))]);
    expect((await shop.cli(["run", "Τι ώρα είναι;"])).exit).toBe(0);
    await shop.scene([says(text("Έγινε."))]);
    expect((await shop.cli(["run", "Φτιάξε το x"])).exit).toBe(0);
    const found = await listed("τι", "ωρα");
    expect(found.sessions.map(({ now }) => now.run?.goal)).toEqual(["Τι ώρα είναι;"]);
    expect(found.questions).toEqual([]);
  });

  it("says that no conversation has the words, and lists none", async () => {
    const none = await shop.cli(["sessions", "αυτό-δεν-υπάρχει-πουθενά"]);
    expect(none.exit).toBe(0);
    expect(none.out).toBe(
      `No conversation has the words "αυτό-δεν-υπάρχει-πουθενά" in its name or in what the person asked.\n`,
    );
    expect((await listed("αυτό-δεν-υπάρχει-πουθενά")).sessions).toEqual([]);
  });
});
