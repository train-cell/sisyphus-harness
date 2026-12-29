/** A name of the person for a conversation: `sessions name`, `/name`, `--session NAME`, `/session`. Real program, kernel and runs. */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Conversations } from "../src/show/standing.ts";
import { headLine } from "../src/tui/strip.ts";
import { themeOf } from "../src/tui/theme.ts";
import { bash, Workshop } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

/** Those of the test before are older. */
const listed = async () =>
  ((await shop.cli(["sessions", "--json", "--limit", "2"])).json() as Conversations).sessions;
/** Two conversations in a new project, the newest first. */
async function two(): Promise<[string, string]> {
  await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
  await shop.cli(["run", "Πρώτο;"]);
  await shop.cli(["run", "Δεύτερο;"]);
  const [second, first] = await listed();
  return [second?.session_id ?? "", first?.session_id ?? ""];
}
const name = (...words: string[]) => shop.cli(["sessions", "name", ...words]);
const folder = () => join(shop.at.home, "config", "names");

describe("the name of a conversation", () => {
  it("stands in the list, and `--session` finds the conversation by it", async () => {
    const [second, first] = await two();
    const said = await name(first, "Άδεια", "Ιουνίου");
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("Άδεια Ιουνίου");
    expect((await listed()).map((one) => [one.session_id, one.name])).toEqual([
      [second, null],
      [first, "Άδεια Ιουνίου"],
    ]);
    expect((await shop.cli(["sessions"])).out).toMatch(/Άδεια Ιουνίου: Πρώτο;/u);
    expect((await shop.cli(["sessions", "export", "Άδεια Ιουνίου"])).out).toContain("Πρώτο;");
    await shop.modelSays([says(text("Τρία."))]);
    // As somebody types it: other case, and the letters taken apart as macOS writes them in names of files.
    const typed = "άδεια ιουνίου".normalize("NFD");
    const ran = await shop.cli(["run", "--session", typed, "Και τρίτο;", "--json"]);
    expect(ran.exit, ran.err).toBe(0);
    const { runs } = await shop.at.system.call("run.list", { session_id: first, limit: 9 });
    expect(runs.map(({ goal }) => goal)).toEqual(["Και τρίτο;", "Πρώτο;"]);
    // Only this user can read it: a name may say what the work is about.
    const [file = ""] = readdirSync(folder());
    expect(statSync(join(folder(), file)).mode & 0o777).toBe(0o600);
  });

  it("belongs to one conversation, is changed by a new one and taken away", async () => {
    const [second, first] = await two();
    await name(first, "Τιμολόγια");
    const taken = await name(second, "τιμολόγια");
    expect(taken.exit).toBe(2);
    expect(taken.err).toContain(first.slice(0, 20));
    expect((await name("Τιμολόγια", "Τιμολόγια 2026")).exit).toBe(0);
    expect((await listed()).map((one) => one.name)).toEqual([null, "Τιμολόγια 2026"]);
    // Greek capitals have no accents. Its own name in another case is no name of another conversation.
    expect((await name("Τιμολόγια 2026", "ΤΙΜΟΛΟΓΙΑ 2026")).exit).toBe(0);
    expect((await name("last", "Τιμολόγια 2026")).exit).toBe(2);
    expect((await name(first, "Τιμολόγια 2026")).exit).toBe(0);
    expect((await name("last", "Η νέα")).exit).toBe(0);
    expect((await name("Η νέα", "--remove")).exit).toBe(0);
    expect((await listed()).map((one) => one.name)).toEqual([null, "Τιμολόγια 2026"]);
    await name("Τιμολόγια 2026", "--remove");
    // What is not there needs no second word.
    expect((await name(first, "--remove")).exit).toBe(0);
  });

  it("is refused when nobody could read it, or when it looks like something else", async () => {
    const [, first] = await two();
    for (const [words, why] of [
      [["last"], /last/],
      [["session-abc"], /session-/],
      [["\u202e\u200b"], /name/],
      [["α".repeat(61)], /60/],
      [[], /--remove/],
      [["x", "--remove"], /--remove/],
    ] as const) {
      const said = await name(first, ...words);
      expect([words, said.exit]).toEqual([words, 2]);
      expect(said.err).toMatch(why);
    }
    // What nobody sees is not kept, so two names that look the same are the same.
    await name(first, "Αγ\u200bορές\u202e", "\n", "τώρα");
    expect((await listed()).find((one) => one.session_id === first)?.name).toBe("Αγορές τώρα");
    const none = await name("δεν υπάρχει", "x");
    expect(none.exit).toBe(2);
    expect(none.err).toContain("δεν υπάρχει");
    await name(first, "--remove");
  });

  it("a damaged or foreign file there takes no list away", async () => {
    const [second, first] = await two();
    await name(first, "Καλό");
    mkdirSync(join(folder(), "session-folder"), { recursive: true });
    writeFileSync(join(folder(), ".DS_Store"), "Δικό μου");
    writeFileSync(join(folder(), second), `${"\u001b[31m"}${"x".repeat(5_000)}`);
    const found = await listed();
    expect(found.map((one) => one.name)).toEqual([null, "Καλό"]);
    expect(readFileSync(join(folder(), second), "utf8")).toHaveLength(5_005);
    writeFileSync(join(folder(), second), `${" ".repeat(5_000)}Πολλά κενά`);
    expect((await listed())[0]?.name).toBeNull();
    // A file that is no conversation has taken no name.
    expect((await name(second, "Δικό μου")).exit).toBe(0);
    // A new name takes the place of what nobody can use.
    expect((await name(second, "Και αυτό")).exit).toBe(0);
    expect((await listed())[0]?.name).toBe("Και αυτό");
  });
});

