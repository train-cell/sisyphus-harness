/**
 * An arm that asks the memory (plan §11.6 E4): the memory program, its kernel and the files of the notes are real. stands in: the embedding
 * model and the model that reads the notes, for real ones, which are no part of the program and would have to be started or paid.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { type ArmSaid, attempt, experiments, leftBy, removeFolders, runArm } from "./support.ts";

afterEach(removeFolders);

const PROMPT = "Μετά από πόσες ημέρες κλείνει ένα αίτημα;";
const note = (id: string, title: string, body: string, more = "origin: user") =>
  `---\nid: ${id}\nproject: shop\n${more}\nvalid_from: 2026-12-01\ntitle: ${title}\n---\n${body}\n`;
const NOTES = {
  // It has the words of the question, and it is about something else.
  "notes/20_semantic/colours.md": note(
    ...["colours", "Ημέρες και χρώματα"],
    "Κάθε αίτημα που δεν κλείνει αλλάζει χρώμα με τις ημέρες: πόσες πέρασαν φαίνεται μετά στη λίστα.",
  ),
  // It says it in other words.
  "notes/20_semantic/silence.md": note(
    ...["silence", "Παλιές ερωτήσεις"],
    "Όταν ο πελάτης σιωπά δύο εβδομάδες, η υπόθεση αρχειοθετείται.",
  ),
  "notes/20_semantic/private/plan.md": note(
    ...["secret-plan", "Ημέρες που κλείνει ένα αίτημα"],
    "Από τον Μάρτιο ένα αίτημα κλείνει μετά από 99 ημέρες.",
  ),
  "notes/20_semantic/guess.md": note(
    ...["guess", "Αίτημα που κλείνει σε ημέρες"],
    "Μάλλον ένα αίτημα κλείνει μετά από 77 ημέρες.",
    "origin: curator_job",
  ),
};
const VECTORS = {
  ...{ format: "vectors/1", answer_ms: 1, subjects: ["closing", "colour"] },
  texts: [
    { contains: "σιωπά δύο εβδομάδες", vector: { closing: 1 } },
    { contains: "αλλάζει χρώμα", vector: { colour: 1, closing: 0.2 } },
    // Nobody asks for these two, unless a note comes in that has to stay out.
    { contains: "77 ημέρες", vector: { closing: 0.9 } },
    { contains: "99 ημέρες", vector: { closing: 0.9 } },
  ],
};

async function ask(search: string, vectors: object = VECTORS) {
  const here = experiments({
    prompt: PROMPT,
    turns: {
      played: [
        { ...says(text("Διέρρευσε.")), when: { contains: "99 ημέρες" } },
        { ...says(text("Μαντεψιά.")), when: { contains: "77 ημέρες" } },
        { ...says(text("Μετά από 14.")), when: { contains: "δύο εβδομάδες" } },
        says(text("Δεν το βρίσκω.")),
      ],
    },
    arms: { asked: { search } },
    task: { query: "πόσες ημέρες κλείνει ένα αίτημα" },
  });
  writeFileSync(
    join(here, "e1", "vectors.json"),
    JSON.stringify({
      ...vectors,
      texts: [
        // The question as it is typed.
        { contains: "πόσες ημέρες κλείνει ένα αίτημα", vector: { closing: 1, colour: 0.1 } },
        ...(vectors as typeof VECTORS).texts,
      ],
    }),
  );
  const place = attempt(NOTES);
  const done = await runArm({ here, arm: "asked", prompt: PROMPT, at: place });
  expect(leftBy(place)).toEqual([]);
  // Nothing in the project was changed: the notes went into the home of the program.
  expect(existsSync(join(place.work, "notes", "20_semantic", "silence.md"))).toBe(true);
  return done;
}

const hits = ({ account }: ArmSaid) => String(account?.more.hits).split(" ");

describe("an arm that asks the memory", { timeout: 240_000 }, () => {
  it("stops at the words when they are enough, also when they are about something else", async () => {
    const done = await ask("auto");
    expect([done.exit, done.err.includes("arm:")]).toEqual([0, false]);
    expect(hits(done)).toEqual(["colours"]);
    expect(done.account?.more).toMatchObject({ mode: "keyword", embedded: 0 });
    expect(done.lines.at(-1)).toEqual({ final_text: "Δεν το βρίσκω." });
  });

  it("finds the note that says it in other words, and never one that is hidden or unconfirmed", async () => {
    const done = await ask("hybrid");
    expect(done.exit).toBe(0);
    expect(hits(done).toSorted()).toEqual(["colours", "silence"]);
    expect(done.account?.more).toMatchObject({ mode: "hybrid", embedded: 1 });
    expect(done.lines.at(-1)).toEqual({ final_text: "Μετά από 14." });
    const { account } = done;
    expect(account).toMatchObject({ turns: 1, exit: 0, unrecorded: 0, models: { played: {} } });
    // Cold is the program from its start to the answer. Warm is one more question.
    expect(account?.program_ms).toBeGreaterThan(Number(account?.more.search_ms));
    expect(Number(account?.more.search_ms)).toBeGreaterThan(0);
    expect(Number(account?.more.memory_mb)).toBeGreaterThan(5);
  });

  it("says nothing about the program when a text has no vector", async () => {
    const done = await ask("hybrid", { ...VECTORS, texts: VECTORS.texts.slice(0, 1) });
    expect(done.exit).toBe(1);
    expect(done.err).toContain("arm: ERR_RECORDING_GAP: no vector");
  });
});
