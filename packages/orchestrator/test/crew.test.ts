/** Several workers on one task: parts at the same time, work that is refused, crashes at every step, and ends (plan §8.3, H4). */
import { join } from "node:path";
import { TaskOver } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Judge } from "../src/crew/hands.ts";
import { card, done, failed, git, over, type Play, put, read, Site } from "./support/site.ts";

let site: Site;
beforeEach(async () => {
  site = await Site.open();
});
afterEach(() => site.close());

const writes =
  (name: string, text: string): Play =>
  ({ folder }) => {
    put(folder, name, text);
    return done(`Έγραψα το ${name}.`);
  };
/** Passes when each file named by a check is in the stage. */
const filesAreThere: Judge = async (names) => {
  const missing = names.filter((name) => !site.has(name));
  return missing.length === 0 ? null : `δεν υπάρχει: ${missing.join(", ")}`;
};

describe("parts of a task", () => {
  it("are worked on at the same time, four at most, and come together", async () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    await site.cards(...names.map((name) => card(name, [`μέρη/${name}`])));
    const all = Promise.withResolvers<void>();
    let inside = 0;
    const play: Play = async (errand, _at, { answered }) => {
      answered();
      inside += 1;
      if (inside === 4) all.resolve();
      await all.promise;
      const [name = ""] = errand.title.split(":");
      return writes(`μέρη/${name}/αρχείο.txt`, name)(errand, 1, {} as never);
    };
    await site.crew(Object.fromEntries(names.map((name) => [name, play])), undefined, 99).work();
    expect(site.most).toBe(4);
    for (const name of names) expect(site.accepted(`μέρη/${name}/αρχείο.txt`)).toBe(name);
    expect(new Set(Object.values(site.states()))).toEqual(new Set(["accepted"]));
    // Nothing is left but the stage, and the folder of the person was never touched.
    expect(site.left()).toEqual({ folders: ["έργο", "whole"], branches: ["b/whole", "main"] });
    expect(git(site.project, "status", "--porcelain")).toBe("");
    expect(git(site.project, "rev-parse", "main").trim()).toBe(site.base);
  });

  it("begin when the first worker has its first answer, and not before", async () => {
    await site.cards(card("a", ["a"]), card("b", ["b"]));
    const seen: string[] = [];
    await site
      .crew({
        a: async (_errand, _at, { answered }) => {
          await new Promise((next) => setTimeout(next, 50));
          seen.push(`a alone: ${site.states().b}`);
          answered();
          await site.board.until(
            (now) => (now.cards[1]?.state === "waiting" ? null : 1),
            site.stop.signal,
          );
          seen.push("b has begun");
          return done();
        },
      })
      .work();
    expect(seen).toEqual(["a alone: waiting", "b has begun"]);
  });

  it("do not wait for a first answer that never comes", async () => {
    await site.cards(card("a", ["a"]), card("b", ["b"]));
    await site.crew({ a: () => failed("the provider is down") }).work();
    expect(site.states()).toEqual({ a: "given_up", b: "accepted" });
  });

  it("that want the same file are worked on one after the other, in every spelling of it", async () => {
    await site.cards(card("a", ["Μέρη/Α.txt"]), card("b", ["μέρη/α.TXT"]), card("c", ["μέρη"]));
    const append = (text: string): Play => {
      return ({ folder }) => {
        const before = site.accepted("Μέρη/Α.txt") ?? "";
        put(folder, "Μέρη/Α.txt", before + text);
        return done();
      };
    };
    await site.crew({ a: append("a\n"), b: append("b\n"), c: append("c\n") }).work();
    expect(site.most).toBe(1);
    expect(site.accepted("Μέρη/Α.txt")).toBe("a\nb\nc\n");
  });

  it("build on what is accepted, and read what its worker has said", async () => {
    await site.cards(card("b", ["b"], { after: ["a"] }), card("a", ["a"]));
    let found = "";
    await site
      .crew({
        a: writes("a/x.txt", "από το α"),
        b: ({ folder }) => {
          found = read(folder, "a/x.txt");
          return done();
        },
      })
      .work();
    expect(found).toBe("από το α");
    const [, second] = site.errands;
    expect(second?.goal).toContain("Your part is b:\nΚάνε το b");
    expect(second?.goal).toContain("> Όλη η δουλειά");
    expect(second?.goal).toContain("> Έγραψα το a/x.txt.");
    expect(second?.tools.map(({ name }) => name)).toEqual(["board"]);
  });
});