describe("in the interface", () => {
  const fresh = async (): Promise<Opened> => {
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    return one;
  };
  const ended = (one: Opened, count: number) =>
    until(() => one.desk.task === null && one.of("receipt").length === count);

  it("`/name` gives the conversation its name, and the head line shows it", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const one = await fresh();
    await one.desk.submit("/name Πρώτη δουλειά");
    // There is nothing yet that could have it.
    expect(one.lines.at(-1)).toMatch(/task|conversation/);
    await one.desk.submit("Πες ένα");
    await ended(one, 1);
    await one.desk.submit("/name Πρώτη δουλειά");
    expect(one.desk.place?.name).toBe("Πρώτη δουλειά");
    const place = one.desk.place;
    if (place === null) throw new Error("no place");
    expect(headLine(place, themeOf({ width: 100, colors: "none" }))).toMatch(/^Πρώτη δουλειά · /u);
    await one.desk.submit("/name");
    expect(one.lines.at(-1)).toContain("Πρώτη δουλειά");
    await one.desk.submit("/name --remove");
    expect(one.desk.place?.name).toBeNull();
  });

  it("`/session` goes to another conversation by its name or its ID, and never away from a task at work", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο.")), says(text("Τρία."))]);
    const one = await fresh();
    await one.desk.submit("Πες ένα");
    await ended(one, 1);
    const first = one.desk.sessionId ?? "";
    await one.desk.submit("/name Η πρώτη");
    await one.desk.submit("/new");
    expect(one.desk.place?.name).toBeNull();
    await one.desk.submit("Πες δύο");
    await ended(one, 1);
    const second = one.desk.sessionId ?? "";
    await one.desk.submit("/session η πρώτη");
    expect(one.desk.sessionId).toBe(first);
    expect(one.desk.place?.name).toBe("Η πρώτη");
    expect(one.lines.join("\n")).toContain("Πες ένα");
    expect(one.lines.join("\n")).not.toContain("Πες δύο");
    await one.desk.submit("Πες τρία");
    await ended(one, 2);
    const { runs } = await shop.at.system.call("run.list", { session_id: first, limit: 9 });
    expect(runs.map(({ goal }) => goal)).toEqual(["Πες τρία", "Πες ένα"]);
    await one.desk.submit(`/session ${second.slice(0, 20)}`);
    expect(one.desk.sessionId).toBe(second);
    await shop.modelSays([bash("touch x")]);
    const task = one.desk.submit("Φτιάξε το x");
    await one.asks();
    await one.desk.submit("/session η πρώτη");
    expect([one.desk.sessionId, one.lines.at(-1)]).toEqual([
      second,
      expect.stringContaining("/stop"),
    ]);
    await one.desk.submit("/stop");
    await task;
    await one.desk.submit("/session δεν υπάρχει");
    expect(one.lines.at(-1)).toContain("δεν υπάρχει");
    expect(one.desk.sessionId).toBe(second);
  });
});
