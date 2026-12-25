/** The whole way: a person shows something once, sees and edits the list, and says yes or no (plan §9.2). */
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Draft } from "../../src/record/draft.ts";
import { change, type Edit } from "../../src/record/edit.ts";
import { macRecorder } from "../../src/record/mac-recorder.ts";
import { MemoryFinder, MemoryRules, type SkillFinder } from "../../src/record/memory.ts";
import { type Candidate, KernelProbation, type Probation } from "../../src/record/probation.ts";
import { ProgramRecorder, startProgram } from "../../src/record/program-recorder.ts";
import { FileRecorder } from "../../src/record/recorder.ts";
import { KEPT_MS, Recordings } from "../../src/record/recordings.ts";
import { type Look, type Review, ShowOnce } from "../../src/record/show-once.ts";
import { TestClock } from "../support/contract.ts";
import type { Script } from "./stand-in/recorder.ts";
import { Store } from "./store.ts";
import {
  click,
  END,
  events,
  fileOf,
  HEADER,
  inApp,
  python,
  recorded,
  type Told,
  textOf,
  typed,
} from "./support.ts";

const STAND_IN = fileURLToPath(new URL("./stand-in/recorder.ts", import.meta.url));
const READY = { type: "ready", stop_key: "escape" };
let home: string;
let clock: TestClock;
let recordings: Recordings;
let staged: { draft: Draft; text: string }[];
let children: ChildProcess[];

/** The store is the one of a real kernel, and the rules are those of the memory program. */
const store = new Store();
const growth = (isOn: boolean) =>
  store.owner.call("guards.set_killswitch", { growth_enabled: isOn, evolution_enabled: isOn });
beforeAll(async () => {
  await store.open();
  await growth(true);
});
afterAll(() => store.close());

/** watches: what goes into the real store. Its text is read back from there. */
const watched = (): Probation => {
  const real = new KernelProbation(store.system, store.home);
  return {
    whole: (...given) => real.whole(...given),
    async stage(...given): Promise<Candidate> {
      const candidate = await real.stage(...given);
      staged.push({ draft: given[0], text: store.textOf(candidate) });
      return candidate;
    },
  };
};

/** A real recorder with a program that says these lines in the place of the one that sees a screen. */
function playing(script: Script): ProgramRecorder {
  const file = join(home, "script.json");
  writeFileSync(file, JSON.stringify(script));
  const command = { command: process.execPath, args: [STAND_IN, file] };
  return new ProgramRecorder(command, (program) => {
    const child = startProgram(program);
    children.push(child);
    return child;
  });
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "show-once-"));
  clock = new TestClock();
  staged = [];
  children = [];
  recordings = await Recordings.open(home, {
    clock,
    onProblem: (error) => expect.fail(String(error)),
  });
});
afterEach(() => {
  for (const child of children) child.kill("SIGKILL");
  recordings.close();
  rmSync(home, { recursive: true, force: true });
});

const never = new AbortController().signal;
const kept = () => readdirSync(join(home, "recordings"));
const showOnce = (finder: SkillFinder | null = null) =>
  new ShowOnce({
    ...{ recordings, finder, clock },
    probation: watched(),
    rules: new MemoryRules(python),
  });

async function record(at: ShowOnce, text: string): Promise<string> {
  const place = join(home, "events.jsonl");
  writeFileSync(place, text);
  const recorder = await FileRecorder.open(place);
  return (await at.record(recorder.order, recorder, never)).recording_id;
}
const told = (...all: Told[]) => fileOf(HEADER, events(...all, END));
const EXPORT: Told[] = [
  ...inApp("Shop", "List"),
  click("Export"),
  { type: "file", action: "save", path: "~/list.csv" },
];

function lookOf(review: Review): Look {
  if (review.kind !== "draft") throw new Error("the recording is mixed");
  return review;
}
async function reviewed(at: ShowOnce, id: string, ...edits: Edit[]): Promise<Look> {
  const { draft } = lookOf(await at.review(id));
  return at.look(edits.reduce(change, draft));
}
const yesTo = ({ draft, sha256 }: Look) => ({ draft, seen: sha256 ?? "" });
const code = (value: string) => expect.objectContaining({ code: value });