describe("work that is not taken", () => {
  it("goes to another worker with the reason and the work, and the accepted parts stay", async () => {
    await site.cards(card("a", ["a"]), card("b", ["b"], { done: ["b/2"] }));
    let found = "";
    await site
      .crew(
        {
          a: writes("a/1", "a"),
          b: ({ folder }, at) => {
            if (at === 2) found = read(folder, "b/1");
            put(folder, `b/${at}`, "b");
            return done();
          },
        },
        filesAreThere,
      )
      .work();
    expect(site.states()).toEqual({ a: "accepted", b: "accepted" });
    expect(site.state("b").failures).toBe(1);
    expect(found).toBe("b");
    expect(site.accepted("a/1")).toBe("a");
    expect([site.accepted("b/1"), site.accepted("b/2")]).toEqual(["b", "b"]);
    const again = site.errands.at(-1)?.goal;
    expect(again).toContain("> δεν υπάρχει: b/2");
    expect(again).toContain("That work is in your copy as open changes");
    expect(site.left().branches).toEqual(["b/whole", "main"]);
  });

  it("is given up after the second failure, with its work on a branch, and nothing of it in the whole", async () => {
    await site.cards(
      card("a", ["a"], { done: ["never"] }),
      card("b", ["b"]),
      card("c", ["c"], { after: ["a"] }),
      card("d", ["A"]),
    );
    await site
      .crew({ a: writes("a/1", "a"), b: writes("b/1", "b"), d: writes("d/1", "d") }, filesAreThere)
      .work();
    // What builds on it never begins. What only shares its place does.
    expect(site.states()).toEqual({ a: "given_up", b: "accepted", c: "waiting", d: "given_up" });
    expect(site.errands.map(({ title }) => title.charAt(0)).sort()).toEqual([..."aabdd"]);
    expect([site.accepted("a/1"), site.accepted("b/1")]).toEqual([null, "b"]);
    const branch = site.state("a").owner?.branch ?? "";
    expect(git(site.project, "show", `${branch}:a/1`)).toBe("a");
    expect(site.state("d").why).toContain("changed what is not its own: d/1");
  });

  it("is also what a worker leaves that has failed itself", async () => {
    await site.cards(card("a", ["a"]));
    await site
      .crew({
        a: ({ folder }, at) => {
          if (at === 2) return done();
          put(folder, "a/half", "μισό");
          return failed("turn_limit");
        },
      })
      .work();
    expect(site.accepted("a/half")).toBe("μισό");
  });

  it("names the files in which two parts do not fit", async () => {
    // Nobody shares a place here. The file was changed in the stage by somebody else meanwhile.
    await site.cards(card("a", ["."]));
    await site
      .crew({
        a: async ({ folder }, at) => {
          put(folder, "α.txt", at === 1 ? "uno\nδύο\nτρία\n" : "ΕΝΑ!\nδύο\nτρία\n");
          if (at > 1) return done();
          put(site.stage.folder, "α.txt", "ΕΝΑ\nδύο\nτρία\n");
          await site.stage.takeAll({ card: "x", run_id: "y", title: "z" });
          return done();
        },
      })
      .work();
    expect(site.errands[1]?.goal).toContain(
      "> it does not fit to what the others have changed in α.txt",
    );
    expect(site.errands[1]?.goal).toContain("That work does not fit any more");
    expect(site.accepted("α.txt")).toBe("ΕΝΑ!\nδύο\nτρία\n");
  });

  it("is judged with everything that was accepted before", async () => {
    await site.cards(card("a", ["a"]), card("b", ["b"]));
    const seen: boolean[][] = [];
    const judge: Judge = async () => {
      seen.push([site.has("a/1"), site.has("b/1")]);
      return null;
    };
    await site.crew({ a: writes("a/1", "a"), b: writes("b/1", "b") }, judge).work();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual([true, true]);
  });

  it("can be no work at all: then the checks say whether the part is done", async () => {
    await site.cards(card("a", ["a"], { done: ["α.txt"] }), card("b", ["b"], { done: ["b/1"] }));
    await site.crew({}, filesAreThere).work();
    expect(site.states()).toEqual({ a: "accepted", b: "given_up" });
    expect(site.state("a").commit).toBeNull();
  });

  it("that has an end nobody knows is left alone", async () => {
    await site.cards(card("a", ["a"]), card("b", ["a/x"]));
    const strange: Play = ({ folder }) => {
      put(folder, "a/1", "a");
      return { ...failed("effect_unknown"), outcome: "uncertain" };
    };
    await site.crew({ a: strange, b: writes("a/x", "b") }).work();
    expect(site.states()).toEqual({ a: "uncertain", b: "accepted" });
    expect(site.errands).toHaveLength(2);
    expect(read(site.state("a").owner?.folder ?? "", "a/1")).toBe("a");
  });
});

