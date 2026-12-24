/** What agents and the person read about the parts of a task. However much many workers say, a model still has to read it (plan §8.3, H7). */
import { describe, expect, it } from "vitest";
import type { BoardState, CardNow } from "../src/board/state.ts";
import { errandText, summaryText } from "../src/crew/words.ts";
import { card } from "./support/site.ts";

const now = (id: string, more: Partial<CardNow> = {}): CardNow => ({
  ...{
    card: { ...card(id, [id]), behind: [] },
    state: "accepted",
    owner: null,
    takes: 1,
    failures: 0,
    why: null,
  },
  ...{ commit: null, files: [], answer: `Τέλος του ${id}.`, ...more },
});
const boardOf = (...cards: CardNow[]): BoardState => ({
  ...{ way: null, cards, notes: [], steps: new Map(), alone: null },
});
const long = (id: string) => `${"λόγια ".repeat(3_300)}Τέλος του ${id}.`;

describe("the words of many workers", () => {
  it("are whole as long as there is room", () => {
    const text = summaryText(boardOf(now("a", { answer: long("a") }), now("b")));
    expect(text).toContain(`> ${long("a")}`);
    expect(text).toContain("b (accepted): Μέρος b\n> Τέλος του b.");
  });

  it("share the room of one answer, each with its end, and no part is left out", () => {
    const ids = Array.from({ length: 64 }, (_, at) => `p${at + 1}`);
    const text = summaryText(boardOf(...ids.map((id) => now(id, { answer: long(id) }))));
    expect(text.length).toBeLessThan(60_000);
    for (const id of ids) {
      expect(text).toContain(`${id} (accepted): Μέρος ${id}`);
      expect(text).toContain(`Τέλος του ${id}.`);
    }
    // Whoever has said little is not cut for the others.
    const mixed = summaryText(
      boardOf(
        now("short", { answer: "μικρό ".repeat(20) }),
        ...ids.map((id) => now(id, { answer: long(id) })),
      ),
    );
    expect(mixed).toContain("μικρό ".repeat(20).trim());
  });

  it("do not fill the errand of a worker that builds on all of them", () => {
    const ids = Array.from({ length: 20 }, (_, at) => `p${at + 1}`);
    const before = ids.map((id) => now(id, { answer: long(id) }));
    const mine = now("mine", {
      card: { ...card("mine", ["m"], { after: ids }), behind: [] },
      state: "working",
    });
    const text = errandText("Όλα", boardOf(...before, mine), mine, "none");
    expect(text.length).toBeLessThan(60_000);
    for (const id of ids) expect(text).toContain(`Τέλος του ${id}.`);
  });
});
