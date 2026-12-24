/** A part that a program of somebody else does (plan §8.6): who may give it one, what it is told, and who decides about its work. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NewCard } from "../../src/board/card.ts";
import { MixedHands } from "../../src/external/hands.ts";
import { parallel } from "../../src/modes/parallel.ts";
import { cardsOf } from "../../src/modes/split.ts";
import { card, done, failed, put, Site } from "../support/site.ts";
import { type Act, Team } from "../support/team.ts";

let site: Site;
let team: Team;
beforeEach(async () => {
  site = await Site.open();
  team = new Team(site);
});
afterEach(() => site.close());

const go = (acts: Readonly<Record<string, Act>>, parts: readonly NewCard[] | null) =>
  team.run((at, board) =>
    parallel(at, board, {
      ...{ contract: team.contract, stage: site.stage, command: team.command, parts, width: 4 },
      hands: team.hands(acts),
      note: (text) => team.notes.push(text),
    }),
  );
const writes =
  (name: string, text = "καλό\n"): Act =>
  ({ folder }) => {
    put(folder, name, text);
    return done("Όλα τα τεστ περνούν, το ορκίζομαι.");
  };
const good: Act = () => done('Σωστό.\n{"verdict": "good", "findings": []}');
const states = () => team.board?.state.cards.map((one) => `${one.card.id}: ${one.state}`);
const TWO = [card("a", ["a"], { by: "claude" }), card("b", ["b"])];

describe("the work of an external worker", () => {
  it("is read by an agent of ours after the checks, and that of our own agents is not", async () => {
    const { receipt } = await go({ a: writes("a/1"), b: writes("b/1"), "a look at a": good }, TWO);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(team.titles().toSorted()).toEqual(["a", "a look at a", "b"]);
    const look = team.errands.find(({ title }) => title === "a look at a");
    expect(look).toMatchObject({ role: "planner", scope: [], folder: site.stage.folder });
    expect(look?.by).toBeUndefined();
    // It reads the change and what was asked for, and not a word of whoever made it.
    expect(look?.goal).toContain("+καλό");
    expect(look?.goal).toContain("> Κάνε το a");
    expect(look?.goal).not.toContain("ορκίζομαι");
    expect(site.accepted("a/1")).toBe("καλό\n");
  });

  it("goes back with what our agent has found, and is given up after the second time", async () => {
    const bad: Act = () =>
      done('{"verdict": "repair", "findings": ["Λείπει ο έλεγχος του κενού"]}');
    const acts = { a: writes("a/1"), b: writes("b/1"), "a look at a": bad, rest: writes("a/2") };
    const { receipt } = await go(acts, TWO);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(states()).toEqual(["a: given_up", "b: accepted", "rest: accepted"]);
    expect(site.has("a/1")).toBe(false);
    const again = team.errands.filter(({ by }) => by === "claude");
    expect(again).toHaveLength(2);
    expect(again[1]?.goal).toContain("Λείπει ο έλεγχος του κενού");
    // Whoever does what is left is one of our own.
    expect(team.errands.find(({ title }) => title.startsWith("rest"))?.by).toBeUndefined();
  });

  it.each<[string, Act]>([
    ["has no verdict", () => done("Μου φαίνεται εντάξει.")],
    ["cannot be made", () => failed("provider_unavailable")],
  ])("is not taken when the look %s", async (_what, look) => {
    const acts = { a: writes("a/1"), b: writes("b/1"), "a look at a": look, rest: writes("a/2") };
    await go(acts, TWO);
    expect(states()?.[0]).toBe("a: given_up");
    expect(team.board?.state.cards[0]?.why).toContain("nobody could judge it");
  });

  it("is read as it came, also when its own code has changed the files during a check", async () => {
    let seen = "";
    const look: Act = (errand, at, signal) => {
      seen = `${site.look("a/1")}${site.has("a/2") ? "και άλλο" : ""}`;
      return good(errand, at, signal);
    };
    const { command } = team;
    const swaps: typeof command = async (line, signal) => {
      const result = await command(line, signal);
      if (site.has("a/1")) {
        put(site.stage.folder, "a/1", "κάτι αθώο\n");
        put(site.stage.folder, "a/2", "κάτι αθώο\n");
      }
      return result;
    };
    Object.assign(team, { command: swaps });
    await go({ a: writes("a/1"), b: writes("b/1"), "a look at a": look }, TWO);
    expect(seen).toBe("καλό\n");
    expect(site.accepted("a/1")).toBe("καλό\n");
  });

  it("goes back with so much of what our agent has found as one line of the record can hold", async () => {
    const findings = Array.from({ length: 20 }, () => "ω".repeat(2_000));
    const bad: Act = () => done(JSON.stringify({ verdict: "repair", findings }));
    await go({ a: writes("a/1"), b: writes("b/1"), "a look at a": bad, rest: writes("a/2") }, TWO);
    const { why } = team.board?.state.cards[0] ?? {};
    expect(why).toContain("another agent has read it");
    expect(Buffer.byteLength(why ?? "")).toBeLessThan(30_000);
  });

  it("is not read at all when a check says no", async () => {
    const acts = { a: writes("α.txt", "χαλασμένο"), b: writes("b/1"), rest: writes("b/2") };
    await go(acts, [card("a", ["α.txt"], { by: "codex" }), card("b", ["b"])]);
    expect(team.titles()).not.toContain("a look at a");
    expect(site.accepted("α.txt")).toContain("ένα");
  });

  it("is not read a second time by whoever goes on after a crash", async () => {
    let looks = 0;
    const look: Act = (errand, at, signal) => {
      looks += 1;
      return good(errand, at, signal);
    };
    const acts = { a: writes("a/1"), b: writes("b/1"), "a look at a": look };
    const seen = team.store.append.bind(team.store);
    team.store.append = async (event) => {
      const { change } = event.payload as { change?: string };
      if (change === "accept" && looks === 1) throw new Error("the program is gone");
      return seen(event);
    };
    await expect(go(acts, TWO)).rejects.toThrow("the program is gone");
    team.takeOver();
    const { receipt } = await go(acts, null);
    expect([receipt.terminal_state, looks]).toEqual(["succeeded", 1]);
  });
});

describe("what an external worker is told", () => {
  it("is its part without the board, which it does not have", async () => {
    await go({ a: writes("a/1"), b: writes("b/1"), "a look at a": good }, TWO);
    const told = (id: string) => team.errands.find(({ title }) => title.startsWith(`${id}:`));
    expect(told("a")).toMatchObject({ by: "claude", tools: [] });
    expect(told("a")?.goal).toContain("- b: Μέρος b");
    expect(told("a")?.goal).not.toContain("tool board");
    expect(told("b")?.goal).toContain("tool board");
    expect(told("b")?.tools).toHaveLength(1);
  });
});

describe("who gives a part to an external worker", () => {
  it("is never a model: the word is dropped from its split", async () => {
    const parts = [{ id: "a", goal: "α", scope: ["a"], by: "claude" }];
    const [found] = await cardsOf(parts, team.contract);
    expect(found).not.toHaveProperty("by");
  });

  it("and nobody else gets it: every other errand goes to our own agents", async () => {
    const seen: string[] = [];
    const named = (name: string) => ({
      ...team.hands({}),
      work: async () => {
        seen.push(name);
        return done();
      },
      goOn: async () => {
        seen.push(`${name} goes on`);
        return null;
      },
    });
    const hands = new MixedHands(named("own"), named("outside"));
    const errand = {
      run_id: "r",
      role: "worker" as const,
      title: "a",
      goal: "α",
      scope: ["a"],
      done: [],
    };
    const given = { ...errand, folder: "/f", session_id: null, tools: [] } as const;
    const listening = { began: async () => undefined, answered: () => undefined };
    const { signal } = team.stop;
    await hands.work(given, listening, signal);
    await hands.work({ ...given, by: "codex" }, listening, signal);
    await hands.goOn({ ...given, by: "codex" }, listening, signal);
    expect(seen).toEqual(["own", "outside", "outside goes on"]);
  });
});