describe("the end of the whole task", () => {
  const waits: Play = async ({ folder }, _at, { signal, answered }) => {
    put(folder, "b/open", "b");
    answered();
    await new Promise((next) => {
      if (signal.aborted) next(null);
      signal.addEventListener("abort", next, { once: true });
    });
    return over("user_cancelled");
  };

  it("stops every worker when a common limit is reached, and nobody begins any more", async () => {
    await site.cards(card("b", ["b"]), card("a", ["a"]), card("c", ["a"]));
    await expect(
      site.crew({ a: () => over("token_limit"), b: waits }).work(),
    ).rejects.toMatchObject({ terminal: "budget_exhausted", reason: "token_limit" });
    expect(site.errands).toHaveLength(2);
    // The work of the one that was stopped is a commit of its branch, for whoever goes on.
    expect(git(site.project, "show", "b/whole-b-1:b/open")).toBe("b");
  });

  it("stops every worker when a person cancels", async () => {
    await site.cards(card("b", ["b"]), card("a", ["a"]));
    const work = site.crew({ a: waits, b: waits }).work();
    const cancelled = expect(work).rejects.toMatchObject({ reason: "user_cancelled" });
    await site.board.until(
      (now) => (now.cards.every(({ state }) => state === "working") ? 1 : null),
      AbortSignal.timeout(20_000),
    );
    site.stop.abort(new TaskOver("cancelled", "user_cancelled"));
    await cancelled;
    expect(site.states()).toEqual({ a: "working", b: "working" });
  });

  it("stops every worker when the program itself is broken, and says why", async () => {
    await site.cards(card("b", ["b"]), card("a", ["a"]));
    const breaks: Play = () => {
      throw new Error("the kernel is gone");
    };
    await expect(site.crew({ a: breaks, b: waits }).work()).rejects.toThrow("the kernel is gone");
  });
});

