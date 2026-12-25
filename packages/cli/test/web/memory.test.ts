/**
 * The memory search and the note by path, through the page (plan §13, letter C): over the real kernel, the real `web` command and the real
 * memory program (`python/harness_memory`). A note that asks to stay away from the AI (`#noai`, `ai: no`) and a note in a private folder
 * never go out: not as text, title, path, count or error. A private path and a path that is not there give the same answer.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryProgram } from "@harness/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memorySiteOf } from "../../src/web/memory.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const PROJECT = "proj-memo";
const HOUR = "2026-12-01T10:00:00.000Z";

interface Spec {
  readonly rel: string;
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** More lines of the header, such as `ai: no`. */
  readonly header?: string;
}

// Episodic notes are searched as soon as they are written. A semantic or a procedural note waits for the owner's yes (probation),
// so the notes that the questions find are episodic; the hidden ones are in the layers that the program reads.
const VISIBLE: readonly Spec[] = [
  {
    rel: "10_episodic/dyn.md",
    id: "dyn",
    title: "Θύρα του API",
    body: "Η θύρα του API είναι 8080 και δεν αλλάζει.",
  },
  {
    rel: "10_episodic/db.md",
    id: "db",
    title: "Database backups",
    body: "The nightly backup of the database runs at three in Frankfurt.",
  },
  {
    rel: "10_episodic/coffee.md",
    id: "coffee",
    title: "Παραγγελία καφέ",
    body: "Ο καφές του Σαββάτου είναι φραπές με λίγη ζάχαρη.",
  },
  {
    rel: "10_episodic/deploy.md",
    id: "deploy",
    title: "Deploy steps",
    body: "To deploy the staging build, run the release script and check the health route.",
  },
  {
    rel: "10_episodic/tax.md",
    id: "tax",
    title: "Φορολογική δήλωση",
    body: "Η φορολογική δήλωση υποβάλλεται ηλεκτρονικά έως τον Ιούλιο.",
  },
];

const HIDDEN: readonly Spec[] = [
  {
    rel: "20_semantic/plan.md",
    id: "plan",
    title: "Launch plan",
    body: "The codename is Nightjar.",
    header: "ai: no\n",
  },
  { rel: "20_semantic/tag.md", id: "tag", title: "Rollout", body: "Nightjar rollout date, #noai" },
  {
    rel: "20_semantic/private/budget.md",
    id: "budget",
    title: "Budget",
    body: "Nightjar budget for the year.",
  },
];

/** Ten questions, half in Greek and half in English, each with the note that answers it. */
const QUESTIONS: readonly { readonly ask: string; readonly note: string }[] = [
  { ask: "Ποια είναι η θύρα του API;", note: "dyn" },
  { ask: "ΘΥΡΑ API", note: "dyn" },
  { ask: "πόσο καφέ παραγγέλνω το Σάββατο", note: "coffee" },
  { ask: "φορολογική δήλωση Ιούλιο", note: "tax" },
  { ask: "Πότε τρέχει το backup της database;", note: "db" },
  { ask: "when does the nightly database backup run", note: "db" },
  { ask: "how do I deploy the staging build", note: "deploy" },
  { ask: "what is the release script for staging", note: "deploy" },
  { ask: "database Frankfurt", note: "db" },
  { ask: "health route", note: "deploy" },
];

let shop: Workshop;
let page: Awaited<ReturnType<typeof startPage>>;
let ask: Awaited<ReturnType<typeof signedIn>>;

function writeNote(spec: Spec): void {
  const path = join(shop.at.home, "memory", spec.rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(
    path,
    `---\nid: note-${spec.id}\nproject: ${PROJECT}\norigin: user\nvalid_from: ${HOUR}\ntitle: ${spec.title}\n${spec.header ?? ""}---\n${spec.body}\n`,
  );
}

/** Reads what the page answers, with the status. */
async function look(path: string): Promise<{ status: number; text: string; data: unknown }> {
  const response = await ask(path);
  const text = await response.text();
  return { status: response.status, text, data: text === "" ? null : JSON.parse(text).data };
}

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: false });
  for (const spec of [...VISIBLE, ...HIDDEN]) writeNote(spec);
  page = await startPage(shop);
  ask = await signedIn(page);
}, 120_000);

afterAll(async () => {
  await stopPages();
  await shop.close();
});

