/** Several workers on one task: parts at the same time, work that is refused, crashes at every step, and ends (plan §8.3, H4). */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { BEGIN, END, TaskOver } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bash } from "../../cli/test/support/workshop.ts";
import { killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import {
  answers,
  away,
  card,
  git,
  held,
  put,
  ran,
  read,
  Site,
  STAGE,
  spends,
  stuck,
  wrote,
} from "./support/site.ts";

let site: Site;
beforeEach(async () => {
  site = await Site.open();
});
afterEach(async () => {
  await closeReplays();
  await site.close();
});

const there = (name: string) => `test -f ${name}`;

/**
 * An agent beside whom somebody else changes files while it answers. When the last look at git is older than a second then, as on a busy
 * computer, the model hears of them and is asked once more.
 */
const heardOf = () => [held(answers()), answers()];

describe("parts of a task", () => {
  it("are worked on at the same time, four at most, and come together", async () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    await site.cards(...names.map((name) => card(name, [`μέρη/${name}`])));
    // Nobody comes to its end before four agents have done their work.
    const four = Promise.withResolvers<void>();
    let waiting = 0;
    site.hold = async () => {
      waiting += 1;
      if (waiting === 4) four.resolve();
      await four.promise;
    };
    const plays = names.map((name) => {
      const [first = {}] = wrote({ [`μέρη/${name}/αρχείο.txt`]: name });
      return [name, [[first, held(answers())]]] as const;
    });
    await (await site.crew(Object.fromEntries(plays), [], 99)).work();
    expect(await site.most()).toBe(4);
    for (const name of names) expect(site.accepted(`μέρη/${name}/αρχείο.txt`)).toBe(name);
    expect(new Set(Object.values(site.states()))).toEqual(new Set(["accepted"]));
    // Nothing is left but the stage, and the folder of the person was never touched.
    expect(site.left()).toEqual({ folders: ["έργο", "whole"], branches: ["main", STAGE].sort() });
    expect(git(site.project, "status", "--porcelain")).toBe("");
    expect(git(site.project, "rev-parse", "main").trim()).toBe(site.base);
  });

  it("begin when the first worker has its first answer, and not before", async () => {
    await site.cards(card("a", ["a"]), card("b", ["b"]));
    const seen: string[] = [];
    let isFirst = true;
    site.hold = async () => {
      if (!isFirst) return;
      isFirst = false;
      await new Promise((next) => setTimeout(next, 200));
      seen.push(`a alone: ${site.states().b}, ${(await site.runs()).length} run`);
    };
    const crew = await site.crew({ a: [[held(answers())]], b: [[answers()]] });
    const work = crew.work();
    await site.board.until(
      (now) => (now.cards[1]?.state === "waiting" ? null : 1),
      site.stop.signal,
    );
    seen.push("b has begun");
    await work;
    expect(seen).toEqual(["a alone: waiting, 1 run", "b has begun"]);
  });

  it("do not wait for a first answer that never comes", async () => {
    await site.cards(card("a", ["a"]), card("b", ["b"]));
    await (await site.crew({ a: [away(), away()], b: [[answers()]] })).work();
    expect(site.states()).toEqual({ a: "given_up", b: "accepted" });
    expect(site.state("a").why).toBe("provider_overloaded");
  });

  it("that want the same file are worked on one after the other, in every spelling of it", async () => {
    await site.cards(card("a", ["Μέρη/Α.txt"]), card("b", ["μέρη/α.TXT"]), card("c", ["μέρη"]));
    // Each one names the file as its own part does.
    const append = (letter: string, name: string) => [ran(`printf '${letter}\\n' >> ${name}`)];
    put(site.stage.folder, "Μέρη/Α.txt", "");
    await site.stage.takeAll({ card: "x", run_id: "y", title: "an empty file" });
    await (
      await site.crew({
        a: append("a", "Μέρη/Α.txt"),
        b: append("b", "μέρη/α.TXT"),
        c: append("c", "μέρη/α.txt"),
      })
    ).work();
    expect(await site.most()).toBe(1);
    expect(site.states()).toEqual({ a: "accepted", b: "accepted", c: "accepted" });
    expect(site.accepted("Μέρη/Α.txt")).toBe("a\nb\nc\n");
  });

  it("build on what is accepted, and read what its worker has said", async () => {
    await site.cards(card("b", ["b"], { after: ["a"] }), card("a", ["a"]));
    await (
      await site.crew({
        a: [wrote({ "a/x.txt": "από το α" })],
        b: [[bash("cat a/x.txt"), answers()]],
      })
    ).work();
    const asked = site.requests.at(-1)?.request;
    expect(asked?.messages.map((message) => message.text).join("\n")).toContain("από το α");
    const [, second] = await site.goals();
    expect(second).toContain("Your part is b:\nΚάνε το b");
    expect(second).toContain("> Όλη η δουλειά");
    expect(second).toContain("> Έγραψα το a/x.txt.");
    expect(asked?.tools.map(({ name }) => name)).toContain("board");
  });
});