describe("a crash", () => {
  const plays = { a: writes("a/1", "a"), b: writes("b/1", "b") };
  /** What the board has written last when the program is gone. */
  const moments = ["take", "begin", "hand_in", "accept"] as const;

  for (const moment of moments)
    it(`right before the board could write "${moment}" loses nothing and does nothing twice`, async () => {
      await site.cards(card("a", ["a"]), card("b", ["b"]));
      site.isDead = ({ payload }) => payload.change === moment && payload.card === "b";
      await expect(site.crew(plays).work()).rejects.toThrow("the program is gone");
      site.again();
      await site.crew(plays).work();
      expect(site.states()).toEqual({ a: "accepted", b: "accepted" });
      expect([site.accepted("a/1"), site.accepted("b/1")]).toEqual(["a", "b"]);
      expect(
        git(site.project, "log", "--format=%s", `${site.base}..b/whole`).trim().split("\n").sort(),
      ).toEqual(["Μέρος a", "Μέρος b"]);
      expect(site.left()).toEqual({ folders: ["έργο", "whole"], branches: ["b/whole", "main"] });
    });

  it("before the kernel had the run is no failure of the part", async () => {
    await site.cards(card("a", ["a"]));
    const place = site.stage.placeFor("a", 1);
    await site.board.write({
      ...{ change: "take", card: "a", run_id: "run-never", base: site.base },
      ...place,
    });
    await site.stage.copy({ ...place, base: site.base });
    put(place.folder, "a/open", "from the try before");
    site.again();
    await site.crew(plays).work();
    expect(site.state("a")).toMatchObject({ state: "accepted", failures: 0 });
    expect(site.accepted("a/1")).toBe("a");
    expect(site.accepted("a/open")).toBeNull();
  });

  it("while a worker was at work lets another one go on in the same copy", async () => {
    await site.cards(card("a", ["a"]));
    const place = site.stage.placeFor("a", 1);
    const run_id = "run-lost";
    await site.board.write({ change: "take", card: "a", run_id, base: site.base, ...place });
    await site.stage.copy({ ...place, base: site.base });
    put(place.folder, "a/half", "μισό");
    site.leave(run_id);
    site.again();
    await site.crew(plays).work();
    expect(site.errands.map((one) => [one.run_id, one.folder])).toEqual([[run_id, place.folder]]);
    expect([site.accepted("a/half"), site.accepted("a/1")]).toEqual(["μισό", "a"]);
  });
});

describe("one line of the record has 64 KiB, and a part", () => {
  const longest = () =>
    Math.max(...site.events.map(({ payload }) => Buffer.byteLength(JSON.stringify(payload))));

  it("with a long answer in Greek and many names keeps the end of the answer", async () => {
    const names = Array.from({ length: 200 }, (_, at) => `a/${"ω".repeat(60)}-${at}`);
    const many: Play = ({ folder }) => {
      for (const name of names) put(folder, name, "");
      return done(`${"ω".repeat(30_000)}τέλος`);
    };
    await site.cards(card("a", ["a"]));
    await site.crew({ a: many }).work();
    expect(site.state("a")).toMatchObject({ state: "accepted" });
    expect(site.state("a").files).toHaveLength(200);
    expect(site.state("a").answer.endsWith("τέλος")).toBe(true);
    expect(longest()).toBeLessThan(64 * 1024);
  });

  it("with more names than that goes back, and its work stays on its branch", async () => {
    const many: Play = ({ folder }) => {
      for (let at = 0; at < 600; at += 1) put(folder, `a/${"ω".repeat(60)}-${at}`, "");
      return done();
    };
    await site.cards(card("a", ["a"]), card("b", ["b"]));
    await site.crew({ a: many, b: writes("b/1", "b") }).work();
    expect(site.states()).toEqual({ a: "given_up", b: "accepted" });
    expect(site.state("a").why).toContain("it has changed 600 files");
    expect(site.notes.join()).toContain("is on the branch");
    expect(longest()).toBeLessThan(64 * 1024);
  });
});

it("a part that comes later is worked on too, until nobody has more", async () => {
  const more = new AbortController();
  const crew = site.crew({ a: writes("a/1", "a"), b: writes("b/1", "b") });
  const work = crew.work(more.signal);
  for (const id of ["a", "b"]) {
    await site.cards(card(id, [id]));
    await site.board.until(
      (now) => (now.cards.at(-1)?.state === "accepted" ? 1 : null),
      AbortSignal.timeout(20_000),
    );
  }
  more.abort();
  await work;
  expect(site.accepted("b/1")).toBe("b");
  expect(join(site.stage.folder)).toContain("whole");
});
