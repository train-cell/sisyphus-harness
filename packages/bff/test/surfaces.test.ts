/**
 * The memory, the secrets, the organs, the hardware, the tokenizer and the traces (plan Appendix B and C). The kernel is real. A secret is
 * written and dropped once for one command, and no answer of the server ever holds its value.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SiteMemory } from "../src/ports.ts";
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

describe("what the index says of the notes", () => {
  it("the map and the list of what waits read the files first, and an index that nobody could fill is not called empty", async () => {
    const other = async () => {
      throw new Error("this test asks for nothing else");
    };
    let answer: SiteMemory<null> = { kind: "answered", value: null };
    let reads = 0;
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the command line with a memory program that has no index and cannot make one. The real one makes it at once.
        site: {
          ...{ models: other, changeModels: other, soul: other, writeSoul: other },
          ...{ memorySearch: other, memoryNote: other },
          memoryReadFiles: async () => {
            reads += 1;
            return answer;
          },
        },
      },
    });
    const mine = await Browser.signIn(server, demo);
    const lists = ["/memory/galaxy?project_id=demo", "/memory/probation?project_id=demo"];
    for (const list of lists) expect((await mine.get(list)).status).toBe(200);
    expect(reads).toBe(2);
    answer = { kind: "unavailable", reason: "the memory program is not there" };
    for (const list of lists) {
      const said = await mine.get(list);
      expect([said.status, codeOf(said)]).toEqual([503, "ERR_UNAVAILABLE"]);
      expect(said.text).toContain("the memory program is not there");
    }
  });
});

describe("changes of a note", () => {
  it("without the site port, a correction, a forgetting and a rebuild answer unavailable before they read what they are given", async () => {
    const server = await lab.serve();
    const mine = await Browser.signIn(server, demo);
    const digest = "c".repeat(64);
    // The route needs the site port, and this lab has none: the answer is the same for a bad body and a good one.
    const corrected = await mine.change("POST", "/memory/notes/note-unknown-3/correct", {
      command_id: "note-correct-00",
      content_sha256: digest,
      layer: "elsewhere",
      title: "Title",
      body: "Body",
    });
    expect([corrected.status, codeOf(corrected)]).toEqual([501, "ERR_UNAVAILABLE"]);
    const forgotten = await mine.change("POST", "/memory/notes/note-unknown-3/forget", {
      command_id: "note-forget-00",
      content_sha256: digest,
    });
    expect([forgotten.status, codeOf(forgotten)]).toEqual([501, "ERR_UNAVAILABLE"]);
    // The index is the person's, not a project's: only a session of the whole person may rebuild it.
    const owner = await Browser.signIn(server);
    const rebuilt = await owner.change("POST", "/memory/rebuild", {
      command_id: "note-rebuild-00",
    });
    expect([rebuilt.status, codeOf(rebuilt)]).toEqual([501, "ERR_UNAVAILABLE"]);
  });

  it("with the site port but no memory program, a bad body is refused as bad, a good one answers unavailable, another project gets no success, and nothing changes", async () => {
    // stands in: the site port of the command line without its memory changes. Only the models, the soul and the search are named,
    // and none of them is asked by these changes, which answer before they would ask anything.
    const notAsked = async () => {
      throw new Error("this test asks no model, no soul and no memory change");
    };
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        site: {
          models: notAsked,
          changeModels: notAsked,
          soul: notAsked,
          writeSoul: notAsked,
          memorySearch: notAsked,
          memoryNote: notAsked,
        },
      },
    });
    const mine = await Browser.signIn(server, demo);
    const digest = "c".repeat(64);
    // A layer that is none of the four, and no text: refused before anything is asked.
    const badLayer = await mine.change("POST", "/memory/notes/note-unknown-3/correct", {
      command_id: "note-correct-01",
      content_sha256: digest,
      layer: "elsewhere",
      title: "Title",
      body: "Body",
    });
    expect([badLayer.status, codeOf(badLayer)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const noText = await mine.change("POST", "/memory/notes/note-unknown-3/correct", {
      command_id: "note-correct-02",
      content_sha256: digest,
      layer: "10_episodic",
      title: "Title",
      body: "   ",
    });
    expect([noText.status, codeOf(noText)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    // Well formed, but this server has no memory program for the change: the answer says so, and nothing is changed.
    const corrected = await mine.change("POST", "/memory/notes/note-unknown-3/correct", {
      command_id: "note-correct-03",
      content_sha256: digest,
      layer: "10_episodic",
      title: "Title",
      body: "Body",
    });
    expect([corrected.status, codeOf(corrected)]).toEqual([503, "ERR_UNAVAILABLE"]);
    const forgotten = await mine.change("POST", "/memory/notes/note-unknown-3/forget", {
      command_id: "note-forget-01",
      content_sha256: digest,
    });
    expect([forgotten.status, codeOf(forgotten)]).toEqual([503, "ERR_UNAVAILABLE"]);
    const owner = await Browser.signIn(server);
    const rebuilt = await owner.change("POST", "/memory/rebuild", {
      command_id: "note-rebuild-01",
    });
    expect([rebuilt.status, codeOf(rebuilt)]).toEqual([503, "ERR_UNAVAILABLE"]);
    // Another project's session gets no success either.
    const other = await Browser.signIn(server, elsewhere);
    const hidden = await other.change("POST", "/memory/notes/note-unknown-3/forget", {
      command_id: "note-forget-02",
      content_sha256: digest,
    });
    expect(hidden.status).toBeGreaterThanOrEqual(400);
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

  it("what was learned about the tokens of a model is worked out when the page asks, and no command is kept for it", async () => {
    const browser = await Browser.signIn(await lab.serve());
    const wish = { provider_id: "far", model_id: "played" };
    const told = await browser.change("POST", "/tokenizer/calibrate", wish);
    expect(told.status).toBe(200);
    expect(dataOf(told)).toMatchObject({
      ...wish,
      ...{ pairs: 0, is_ready: false, is_switched_on: false, in_use: false, why: "too_few" },
      ...{ worth_it: 0, worth: { near_full: 0, refused: 0, too_early: 0 } },
    });
    for (const wrong of [{ ...wish, model_id: "" }, { ...wish, provider_id: 7 }, { model_id: "x" }])
      expect((await browser.change("POST", "/tokenizer/calibrate", wrong)).status).toBe(400);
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