describe("work that is not taken", () => {
  it("goes to another worker with the reason and the work, and the accepted parts stay", async () => {
    await site.cards(card("a", ["a"]), card("b", ["b"], { done: [there("b/2")] }));
    const second = [bash("cat b/1"), ...wrote({ "b/2": "b" })];
    const crew = await site.crew({
      a: [wrote({ "a/1": "a" })],
      b: [wrote({ "b/1": "το πρώτο" }), second],
    });
    await crew.work();
    expect(site.states()).toEqual({ a: "accepted", b: "accepted" });
    expect(site.state("b").failures).toBe(1);
    // The second worker has read the file of the first one in its own copy.
    const heard = site.requests.flatMap(({ request }) => request.messages);
    expect(heard.some(({ role, text }) => role === "tool" && text.includes("το πρώτο"))).toBe(true);
    expect(site.accepted("a/1")).toBe("a");
    expect([site.accepted("b/1"), site.accepted("b/2")]).toEqual(["το πρώτο", "b"]);
    const again = (await site.goals()).at(-1);
    expect(again).toContain("> a check has failed");
    expect(again).toContain("That work is in your copy as open changes");
    expect(site.left().branches).toEqual(["main", STAGE]);
  });

  it("is given up after the second failure, with its work on a branch, and nothing of it in the whole", async () => {
    await site.cards(
      card("a", ["a"], { done: [there("never")] }),
      card("b", ["b"]),
      card("c", ["c"], { after: ["a"] }),
      card("d", ["A"]),
    );
    const twice = [wrote({ "a/1": "a" }), [answers()]];
    // The sandbox lets no command of a worker write beside its part. Somebody else can do it, for example an editor.
    let tries = 0;
    site.hold = async () => {
      tries += 1;
      put(site.stage.placeFor("d", tries).folder, "d/1", "d");
    };
    const beside = [heardOf(), heardOf()];
    await (await site.crew({ a: twice, b: [wrote({ "b/1": "b" })], d: beside })).work();
    // What builds on it never begins. What only shares its place does.
    expect(site.states()).toEqual({ a: "given_up", b: "accepted", c: "waiting", d: "given_up" });
    expect([...(await site.parts())].sort()).toEqual([..."aabdd"]);
    expect([site.accepted("a/1"), site.accepted("b/1")]).toEqual([null, "b"]);
    const branch = site.state("a").owner?.branch ?? "";
    expect(git(site.project, "show", `${branch}:a/1`)).toBe("a");
    expect(site.state("d").why).toContain("changed what is not its own: d/1");
    expect(site.accepted("d/1")).toBeNull();
  });

  it("is also what a worker leaves that has failed itself", async () => {
    await site.cards(card("a", ["a"]));
    const half = [...wrote({ "a/half": "μισό" }).slice(0, 1), ...stuck()];
    await (await site.crew({ a: [half, [answers()]] })).work();
    const [first] = await site.runs();
    expect(first).toMatchObject({ state: "failed", state_reason: "repeated_failure" });
    expect(site.accepted("a/half")).toBe("μισό");
  });

  it("names the files in which two parts do not fit", async () => {
    // Nobody shares a place here. The file was changed in the stage by somebody else meanwhile.
    await site.cards(card("a", ["."]));
    const change = (words: string) => `printf '${words}\\nδύο\\nτρία\\n' > α.txt`;
    let isFirst = true;
    site.hold = async () => {
      if (!isFirst) return;
      isFirst = false;
      put(site.stage.folder, "α.txt", "ΕΝΑ\nδύο\nτρία\n");
      await site.stage.takeAll({ card: "x", run_id: "y", title: "z" });
    };
    const first = [bash(change("uno")), held(answers())];
    await (await site.crew({ a: [first, ran(change("ΕΝΑ!"))] })).work();
    const [, second] = await site.goals();
    expect(second).toContain("> it does not fit to what the others have changed in α.txt");
    expect(second).toContain("That work does not fit any more");
    expect(site.accepted("α.txt")).toBe("ΕΝΑ!\nδύο\nτρία\n");
  });

  it("is judged with everything that was accepted before", async () => {
    // Each part passes by itself. The check of the whole task fails as soon as both of them are there.
    const whole = ["! { test -f a/1 && test -f b/1; }"];
    await site.cards(card("a", ["a"]), card("b", ["b"]));
    const [one, two] = [wrote({ "a/1": "a" }), wrote({ "b/1": "b" })];
    await (await site.crew({ a: [one, [answers()]], b: [two, [answers()]] }, whole)).work();
    expect(Object.values(site.states()).sort()).toEqual(["accepted", "given_up"]);
    expect([site.accepted("a/1"), site.accepted("b/1")].filter((it) => it !== null)).toHaveLength(
      1,
    );
    expect((await site.goals()).at(-1)).toContain("passed before this part came, and with it");
  });

  it("can be no work at all: then the checks say whether the part is done", async () => {
    const [is, never] = [{ done: [there("α.txt")] }, { done: [there("b/1")] }];
    await site.cards(card("a", ["a"], is), card("b", ["b"], never));
    await (await site.crew({ a: [[answers()]], b: [[answers()], [answers()]] })).work();
    expect(site.states()).toEqual({ a: "accepted", b: "given_up" });
    expect(site.state("a").commit).toBeNull();
  });

  it("that has an end nobody knows is left alone", async () => {
    await site.cards(card("a", ["a"]), card("b", ["a/x"]));
    // Its program dies in the middle of a command. Nobody can say how much of that command was done.
    const writes = wrote({ "a/1": "a" }).slice(0, 1);
    await site.says({ a: [[...writes, bash("sleep 60 > a/2"), answers()]] });
    const { folder } = site.stage.placeFor("a", 1);
    await site.killed(null, () => existsSync(join(folder, "a/2")));
    await site.again();
    await (await site.crew({ b: [wrote({ "a/x": "b" })] })).work();
    expect(site.states()).toEqual({ a: "uncertain", b: "accepted" });
    const runs = await site.runs();
    expect(runs).toHaveLength(2);
    expect(runs[0]?.receipt).toMatchObject({ state_reason: "effect_unknown" });
    expect(read(site.state("a").owner?.folder ?? "", "a/1")).toBe("a");
  });
});

