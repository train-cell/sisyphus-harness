/**
 * The memory, the secrets, the organs, the hardware, the tokenizer and the traces (plan Appendix B and C). The kernel is real. A secret is
 * written and dropped once for one command, and no answer of the server ever holds its value.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    const found = await whole.read<{ items: unknown[] }>(
      "/memory/search?q=anything&project_id=demo",
    );
    expect(Array.isArray(found.items)).toBe(true);
    const other = await Browser.signIn(server, elsewhere);
    const hidden = await other.get("/memory/search?q=anything&project_id=demo");
    expect([hidden.status, codeOf(hidden)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("a note that the kernel does not have is not made up, and a session sees no note of a project it may not see", async () => {
    const server = await lab.serve();
    const whole = await Browser.signIn(server);
    const missing = await whole.get("/memory/note?note_id=note-unknown-1");
    expect(missing.status).toBeGreaterThanOrEqual(400);
    const other = await Browser.signIn(server, elsewhere);
    const hidden = await other.get("/memory/note?note_id=note-unknown-1");
    expect(hidden.status).toBeGreaterThanOrEqual(400);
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
    const status = await browser.read<{ is_damaged: boolean; limits: unknown }>("/hardware/status");
    expect(typeof status.is_damaged).toBe("boolean");
    expect(status.limits).toBeDefined();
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
