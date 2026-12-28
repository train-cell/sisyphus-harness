/** `sessions find WORDS`: the names, goals and messages of the conversations of this computer, newest first (plan M1.9). Real kernel and runs, the model is played. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

type Found = {
  readonly words: string;
  readonly hits: readonly {
    readonly session_id: string;
    readonly name: string | null;
    readonly role: string | null;
    readonly passage: string;
    readonly created_at: string;
  }[];
};

// Made up at run time, in the form that a provider gives out. Nothing here may be a real key.
const KEY = ["sk-", "4c1e".repeat(6)].join("");

describe("sessions find", () => {
  it("finds the words in goals and in answers, without accents and in any case, newest first", async () => {
    await shop.scene([
      says(text("Το πρώτο είναι το α.")),
      says(text("Η πρώτη θύρα είναι η 4470.")),
    ]);
    expect((await shop.cli(["run", "Ποιο είναι το πρώτο;"])).exit).toBe(0);
    expect((await shop.cli(["run", "Πες για την πρώτη θύρα"])).exit).toBe(0);
    const said = await shop.cli(["sessions", "find", "ΠΡΩΤΟ", "--json"]);
    expect(said.exit, said.err).toBe(0);
    const found = said.json() as Found;
    expect(found.hits.map(({ passage }) => /πρώτ/i.test(passage))).toEqual([true, true]);
    const times = found.hits.map(({ created_at }) => created_at);
    expect(times).toEqual([...times].sort().reverse());
    expect(found.hits[0]?.session_id).not.toBe(found.hits[1]?.session_id);
  });

  it("finds a conversation by its name, and says so in its line", async () => {
    await shop.scene([says(text("Ένα."))]);
    expect((await shop.cli(["run", "Κάτι άλλο"])).exit).toBe(0);
    expect((await shop.cli(["sessions", "name", "last", "Ταξίδι στη Ρόδο"])).exit).toBe(0);
    const found = (await shop.cli(["sessions", "find", "ροδο", "--json"])).json() as Found;
    expect(found.hits.some(({ name }) => name === "Ταξίδι στη Ρόδο")).toBe(true);
  });

  it("gives one line of context a hit, and never a key that was said or named", async () => {
    await shop.scene([says(text(`Το κλειδί είναι ${KEY} και τίποτα άλλο.`))]);
    expect((await shop.cli(["run", "Ποιο είναι το κλειδί;"])).exit).toBe(0);
    const human = await shop.cli(["sessions", "find", "κλειδι"]);
    expect(human.exit, human.err).toBe(0);
    expect(human.out.split("\n").filter((line) => line.includes("κλειδ"))).not.toHaveLength(0);
    expect(human.screen).not.toContain(KEY);
  });

  it("gives a program the passage without the key too", async () => {
    await shop.scene([says(text(`Το αντικλείδι είναι ${KEY}, φύλαξέ το.`))]);
    expect((await shop.cli(["run", "Πού το έβαλα;"])).exit).toBe(0);
    const said = await shop.cli(["sessions", "find", "αντικλείδι", "--json"]);
    const { hits } = said.json() as Found;
    // The passage of the answer is there whole, so the key is not only cut off by a narrow line.
    expect(hits.map(({ passage }) => passage).join("\n")).toContain("φύλαξέ το");
    expect(said.out).not.toContain(KEY.slice(3));
  });

  it("finds no question beside the task, because no list shows one", async () => {
    const aside = "aside-0f0f0f0f0f0f";
    await shop.at.system.call("ledger.session_create", {
      session_id: aside,
      surface: "tui",
      mode: "plan",
      model_profile: "default",
    });
    await shop.at.system.call("ledger.append_entry", {
      entry_id: "aside-entry-1",
      session_id: aside,
      turn_index: 0,
      role: "user",
      body: "Ζήτημα πλάι μυστικό",
      command_id: "cmd-aside-entry-1",
    });
    const found = (await shop.cli(["sessions", "find", "μυστικο", "--json"])).json() as Found;
    expect(found.hits).toEqual([]);
  });

  it("takes at most --limit hits, and needs words", async () => {
    // A conversation whose name has the word, and whose messages do not: it is a hit of its own.
    await shop.scene([says(text("Ένα ακόμη."))]);
    expect((await shop.cli(["run", "Κάτι ακόμη"])).exit).toBe(0);
    expect((await shop.cli(["sessions", "name", "last", "Πρώτο σχέδιο"])).exit).toBe(0);
    const all = (await shop.cli(["sessions", "find", "πρωτο", "--json"])).json() as Found;
    expect(all.hits.map(({ name }) => name)).toContain("Πρώτο σχέδιο");
    expect(all.hits).toHaveLength(3);
    const many = (
      await shop.cli(["sessions", "find", "πρωτο", "--limit", "1", "--json"])
    ).json() as Found;
    expect(many.hits).toHaveLength(1);
    const none = await shop.cli(["sessions", "find"]);
    expect(none.exit).toBe(2);
    expect(none.err).toContain("WORDS");
  });

  it("says that nothing is there, and exits with 0, for words that nothing has", async () => {
    const said = await shop.cli(["sessions", "find", "ζζζζζζ", "--json"]);
    expect(said.exit).toBe(0);
    expect((said.json() as Found).hits).toEqual([]);
  });
});