describe("a workflow that a person shows once", () => {
  it.each([
    ["invoice-el", "στείλε-τιμολόγιο", "## Έλεγχος"],
    ["report-en", "export-the-weekly-report", "## Check"],
  ])("goes from the event file to a skill on probation: %s", async (name, skill, check) => {
    const at = showOnce();
    const id = await record(at, textOf(name));
    expect(kept()).toEqual([`${id}.jsonl`]);
    const look = await reviewed(at, id);
    expect(look.gaps).toEqual([]);
    expect(staged).toEqual([]);

    const [candidate] = await at.accept(id, [yesTo(look)]);
    expect(candidate?.artifact_id).toMatch(/^skill\.shown-[0-9a-f]{16}$/);
    expect(staged[0]?.text).toBe(look.text);
    expect(staged[0]?.text).toContain(`name: "${skill}"`);
    expect(staged[0]?.text).toContain(check);
    expect(kept()).toEqual([]);
  });

  it("leaves on the disk nothing that may not be recorded, also before anybody has decided", async () => {
    const id = await record(showOnce(), textOf("report-en"));
    const text = readFileSync(join(home, "recordings", `${id}.jsonl`), "utf8");
    expect(text).not.toMatch(/never-keep-this|"Password"|somebody|wrong/);
    expect(text).toContain("W09");
  });

  it("does not believe the file: what may not be recorded is left out of the draft too", async () => {
    // Not through a recorder, so nothing has looked at these events before.
    const file = await recordings.begin(HEADER);
    const all: Told[] = [...inApp("Shop", "List"), typed("Password", "never-keep-this")];
    for (const event of events(...all, ...EXPORT.slice(-2), END)) await file.add(event);
    await file.close();
    const look = lookOf(await showOnce().review(HEADER.recording_id));
    expect(look.draft.steps.map((step) => step.by_person)).toEqual([false, true, false, false]);
    expect(JSON.stringify(look)).not.toMatch(/never-keep-this|Password/);
  });

  it("is stored in the words that the person has edited, and only after their yes to these words", async () => {
    const at = showOnce();
    const id = await record(at, textOf("invoice-el"));
    const before = await reviewed(at, id);
    const now = await reviewed(
      at,
      id,
      { edit: "fixed", step: "s9", text: "Τιμολόγιο" },
      { edit: "remove", step: "s4" },
    );
    expect(now.sha256).not.toBe(before.sha256);
    for (const seen of [before.sha256 ?? "", "", "0".repeat(64)]) {
      await expect(at.accept(id, [{ draft: now.draft, seen }])).rejects.toEqual(
        code("ERR_RECORD_NOT_SEEN"),
      );
    }
    expect(staged).toEqual([]);
    expect(kept()).toHaveLength(1);
    await at.accept(id, [yesTo(now)]);
    expect(staged[0]?.text).toContain("Γράψε «Τιμολόγιο» στο πεδίο «Θέμα».");
    expect(staged[0]?.text).not.toContain("Συνέχισε");
  });

  it("is forgotten when the person says no", async () => {
    const at = showOnce();
    const id = await record(at, told(...EXPORT));
    await at.refuse(id);
    expect(kept()).toEqual([]);
    expect(staged).toEqual([]);
    await expect(at.review(id)).rejects.toEqual(code("ERR_RECORD_GONE"));
  });

  it("is forgotten when nobody says anything for 24 hours", async () => {
    const at = showOnce();
    const id = await record(at, told(...EXPORT));
    clock.pass(KEPT_MS);
    await recordings.settled();
    expect(kept()).toEqual([]);
    await expect(at.review(id)).rejects.toEqual(code("ERR_RECORD_GONE"));
  });
});

describe("a yes", () => {
  it("does not count for a draft that is not finished", async () => {
    const at = showOnce();
    const id = await record(at, told(...inApp("Shop", "List"), click("Export")));
    const look = await reviewed(at, id);
    expect(look).toMatchObject({ gaps: ["result"], text: null, sha256: null });
    await expect(at.accept(id, [{ draft: look.draft, seen: "" }])).rejects.toEqual(
      code("ERR_RECORD_UNFINISHED"),
    );
    expect(kept()).toHaveLength(1);
  });

  it("does not count for a skill that breaks a rule or has something private in it, and the step is named", async () => {
    const at = showOnce();
    const id = await record(at, told(...EXPORT));
    // The recorder leaves such a thing out, so only the words of the person can bring it.
    const mail = ["somebody", "example.com"].join("@");
    const look = await reviewed(at, id, { edit: "reword", step: "s2", text: `Write to ${mail}.` });
    expect(look.faults).toEqual([expect.stringContaining("a mail address")]);
    expect(look.private).toEqual([{ step: "s2", kinds: ["a mail address"] }]);
    expect(JSON.stringify([look.faults, look.private])).not.toContain(mail);
    await expect(at.accept(id, [yesTo(look)])).rejects.toEqual(code("ERR_RECORD_FAULTY"));
    expect(staged).toEqual([]);
    expect(kept()).toHaveLength(1);
  });

  it("keeps the events when the store does not take the skill, so that it can be given again", async () => {
    const at = showOnce();
    const id = await record(at, told(...EXPORT));
    const look = await reviewed(at, id);
    await growth(false);
    const refused = at.accept(id, [yesTo(look)]);
    await expect(refused.finally(() => growth(true))).rejects.toEqual(code("ERR_GROWTH_OFF"));
    expect([kept().length, staged]).toEqual([1, []]);
    await at.accept(id, [yesTo(look)]);
    expect(staged).toHaveLength(1);
    expect(kept()).toEqual([]);
  });

  it("is only for the recording that the draft came from", async () => {
    const at = showOnce();
    const one = await record(at, told(...EXPORT));
    const two = await record(at, told(...EXPORT));
    const look = await reviewed(at, one);
    await expect(at.accept(two, [yesTo(look)])).rejects.toEqual(code("ERR_RECORD_OTHER"));
    await expect(at.accept(one, [])).rejects.toEqual(code("ERR_RECORD_OTHER"));
    expect(kept()).toHaveLength(2);
  });
});

