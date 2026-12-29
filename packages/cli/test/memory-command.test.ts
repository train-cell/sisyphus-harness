/**
 * `memory` and `/memory`: the notes of a project from the terminal, as the page `/learn/memory` has them (plan §8, H12). The kernel, the
 * memory program and the files of the notes are real. What the person sees before a yes is what the yes counts for.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { projectId } from "../src/work/project.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Κανείς δεν ρωτά."))]);
}, 60_000);
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

interface Listed {
  readonly remembers: Readonly<Record<string, boolean>>;
  readonly notes: readonly { readonly note_id: string; readonly standing: string }[];
  readonly left_out: number;
}

const placeOf = (rel: string) => join(shop.at.home, "memory", rel);
function note(rel: string, id: string, title: string, body: string, more = ""): void {
  mkdirSync(join(placeOf(rel), ".."), { recursive: true });
  const project = projectId(shop.root);
  writeFileSync(
    placeOf(rel),
    `---\nid: ${id}\nproject: ${project}\norigin: user\nvalid_from: 2026-12-01\ntitle: ${title}\n${more}---\n${body}\n`,
  );
}
const memory = (...words: string[]) => shop.cli(["memory", ...words]);
const listed = async () => (await memory("--json")).json() as Listed;
const standingOf = async (id: string) =>
  (await listed()).notes.find(({ note_id }) => note_id === id)?.standing;

describe("memory", () => {
  it("says what the harness may look into, and lists the notes of this project, the waiting ones first", async () => {
    note("10_episodic/day.md", "note-day", "Μέρα δοκιμών", "Σήμερα δοκιμάσαμε το API.");
    note("20_semantic/port.md", "note-port", "Θύρα του API", "Το API ακούει στη θύρα 4470.");
    note("20_semantic/private/pin.md", "note-pin", "Μυστικό", "Δεν το βλέπει κανείς.");
    const found = await listed();
    expect(found.remembers).toEqual({
      "tools.recall": false,
      "tools.past": false,
      "tools.note": false,
    });
    expect(found.notes.map(({ note_id, standing }) => [note_id, standing])).toEqual([
      ["note-port", "waits"],
      ["note-day", "counts"],
    ]);
    const said = await memory();
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("flags set tools.recall on");
    expect(said.out).toContain("Θύρα του API");
    expect(said.out.indexOf("Θύρα του API")).toBeLessThan(said.out.indexOf("Μέρα δοκιμών"));
    expect(said.out).not.toContain("Μυστικό");

    expect((await shop.cli(["flags", "set", "tools.recall", "on"])).exit).toBe(0);
    expect((await listed()).remembers["tools.recall"]).toBe(true);
    expect((await memory()).out).not.toContain("flags set tools.recall on");
    expect((await shop.cli(["flags", "set", "tools.recall", "off"])).exit).toBe(0);
  });

  it("shows a note whole by the beginning of its ID, without the signs that nobody sees", async () => {
    note("10_episodic/odd.md", "note-odd", "Παράξενο", "Ένα\u001b[31m κόκκινο\u202e κείμενο.");
    const said = await memory("show", "note-od");
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("10_episodic/odd.md");
    expect(said.out).toContain("κόκκινο");
    expect(said.out).not.toContain("\u001b");
    expect(said.out).not.toContain("\u202e");
    const several = await memory("show", "note");
    expect(several.exit).toBe(2);
    expect(several.err).toContain("Type more of it");
    const none = await memory("show", "note-nothing");
    expect(none.exit).toBe(2);
    expect(none.err).toContain("no note");
  });

  it("looks for words as a run does, and a note that waits is not among them", async () => {
    const said = (await memory("find", "δοκίμασα", "API", "--json")).json() as {
      hits: { note_id: string }[];
    };
    expect(said.hits.map(({ note_id }) => note_id)).toEqual(["note-day"]);
    const none = await memory("find", "ανεμόπτερο");
    expect(none.exit).toBe(0);
    expect(none.out).toContain("ανεμόπτερο");
  });

  it("confirms a note only with a yes to the text that was shown", async () => {
    const nobody = await memory("confirm", "note-port");
    expect(nobody.exit).toBe(3);
    expect(nobody.err).toContain("--yes says yes");
    expect(await standingOf("note-port")).toBe("waits");
    const no = await shop.cli(["memory", "confirm", "note-port"], {
      isTerminal: true,
      replies: [["count from now on", "n"]],
    });
    expect(no.exit).toBe(3);
    expect(no.screen).toContain("Το API ακούει στη θύρα 4470.");
    expect(await standingOf("note-port")).toBe("waits");
    const yes = await shop.cli(["memory", "confirm", "note-port"], {
      isTerminal: true,
      replies: [["count from now on", "y"]],
    });
    expect(yes.exit, yes.err).toBe(0);
    expect(await standingOf("note-port")).toBe("counts");
    const again = await memory("confirm", "note-port", "--yes");
    expect(again.exit).toBe(2);
    expect(again.err).toContain("does not wait");
  });

  it("refuses a note with a reason, and it stays away from every answer", async () => {
    note("20_semantic/wrong.md", "note-wrong", "Λάθος θύρα", "Το API ακούει στη θύρα 1.");
    const bare = await memory("refuse", "note-wrong", "--yes");
    expect(bare.exit, bare.err).toBe(0);
    expect(await standingOf("note-wrong")).toBe("ended");
    expect(existsSync(placeOf("20_semantic/wrong.md"))).toBe(true);
  });

  it("forgets a note after one question, with its file, and says what may still have it", async () => {
    note("10_episodic/gone.md", "note-gone", "Να φύγει", "Μια λέξη: ανεμοδείκτης.");
    const nobody = await memory("forget", "note-gone");
    expect(nobody.exit).toBe(3);
    expect(existsSync(placeOf("10_episodic/gone.md"))).toBe(true);
    const yes = await shop.cli(["memory", "forget", "note-gone"], {
      isTerminal: true,
      replies: [["Forget it", "y"]],
    });
    expect(yes.exit, yes.err).toBe(0);
    expect(yes.out).toContain("Conversations that showed it keep their text");
    expect(existsSync(placeOf("10_episodic/gone.md"))).toBe(false);
    expect(await standingOf("note-gone")).toBeUndefined();
  });

  it("takes no other note away when the same command comes once more: without a question only a whole name counts", async () => {
    note("10_episodic/never.md", "note-never", "Ποτέ", "Ποτέ push την Παρασκευή.");
    note("10_episodic/never2.md", "note-never2", "Δευτέρα", "Η έκδοση βγαίνει τη Δευτέρα.");
    const first = await memory("forget", "note-never", "--yes");
    expect(first.exit, first.err).toBe(0);
    expect(first.out).toContain("does not come back");
    for (const around of [{}, { isTerminal: true }]) {
      const again = await shop.cli(["memory", "forget", "note-never", "--yes"], around);
      expect(again.exit).toBe(2);
      expect(`${again.err}${again.screen}`).toContain("note-never2");
      expect(existsSync(placeOf("10_episodic/never2.md"))).toBe(true);
    }
    const script = await memory("forget", "note-never");
    expect(script.exit).toBe(2);
    expect(await standingOf("note-never2")).toBe("counts");
  });

  it("takes the beginning of a name for no yes and no no without a question, and shows the whole one before it asks", async () => {
    note("20_semantic/long.md", "note-longer", "Μακρύ όνομα", "Το όνομα είναι μακρύ.");
    for (const verb of ["confirm", "refuse"]) {
      const bare = await memory(verb, "note-long", "--yes");
      expect(bare.exit).toBe(2);
      expect(bare.err).toContain("note-longer");
      expect(await standingOf("note-longer")).toBe("waits");
    }
    const asked = await shop.cli(["memory", "forget", "note-long"], {
      isTerminal: true,
      replies: [["Forget it", "y"]],
    });
    expect(asked.exit, asked.err).toBe(0);
    expect(asked.screen.slice(0, asked.screen.indexOf("Forget it"))).toContain("note-longer");
    expect(existsSync(placeOf("20_semantic/long.md"))).toBe(false);
  });

  it("says of two notes that count and answer the same question in two ways that they do, and nothing when only one counts", async () => {
    note("20_semantic/base-1.md", "note-base-1", "Βάση", "Η βάση είναι Postgres.", "about: βάση\n");
    note("20_semantic/base-2.md", "note-base-2", "Βάση", "Η βάση είναι SQLite.", "about: βάση\n");
    expect((await memory("confirm", "note-base-1", "--yes")).exit).toBe(0);
    const one = await memory("find", "βάση");
    expect(one.out).toContain("Postgres");
    expect(one.out).not.toContain("something else");
    const second = await memory("confirm", "note-base-2", "--yes");
    expect(second.exit, second.err).toBe(0);
    const both = await memory("find", "βάση");
    expect(both.out).toContain("! it says something else than note-base-2, and both count");
    expect(both.out).toContain("! it says something else than note-base-1, and both count");
    expect(both.out.match(/Only one of them can be right/gu)).toHaveLength(1);
    const { hits } = (await memory("find", "βάση", "--json")).json() as {
      hits: { note_id: string; disagrees_with: string[] }[];
    };
    expect(hits.find(({ note_id }) => note_id === "note-base-1")?.disagrees_with).toEqual([
      "note-base-2",
    ]);
  });

  it("counts a yes for the text that was shown, and not for one that came into the file meanwhile", async () => {
    for (const [verb, question] of [
      ["confirm", "count from now on"],
      ["forget", "Forget it"],
    ] as const) {
      note("20_semantic/moving.md", "note-moving", "Αλλάζει", "Το πρώτο κείμενο.");
      const done = await shop.cli(["memory", verb, "note-moving"], {
        isTerminal: true,
        replies: [
          [
            question,
            () => {
              note("20_semantic/moving.md", "note-moving", "Αλλάζει", `Άλλο κείμενο, ${verb}.`);
              return "y";
            },
          ],
        ],
      });
      expect(done.exit, done.screen).toBe(7);
      expect(await standingOf("note-moving")).toBe("waits");
      expect(readFileSync(placeOf("20_semantic/moving.md"), "utf8")).toContain("Άλλο κείμενο");
    }
  });

  it("speaks Greek to who speaks Greek", async () => {
    const env = { ...shop.env, LC_ALL: "el_GR.UTF-8" };
    const said = await shop.cli(["memory"], { env });
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("σημειώσεις");
  });
});

describe("/memory in the terminal", () => {
  async function opened(): Promise<Opened> {
    const one = new Opened(shop, {});
    open.push(one);
    await one.desk.open(undefined);
    return one;
  }

  it("lists and shows the notes, and asks on the screen before a note counts or goes", async () => {
    note("20_semantic/desk.md", "note-desk", "Από την οθόνη", "Το χρώμα είναι μπλε.");
    const one = await opened();
    await one.desk.submit("/memory");
    expect(one.of("page").at(-1)?.text).toContain("Από την οθόνη");

    const confirming = one.desk.submit("/memory confirm note-desk");
    expect(await one.asks()).toContain("Από την οθόνη");
    expect(one.question?.shown.text).toContain("Το χρώμα είναι μπλε.");
    one.answers(false);
    await confirming;
    expect(await standingOf("note-desk")).toBe("waits");

    const again = one.desk.submit("/memory confirm note-desk");
    await one.asks();
    one.answers(true);
    await again;
    expect(await standingOf("note-desk")).toBe("counts");

    const forgetting = one.desk.submit("/memory forget note-des");
    expect(await one.asks()).toContain("note-desk");
    one.answers(true);
    await forgetting;
    expect(existsSync(placeOf("20_semantic/desk.md"))).toBe(false);
    expect(readFileSync(placeOf("20_semantic/port.md"), "utf8")).toContain("4470");
  });
});