it("a part with more files than one line of the record can name comes into the whole like any other", async () => {
  await site.cards(card("a", ["a"]));
  const names = Array.from({ length: 1_500 }, (_, at) => `a/ένα αρχείο με μακρύ όνομα ${at}.txt`);
  // A program that the agent has started would make them. It is no matter for this test who writes them.
  site.hold = async () => {
    for (const [at, name] of names.entries()) {
      put(site.placeFor("a", 1).folder, name, "x");
      // This process also gives the sign of life of the run, so it may not be busy for seconds.
      if (at % 50 === 0) await setImmediate();
    }
  };
  await (await site.crew({ a: [heardOf()] })).work();
  expect(site.state("a")).toMatchObject({ state: "accepted", why: null });
  const there = git(site.project, "ls-tree", "-r", "-z", "--name-only", STAGE, "--", "a");
  expect(there.split("\0").filter((name) => name !== "")).toHaveLength(names.length);
});

describe("the end of the whole task", () => {
  /** Writes a file, and then waits for an answer that never comes. */
  const waits = (name: string) => [
    ...wrote({ [`${name}/open`]: name }).slice(0, 1),
    held(answers()),
  ];
  const forever = () => new Promise<void>(() => undefined);
  /** Both agents have written their file and wait. */
  const bothWait = async (...names: string[]) => {
    for (const name of names) {
      const file = join(site.stage.placeFor(name, 1).folder, name, "open");
      while (!existsSync(file)) await new Promise((next) => setTimeout(next, 20));
    }
  };

  it("stops every worker when a common limit is reached, and nobody begins any more", async () => {
    await site.close();
    site = await Site.open({ contract: { caps: { max_tokens: 200_000 } } });
    await site.cards(card("b", ["b"]), card("a", ["a"]), card("c", ["a"]));
    site.hold = forever;
    // The agents share what the task may use. One of them uses up all of it.
    const greedy = [spends(bash("true"), 200_000), answers()];
    const crew = await site.crew({ a: [greedy], b: [waits("b")] });
    const work = expect(crew.work()).rejects.toMatchObject({
      ...{ terminal: "budget_exhausted", reason: "token_limit" },
    });
    await work;
    expect(await site.runs()).toHaveLength(2);
    // The work of the one that was stopped is a commit of its branch, for whoever goes on.
    expect(git(site.project, "show", `${STAGE}-b-1:b/open`)).toBe("b");
  });

  it("stops every worker when a person cancels", async () => {
    await site.cards(card("b", ["b"]), card("a", ["a"]));
    site.hold = forever;
    const work = (await site.crew({ a: [waits("a")], b: [waits("b")] })).work();
    const cancelled = expect(work).rejects.toMatchObject({ reason: "user_cancelled" });
    await bothWait("a", "b");
    site.stop.abort(new TaskOver("cancelled", "user_cancelled"));
    await cancelled;
    expect(site.states()).toEqual({ a: "working", b: "working" });
    expect((await site.runs()).map(({ state }) => state)).toEqual(["cancelled", "cancelled"]);
  });

  it("stops every worker when the program itself is broken, and says why", async () => {
    await site.cards(card("b", ["b"]), card("a", ["a"]));
    site.hold = forever;
    const work = (await site.crew({ a: [waits("a")], b: [waits("b")] })).work();
    const broken = expect(work).rejects.toMatchObject({
      code: expect.stringMatching(/^ERR_(KERNEL_NOT_RUNNING|CONNECTION_LOST)$/),
    });
    await bothWait("a", "b");
    await killKernel(site.shop.at.kernel);
    await broken;
  });
});