describe("the memory search through the page", () => {
  it.each(QUESTIONS.map((q, i) => [i, q.ask, q.note] as const))(
    "question %i (%s) finds its note first, with its score and its parts",
    async (_, question, note) => {
      const { status, data } = await look(
        `/api/v1/memory/search?project_id=${PROJECT}&q=${encodeURIComponent(question)}`,
      );
      expect(status).toBe(200);
      const found = data as {
        mode: string;
        worker: { available: boolean; reason: string | null };
        items: { note_id: string; score: Record<string, unknown> }[];
      };
      expect(found.worker).toEqual({ available: true, reason: null });
      expect(found.items[0]?.note_id).toBe(`note-${note}`);
      expect(found.items[0]?.score).toMatchObject({
        lexical: expect.any(Number),
        exact_terms: expect.any(Number),
        fused: expect.any(Number),
        reason: expect.any(String),
      });
    },
    60_000,
  );

  it("a question that only a hidden note answers finds nothing, and the answer does not say that anything was hidden", async () => {
    const hidden = await look(`/api/v1/memory/search?project_id=${PROJECT}&q=Nightjar`);
    const nothing = await look(`/api/v1/memory/search?project_id=${PROJECT}&q=ξενοδοχείο`);
    expect(hidden.status).toBe(200);
    expect((hidden.data as { items: unknown[] }).items).toEqual([]);
    expect(hidden.text).not.toMatch(/Nightjar|noai|private|plan|budget|tag\b/i);
    // The same shape as a question that no note answers: the answer does not reveal the hidden notes.
    expect(Object.keys(hidden.data as object)).toEqual(Object.keys(nothing.data as object));
    expect((nothing.data as { items: unknown[] }).items).toEqual([]);
  }, 60_000);

  it("a query that is not a text, or a project that the page does not name, is refused as a request", async () => {
    const bare = await look("/api/v1/memory/search?q=θύρα");
    expect([bare.status, JSON.parse(bare.text).error.code]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const unknownMode = await look(`/api/v1/memory/search?project_id=${PROJECT}&q=θύρα&mode=magic`);
    expect(unknownMode.status).toBe(400);
  }, 60_000);
});

describe("the note by its path through the page", () => {
  it("a visible note is read by its path, with its body", async () => {
    const { status, data } = await look(
      `/api/v1/memory/note?project_id=${PROJECT}&path=10_episodic/dyn.md`,
    );
    expect(status).toBe(200);
    expect(JSON.stringify(data)).toContain("δεν αλλάζει");
  }, 60_000);

  it.each(["20_semantic/plan.md", "20_semantic/tag.md", "20_semantic/private/budget.md"])(
    "a hidden note at %s gives the same answer as a path that is not there",
    async (path) => {
      const hidden = await look(`/api/v1/memory/note?project_id=${PROJECT}&path=${path}`);
      const missing = await look(
        `/api/v1/memory/note?project_id=${PROJECT}&path=20_semantic/nothing.md`,
      );
      expect(hidden.status).toBe(404);
      expect(hidden.text).toBe(missing.text);
      expect(hidden.text).not.toMatch(/Nightjar|budget|private|noai|plan/i);
    },
    60_000,
  );
});

describe("a stored secret that a note holds", () => {
  it("is not shown by the search or by the note, and the rest of the sentence is", async () => {
    const value = "memo-secret-value-5531";
    const set = await ask("/api/v1/secrets", {
      method: "POST",
      body: { command_id: "memo-secret-1", name: "memo-token", value },
    });
    expect(set.status).toBe(200);
    const path = "10_episodic/secret-note.md";
    mkdirSync(join(shop.at.home, "memory", "10_episodic"), { recursive: true });
    writeFileSync(
      join(shop.at.home, "memory", path),
      `---\nid: note-secret-note\nproject: ${PROJECT}\norigin: user\nvalid_from: ${HOUR}\ntitle: Κωδικός συστήματος\n---\nΟ κωδικός είναι ${value} για το σύστημα.\n`,
    );
    const found = await look(
      `/api/v1/memory/search?project_id=${PROJECT}&q=${encodeURIComponent("κωδικός σύστημα")}`,
    );
    expect(found.status).toBe(200);
    expect(found.text).not.toContain(value);
    expect(found.text).toContain("για το σύστημα");
    const note = await look(`/api/v1/memory/note?project_id=${PROJECT}&path=${path}`);
    expect(note.status).toBe(200);
    expect(note.text).not.toContain(value);
    expect(note.text).toContain("για το σύστημα");
  }, 60_000);
});

describe("the memory program that is not there", () => {
  it("a program that cannot be started answers unavailable, with its reason, and nothing is made up", async () => {
    const program = { command: "/nonexistent/harness/python", args: [], cwd: "/" };
    const site = memorySiteOf(new MemoryProgram(program));
    const found = await site.memorySearch?.({
      project: PROJECT,
      query: "θύρα",
      mode: "auto",
      limit: 5,
    });
    expect(found).toEqual({
      kind: "unavailable",
      reason: expect.stringContaining("could not be started"),
    });
  }, 60_000);
});
