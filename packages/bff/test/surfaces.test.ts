/**
 * The memory, the secrets, the organs, the hardware, the tokenizer and the traces (plan Appendix B and C). The kernel is real. A secret is
 * written and dropped once for one command, and no answer of the server ever holds its value.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HardwareStatus } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const elsewhere = { projects: new Set(["elsewhere"]) };
const demo = { projects: new Set(["demo"]) };

describe("memory", () => {
  it("the search needs a project and a text, and a project that the session may not see is not there for it", async () => {
    const server = await lab.serve();
    const whole = await Browser.signIn(server);
    const bare = await whole.get("/memory/search?q=anything");
    expect([bare.status, codeOf(bare)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const unknown = await whole.get("/memory/search?q=anything&project_id=demo&mode=magic");
    expect([unknown.status, codeOf(unknown)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    // Without the memory program the kernel's full-text search still answers, and says why the program does not.
    const found = await whole.read<{
      items: unknown[];
      worker: { available: boolean; reason: string };
    }>("/memory/search?q=anything&project_id=demo");
    expect(Array.isArray(found.items)).toBe(true);
    expect(found.worker.available).toBe(false);
    expect(found.worker.reason.length).toBeGreaterThan(10);
    const other = await Browser.signIn(server, elsewhere);
    const hidden = await other.get("/memory/search?q=anything&project_id=demo");
    expect([hidden.status, codeOf(hidden)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("a note is read by its path only with the memory program, and a session sees no note of a project it may not see", async () => {
    const server = await lab.serve();
    const whole = await Browser.signIn(server);
    // Without the program the note says that it is unavailable, and makes up no note.
    const unavailable = await whole.get("/memory/note?project_id=demo&path=20_semantic/unknown.md");
    expect(unavailable.status).toBe(501);
    expect(codeOf(unavailable)).toBe("ERR_UNAVAILABLE");
    const private_ = await whole.get("/memory/note?project_id=demo&path=20_semantic/private/a.md");
    const notThere = await whole.get("/memory/note?project_id=demo&path=20_semantic/nothing.md");
    expect(private_.status).toBe(notThere.status);
    expect(private_.text).toBe(notThere.text);
    const other = await Browser.signIn(server, elsewhere);
    // This lab has no memory program, so the unavailable answer comes first, and it names no note for any session.
    const hidden = await other.get("/memory/note?project_id=demo&path=20_semantic/a.md");
    expect(hidden.status).toBeGreaterThanOrEqual(400);
    expect(hidden.text).not.toMatch(/"body"|"members"/);
  });

  it("the probation of a project is listed, and an approval or rejection of a note that the kernel does not have does nothing", async () => {
    const server = await lab.serve();
    const mine = await Browser.signIn(server, demo);
    const listed = await mine.read<{ items: unknown[] }>("/memory/probation?project_id=demo");
    expect(listed.items).toEqual([]);
    const approve = await mine.change("POST", "/memory/probation/note-unknown-2/approve", {
      command_id: "note-approve-01",
      content_sha256: "b".repeat(64),
    });
    expect(approve.status).toBeGreaterThanOrEqual(400);
    const reject = await mine.change("POST", "/memory/probation/note-unknown-2/reject", {
      command_id: "note-reject-01",
      content_sha256: "b".repeat(64),
      reason: "no such note",
    });
    expect(reject.status).toBeGreaterThanOrEqual(400);
  });
});

describe("secrets", () => {
  it("a secret is set and dropped once for one command, and no answer of the server holds its value", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const value = "not-a-real-secret-0123456789";
    const set = await browser.change("POST", "/secrets", {
      command_id: "secret-set-0001",
      name: "lab-token",
      value,
    });
    expect(set.status).toBe(200);
    expect(set.text).not.toContain(value);
    expect(dataOf<{ name: string; is_set: boolean }>(set)).toMatchObject({
      name: "lab-token",
      is_set: true,
    });
    const again = await browser.change("POST", "/secrets", {
      command_id: "secret-set-0001",
      name: "lab-token",
      value,
    });
    expect(again.text).toBe(set.text);
    const dropped = await browser.change("DELETE", "/secrets/lab-token", {
      command_id: "secret-drop-0001",
    });
    expect(dataOf<{ deleted: boolean }>(dropped)).toMatchObject({ deleted: true });
    expect(dropped.text).not.toContain(value);
    // There is no route that reads a secret back.
    const read = await browser.get("/secrets");
    expect(read.status).toBe(404);
  });

  it("a session for some projects may not set a secret, and is told why", async () => {
    const server = await lab.serve();
    const mine = await Browser.signIn(server, demo);
    const refused = await mine.change("POST", "/secrets", {
      command_id: "secret-set-0002",
      name: "lab-other",
      value: "x".repeat(12),
    });
    expect([refused.status, codeOf(refused)]).toEqual([403, "ERR_NOT_FOR_PROJECT"]);
  });
});

describe("organs, hardware, tokenizer and traces", () => {
  it("the organs are listed from the kernel, and an organ that the kernel does not have is not archived", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const listed = await browser.read<{ items: unknown[] }>("/organs");
    expect(Array.isArray(listed.items)).toBe(true);
    const archive = await browser.change("POST", "/organs/organ-unknown-1/archive", {
      command_id: "organ-archive-01",
    });
    expect(archive.status).toBeGreaterThanOrEqual(400);
  });

  it("the hardware is read from the kernel, with its limits", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const status = await browser.read<HardwareStatus>("/hardware/status");
    expect(typeof status.is_damaged).toBe("boolean");
    expect(status.limits.runs).toBeGreaterThanOrEqual(1);
    // And how the computer is at this moment, with what background work waits for.
    const { machine } = await lab.at.system.call("kernel.resource_status", {});
    expect(status.machine.memory_total_bytes).toBe(machine.memory_total_bytes);
    expect(Array.isArray(status.machine.background_waits_for)).toBe(true);
    expect(status.free_bytes).toBeGreaterThan(0);
  });

  it("the tokenizer profiles and the spans of a trace are read from the kernel, and an unknown trace has none", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const tokenizer = await browser.read<{ items: unknown[] }>("/tokenizer/status");
    expect(Array.isArray(tokenizer.items)).toBe(true);
    const trace = await browser.read<{ items: unknown[] }>("/traces/trace-unknown-1");
    expect(trace.items).toEqual([]);
  });
});

describe("the hits that the memory program sends, as the page checks them", () => {
  const hit = (
    note_id: string,
    rel_path: string,
    project_id = "demo",
    conflicts_with?: string[],
  ) => ({
    note_id,
    rel_path,
    project_id,
    title: `Σημείωση ${note_id}`,
    passage: "κείμενο της σημείωσης",
    valid_from: "2026-12-01T10:00:00.000Z",
    stale: false,
    search_mode: "keyword",
    score: { lexical: 0.5, exact_terms: 0, fused: 0.5, reason: "η λέξη βρέθηκε" },
    ...(conflicts_with === undefined ? {} : { conflicts_with }),
  });
  // stands in: the memory program that the command line runs (python/harness_memory). Only its search answer is given here; the
  // other operations of the port are not asked by this test, and they say so when they are asked.
  const programWith = (hits: unknown[]) => {
    const notAsked = async () => {
      throw new Error("this test asks the search only");
    };
    return {
      ...lab.ports,
      // stands in: the memory program, so that the hits it sends are the ones this test names; the page's own check of each hit is what is under test.
      site: {
        models: notAsked,
        changeModels: notAsked,
        soul: notAsked,
        writeSoul: notAsked,
        memorySearch: async () => ({ kind: "answered" as const, value: { mode: "keyword", hits } }),
        memoryNote: async () => ({ kind: "answered" as const, value: null }),
      },
    };
  };

  it("a hit from a private folder, of another project, or a conflict that names a private note is not shown, and its count is not shown", async () => {
    const hits = [
      hit("note-open", "10_episodic/open.md", "demo", ["note-secret"]),
      hit("note-secret", "10_episodic/private/secret.md"),
      hit("note-other", "10_episodic/other.md", "elsewhere"),
      hit("note-shared", "20_semantic/shared.md"),
    ];
    const server = await lab.serve({ ports: programWith(hits) });
    const whole = await Browser.signIn(server);
    const found = await whole.read<{
      items: { note_id: string; conflicts_with?: string[] }[];
      worker: { available: boolean };
    }>(`/memory/search?q=${encodeURIComponent("λέξη")}&project_id=demo`);
    expect(found.worker.available).toBe(true);
    expect(found.items.map((item) => item.note_id)).toEqual(["note-open", "note-shared"]);
    // The conflict names a note that is not shown, so it is not shown either: the page does not name a hidden note by its ID.
    expect(found.items[0]?.conflicts_with).toBeUndefined();
  });

  it("a hit that the program answers in another form is refused as unavailable, and no hit of it is shown", async () => {
    const server = await lab.serve({ ports: programWith([{ note_id: "note-broken" }]) });
    const whole = await Browser.signIn(server);
    const found = await whole.get(`/memory/search?q=${encodeURIComponent("λέξη")}&project_id=demo`);
    expect([found.status, codeOf(found)]).toEqual([503, "ERR_UNAVAILABLE"]);
    expect(found.text).not.toContain("note-broken");
  });
});

describe("the traces: the text of a span goes through the redactor", () => {
  it("a stored secret that a span holds in its attributes is not shown, and the answer holds what the redactor made of it", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const value = "trace-secret-value-7741";
    const set = await browser.change("POST", "/secrets", {
      command_id: "trace-secret-set-1",
      name: "trace-token",
      value,
    });
    expect(set.status).toBe(200);
    const openSystem = lab.ports.openSystem;
    expect(openSystem).toBeDefined();
    const system = await openSystem?.();
    if (system === undefined) throw new Error("the lab gives a system connection");
    await system.call("ledger.write_span", {
      trace_id: "trace-redact-1",
      name: "harness.tool.exec",
      start_ns: 1,
      end_ns: 2,
      status: "OK",
      attributes: { prompt: `use ${value} now`, nested: { list: [value] } },
      events: [],
    });
    // The marker is what the kernel's redactor makes of the value: the test does not guess it.
    const marker = (await system.call("trust.redact", { text: value })).text;
    expect(marker).not.toContain(value);
    const got = await browser.get("/traces/trace-redact-1");
    expect(got.status).toBe(200);
    expect(got.text).not.toContain(value);
    expect(got.text).toContain(marker);
    system.close?.();
  });
});