describe("a crash", () => {
  /** The same work, whether it is done once or somebody goes on with it. */
  const does = (id: string) => wrote({ [`${id}/1`]: id });
  const plays = { a: [does("a"), does("a")], b: [does("b"), does("b")] };
  /** What the board has written last when the program is gone. */
  const moments = ["take", "begin", "hand_in", "accept"] as const;

  for (const moment of moments)
    it(`right before the board could write "${moment}" loses nothing and does nothing twice`, async () => {
      await site.cards(card("a", ["a"]), card("b", ["b"]));
      await site.says(plays);
      await site.killed({ change: moment, card: "b" });
      await site.again();
      await (await site.crew(plays)).work();
      expect(site.states()).toEqual({ a: "accepted", b: "accepted" });
      expect([site.accepted("a/1"), site.accepted("b/1")]).toEqual(["a", "b"]);
      const log = git(site.project, "log", "--format=%s", `${site.base}..${STAGE}`);
      expect(log.trim().split("\n").sort()).toEqual(["Μέρος a", "Μέρος b"]);
      expect(site.left()).toEqual({ folders: ["έργο", "whole"], branches: ["main", STAGE] });
      // A worker that was there is not replaced: somebody goes on with its run.
      expect(await site.runs()).toHaveLength(2);
    });

  it("right after a part was accepted leaves no copy and no branch of it", async () => {
    await site.cards(card("a", ["a"]), card("b", ["b"]));
    await site.says(plays);
    await site.killed({ change: "accept", card: "a", isWritten: true });
    expect(site.left().folders).toContain("whole-a-1");
    await site.again();
    await (await site.crew(plays)).work();
    expect(site.states()).toEqual({ a: "accepted", b: "accepted" });
    expect(site.left()).toEqual({ folders: ["έργο", "whole"], branches: ["main", STAGE] });
  });

  it("right after the record has a join finds the folder as it was, and the record says what would have come", async () => {
    await site.cards(card("a", ["a"]));
    await site.says(plays);
    await site.killed({ change: BEGIN, isWritten: true });
    const files = (await site.events()).flatMap(({ payload }) =>
      payload.phase === BEGIN ? [payload.files] : [],
    );
    const after_sha256 = createHash("sha256").update("a").digest("hex");
    expect(files).toEqual([[{ path: "a/1", before: null, after_sha256 }]]);
    expect(existsSync(join(site.folder, "a/1"))).toBe(false);
    await site.again();
    await (await site.crew(plays)).work();
    expect(site.accepted("a/1")).toBe("a");
    expect(await site.runs()).toHaveLength(1);
  });

  it("right before the record could say that a join is over does it not twice", async () => {
    await site.cards(card("a", ["a"]));
    await site.says(plays);
    await site.killed({ change: END });
    // The part is in the folder, and the board does not know it yet.
    expect(existsSync(join(site.folder, "a/1"))).toBe(true);
    expect((await site.recorded()).cards.map(({ state }) => state)).toEqual(["handed_in"]);
    await site.again();
    await (await site.crew(plays)).work();
    expect(site.states()).toEqual({ a: "accepted" });
    const log = git(site.project, "log", "--format=%s", `${site.base}..${STAGE}`);
    expect(log.trim()).toBe("Μέρος a");
    expect(await site.runs()).toHaveLength(1);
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
    await site.again();
    await (await site.crew(plays)).work();
    expect(site.state("a")).toMatchObject({ state: "accepted", failures: 0 });
    expect(site.accepted("a/1")).toBe("a");
    expect(site.accepted("a/open")).toBeNull();
  });

  it("while a worker was at work lets another one go on in the same copy", async () => {
    await site.cards(card("a", ["a"]));
    const { folder } = site.stage.placeFor("a", 1);
    await site.says({ a: [[...wrote({ "a/half": "μισό" }).slice(0, 1), held(answers())]] });
    site.hold = () => new Promise(() => undefined);
    // It has its first file and waits for the model when its program is gone.
    await site.killed(null, () => existsSync(join(folder, "a/half")) && site.requests.length === 2);
    const [lost] = await site.runs();
    await site.again();
    await (await site.crew({ a: [does("a")] })).work();
    const runs = await site.runs();
    expect(runs.map(({ run_id }) => run_id)).toEqual([lost?.run_id]);
    expect(runs[0]?.lease_epoch).toBeGreaterThan(lost?.lease_epoch ?? 0);
    expect([site.accepted("a/half"), site.accepted("a/1")]).toEqual(["μισό", "a"]);
  });
});

it("a part that comes later is worked on too, until nobody has more", async () => {
  const more = new AbortController();
  const crew = await site.crew({ a: [wrote({ "a/1": "a" })], b: [wrote({ "b/1": "b" })] });
  const work = crew.work(more.signal);
  for (const id of ["a", "b"]) {
    await site.cards(card(id, [id]));
    await site.board.until(
      (now) => (now.cards.at(-1)?.state === "accepted" ? 1 : null),
      AbortSignal.timeout(60_000),
    );
  }
  more.abort();
  await work;
  expect([site.accepted("a/1"), site.accepted("b/1")]).toEqual(["a", "b"]);
});