describe("a skill that is there already", () => {
  const WRITTEN = "skill.export";
  let before: string;
  // The words of the first skill are in this title. The same title would be the same skill.
  const shown = async (at: ShowOnce, title = "Export the list of clients") =>
    record(at, fileOf({ ...HEADER, title }, events(...EXPORT, END)));
  const find = () => new MemoryFinder(python, store.home);

  /** Two skills are in use: one that was shown once, and one that somebody wrote. */
  beforeAll(async () => {
    const place = mkdtempSync(join(tmpdir(), "show-once-"));
    clock = new TestClock();
    const onProblem = (error: unknown) => expect.fail(String(error));
    recordings = await Recordings.open(place, { clock, onProblem });
    home = place;
    staged = [];
    const at = showOnce();
    const id = await shown(at, "Export the list");
    const [first] = await at.accept(id, [yesTo(await reviewed(at, id))]);
    recordings.close();
    rmSync(place, { recursive: true, force: true });
    if (first === undefined) throw new Error("nothing was stored");
    before = first.artifact_id;
    const text = `---\nname: export-a-list\ndescription: "Exports a list."\nmetadata: {triggers-en: export the list}\n---\n# Export\n\nOpen the list and export it.\n`;
    await store.promoted(first, await store.written(WRITTEN, text));
  });

  it("is named before a new one is made, and the person decides", async () => {
    const at = showOnce(find());
    const id = await shown(at);
    const look = await reviewed(at, id);
    expect([...(look.like ?? [])].sort()).toEqual([before, WRITTEN].sort());
    expect(look).toMatchObject({ gaps: ["like"], sha256: null });
    await expect(at.accept(id, [yesTo(look)])).rejects.toEqual(code("ERR_RECORD_UNFINISHED"));
    const beside = await reviewed(at, id, { edit: "beside", skills: look.like ?? [] });
    expect(beside).toMatchObject({ gaps: [], like: [] });
    await at.accept(id, [yesTo(beside)]);
    expect(staged[0]?.draft.replaces).toBeNull();
  });

  it("that was shown before gets a new version in place of a second skill", async () => {
    const at = showOnce(find());
    const id = await shown(at);
    const look = await reviewed(
      at,
      id,
      { edit: "update", skill: before },
      { edit: "beside", skills: [WRITTEN] },
    );
    expect(look.gaps).toEqual([]);
    await at.accept(id, [yesTo(look)]);
    expect(staged[0]?.draft.replaces).toBe(before);
    // The text of a skill that somebody wrote is never put away for a list of clicks.
    const { draft } = lookOf(await at.review(await shown(at)));
    expect(() => change(draft, { edit: "update", skill: WRITTEN })).toThrow(
      code("ERR_RECORD_EDIT"),
    );
  });

  it("is not claimed to be missing when nobody has looked", async () => {
    const at = showOnce();
    expect((await reviewed(at, await shown(at))).like).toBeNull();
  });
});

describe("a recording that teaches nothing", () => {
  it.each<[string, Told[]]>([
    ["an empty one", []],
    ["one with a look at a window", inApp("Mail", "Inbox")],
    [
      "one of a password manager",
      [...inApp("1Password", "Vault", "com.1password.1password"), click("Copy")],
    ],
  ])("leaves nothing behind, not even its events: %s", async (_what, all) => {
    const at = showOnce();
    const id = await record(at, told(...all));
    await expect(at.review(id)).rejects.toEqual(code("ERR_RECORD_EMPTY"));
    expect(kept()).toEqual([]);
    expect(staged).toEqual([]);
  });
});

describe("a recording that was cut off", () => {
  it("by its file is good as far as it goes, and the end is a question", async () => {
    const at = showOnce();
    const text = textOf("report-en");
    const id = await record(at, text.slice(0, text.indexOf('{"type":"file"')));
    const look = await reviewed(at, id);
    expect(look.gaps).toEqual(["result"]);
    expect(look.draft.questions.map((question) => question.about)).toContain("cut");
  });

  it("by a recorder that broke keeps what it had sent, and says why it ended", async () => {
    const at = showOnce();
    const breaks = playing({ lines: [READY, ...events(...EXPORT)], after: 1 });
    const done = await at.record({ title: "Export", language: "en", inputs: [] }, breaks, never);
    expect(done).toMatchObject({ ended: "cut", why: "ERR_RECORDER_LOST" });
    const look = await reviewed(at, done.recording_id);
    expect(look.draft.steps).toHaveLength(3);
    expect(look.draft.result).toBeNull();
  });

  it("before its first event leaves no file, and its reason comes through", async () => {
    const at = showOnce();
    // stands in: the program that sees the screen of a person, in case the switch is not looked at.
    const start = () => expect.fail("a program was started");
    const refuses = macRecorder([], { start, platform: "darwin" });
    const order = { title: null, language: "el", inputs: [] } as const;
    await expect(at.record(order, refuses, never)).rejects.toEqual(code("ERR_RECORD_OFF"));
    expect(kept()).toEqual([]);
  });

  it("because it had no end of its own stops at the limit", async () => {
    const at = showOnce();
    const lines = [READY, ...events(...inApp("Shop", "List"), click("Next"))];
    const endless = playing({ lines, after: "repeats" });
    const done = await at.record({ title: "X", language: "en", inputs: [] }, endless, never);
    expect(done).toMatchObject({ ended: "cut", why: "ERR_RECORD_TOO_LONG" });
    // Nobody listens any more, so the program has been ended.
    expect(children.map(({ signalCode }) => signalCode)).not.toContain(null);
    expect((await reviewed(at, done.recording_id)).draft.steps).toHaveLength(2);
  }, 60_000);
});

describe("two workflows in one recording", () => {
  const mixed = told(
    ...inApp("Invoices", "New"),
    click("New"),
    ...inApp("Music", "Songs"),
    click("Play"),
    ...inApp("Invoices", "New"),
    typed("Client"),
    { type: "file", action: "save", path: "~/out/invoice.pdf" },
    ...inApp("Music", "Songs"),
    click("Louder"),
  );

  it("are shown apart, and the person says which ones to keep", async () => {
    const at = showOnce();
    const id = await record(at, mixed);
    const review = await at.review(id);
    expect(review).toMatchObject({
      kind: "mixed",
      parts: [
        { number: 1, apps: ["Invoices"] },
        { number: 2, apps: ["Music"], steps: expect.arrayContaining(["Click the button “Play”."]) },
      ],
    });
    const one = lookOf(await at.review(id, [1]));
    expect(one.draft.apps).toEqual(["Invoices"]);
    const both = lookOf(await at.review(id, [1, 2]));
    expect(both.draft.apps).toEqual(["Invoices", "Music"]);
  });

  it("can become two skills with one decision", async () => {
    const at = showOnce();
    const id = await record(at, mixed);
    const look = async (part: number, title: string) => {
      const { draft } = lookOf(await at.review(id, [part]));
      const edits: Edit[] = [
        { edit: "describe", title },
        { edit: "expect", result: "It is done.", check: "Look at it." },
      ];
      return yesTo(await at.look(edits.reduce(change, draft)));
    };
    const same = [await look(1, "Make an invoice"), await look(2, "make an INVOICE")];
    await expect(at.accept(id, same)).rejects.toEqual(code("ERR_RECORD_SAME_NAME"));
    expect(staged).toEqual([]);
    await at.accept(id, [await look(1, "Make an invoice"), await look(2, "Play music")]);
    expect(staged.map(({ draft }) => draft.name)).toEqual(["make-an-invoice", "play-music"]);
    expect(kept()).toEqual([]);
  });
});

describe("the order of a recording", () => {
  it("has a language, and the title says which one when the person did not", async () => {
    const at = showOnce();
    const place = join(home, "events.jsonl");
    writeFileSync(place, told(...EXPORT));
    const recorder = await FileRecorder.open(place);
    const languageOf = async (title: string | null, language?: "el" | "en") => {
      const order = { title, inputs: [], ...(language === undefined ? {} : { language }) };
      const { recording_id } = await at.record(order, recorder, never);
      return (await recordings.read(recording_id)).header.language;
    };
    expect(await languageOf("Κάνε export τη λίστα")).toBe("el");
    expect(await languageOf("Export the list")).toBe("en");
    expect(await languageOf("Export", "el")).toBe("el");
    expect(await languageOf(null)).toBe("en");
  });

  it("does not take a file that is none", async () => {
    await expect(FileRecorder.open(join(home, "no-file"))).rejects.toThrow();
    writeFileSync(join(home, "a.txt"), "no recording");
    await expect(FileRecorder.open(join(home, "a.txt"))).rejects.toEqual(code("ERR_RECORD_FORM"));
    expect(existsSync(recorded("invoice-el"))).toBe(true);
  });
});
