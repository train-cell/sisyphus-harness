/**
 * The memory, the secrets, the organs, the hardware, the tokenizer profiles and the traces (plan Appendix B and C). The kernel keeps
 * them. A memory note belongs to a project, and a session sees only the notes of its projects. A secret and an organ belong to the whole
 * person: their rows say so (scope person), and a session for some projects is refused them in the router.
 */
import { createHash } from "node:crypto";
import { type ContractTypes, contractSchemas } from "@harness/protocol";
import { textIn } from "../body.ts";
import { ApiError, badRequest, notFound } from "../errors.ts";
import { idOf, read } from "../kernel.ts";
import { allows, type Session } from "../sessions.ts";
import { NEEDS } from "../table.ts";
import { changeOnce, pageOf } from "./evolve.ts";
import { idIn } from "./runs.ts";
import { limitIn, queryText, systemOf } from "./sessions.ts";
import { type App, answer, type Request, route, type Server } from "./web.ts";

const LONGEST_NAME = 200;
const LONGEST_QUERY = 500;
const LONGEST_REASON = 500;
const LONGEST_SECRET = 8_192;
const DEFAULT_LIMIT = 20;

export function surfaceRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/memory/search", async (c, session) => {
    const project = projectOf(c, session, "project");
    const query = c.req.query("q");
    if (query === undefined || query.trim() === "" || [...query].length > LONGEST_QUERY)
      throw badRequest(`q has to be a text with 1 to ${LONGEST_QUERY} letters`);
    const mode = modeIn(c.req.query("mode"));
    const limit = limitIn(c.req.query("limit")) ?? DEFAULT_LIMIT;
    const site = server.ports.site;
    const asked =
      site?.memorySearch === undefined
        ? null
        : await site.memorySearch({ project, query, mode, limit });
    if (asked?.kind === "answered")
      return answer(c, {
        mode: asked.value.mode,
        worker: { available: true, reason: null },
        items: await redactedHits(server, visibleHits(asked.value.hits, project)),
      });
    // Without the memory program the kernel's own full-text search still answers, and the page says why the program did not.
    const reason = asked === null ? NEEDS.site : asked.reason;
    const hits = await read(session.kernel, (kernel) =>
      kernel.call("memory.fts_search", { project_id: project, query, for_ai: true, limit }),
    );
    return answer(c, {
      mode: "keyword",
      worker: { available: false, reason },
      items: await redactedHits(server, visibleHits(hits, project)),
    });
  });

  route(app, server, "GET", "/api/v1/memory/galaxy", async (c, session) => {
    const project_id = queryText(c, "project_id");
    if (project_id === undefined)
      throw badRequest("project_id has to be given: the galaxy is the notes of one project");
    if (!allows(session.grant, project_id)) throw notFound();
    const raw = c.req.query("limit");
    if (raw !== undefined && (!/^[1-9]\d{0,3}$/.test(raw) || Number(raw) > 2000))
      throw badRequest("limit has to be a whole number from 1 to 2000");
    const limit = raw === undefined ? undefined : Number(raw);
    // The answer carries what the kernel left out (left_out, edges_left_out): the page says so, it does not guess.
    return answer(
      c,
      await read(session.kernel, (kernel) =>
        kernel.call("memory.graph", { project_id, ...(limit === undefined ? {} : { limit }) }),
      ),
    );
  });

  route(app, server, "GET", "/api/v1/memory/note", async (c, session) => {
    const project = projectOf(c, session, "project");
    const path = queryText(c, "path");
    // A path that is not a note of a layer, or that is in a private folder, gets the answer of a path that is not there.
    if (path === undefined || !notePathOk(path)) throw notFound();
    const site = server.ports.site;
    if (site?.memorySync === undefined || site.memoryNote === undefined)
      throw new ApiError(503, "ERR_UNAVAILABLE", NEEDS.site);
    const synced = await site.memorySync();
    if (synced.kind === "unavailable") throw new ApiError(503, "ERR_UNAVAILABLE", synced.reason);
    // The kernel's galaxy gives the ID of the note at this path; the memory program reads the note itself.
    const graph = await read(session.kernel, (kernel) =>
      kernel.call("memory.graph", { project_id: project, limit: GALAXY_LIMIT }),
    );
    const node = graph.nodes.find((found) => found.rel_path === path && found.ai_visible);
    if (node === undefined) {
      if (graph.left_out > 0)
        throw new ApiError(
          503,
          "ERR_UNAVAILABLE",
          "the project has more notes than the page looks through, so this one cannot be found by its path",
        );
      throw notFound();
    }
    const found = await site.memoryNote(project, node.note_id);
    if (found.kind === "unavailable") throw new ApiError(503, "ERR_UNAVAILABLE", found.reason);
    if (found.value === null || found.value.rel_path !== path) throw notFound();
    // The text of the note (its title, its header and its body) goes through the redactor, as every text that leaves the server.
    return answer(c, await redactedValue(server, found.value));
  });

  route(app, server, "GET", "/api/v1/memory/probation", async (c, session) => {
    const project_id = projectOf(c, session);
    const page = await read(session.kernel, (kernel) =>
      kernel.call("memory.list_probation", { project_id, ...pageOf(c) }),
    );
    return answer(c, page);
  });

  route(app, server, "POST", "/api/v1/memory/probation/:id/approve", async (c, session, input) => {
    const note_id = idOf(idIn(c));
    const content_sha256 = textIn(input.fields, "content_sha256", 64);
    await noteOf(session, note_id);
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "memory.approve_probation",
        { note_id, content_sha256 },
        "note-approve",
      ),
    );
  });

  route(app, server, "POST", "/api/v1/memory/probation/:id/reject", async (c, session, input) => {
    const note_id = idOf(idIn(c));
    const content_sha256 = textIn(input.fields, "content_sha256", 64);
    const reason = textIn(input.fields, "reason", LONGEST_REASON);
    await noteOf(session, note_id);
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "memory.reject_probation",
        { note_id, content_sha256, reason },
        "note-reject",
      ),
    );
  });

  route(app, server, "POST", "/api/v1/secrets", async (c, session, input) => {
    const name = textIn(input.fields, "name", LONGEST_NAME);
    const value = textIn(input.fields, "value", LONGEST_SECRET);
    // The kernel does not repeat a secret, so the command is kept here. Its fingerprint holds the digest of the value, never the value.
    const digest = createHash("sha256").update(value).digest("hex");
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "trust.secret_set",
        { name, value },
        "secret-set",
        false,
        { name, value_sha256: digest },
      ),
    );
  });

  route(app, server, "DELETE", "/api/v1/secrets/:name", async (c, session, input) => {
    const name = textIn({ name: c.req.param("name") ?? "" }, "name", LONGEST_NAME);
    return answer(
      c,
      await changeOnce(server, session, input, "trust.secret_delete", { name }, "secret-delete"),
    );
  });

  route(app, server, "GET", "/api/v1/organs", async (c, session) => {
    const page = await read(session.kernel, (kernel) =>
      kernel.call("store.list_organs", pageOf(c)),
    );
    return answer(c, page);
  });

  route(app, server, "POST", "/api/v1/organs/:id/enable", async (c, session, input) => {
    const artifact_id = idOf(idIn(c));
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "store.enable_organ",
        { artifact_id },
        "organ-enable",
      ),
    );
  });

  route(app, server, "POST", "/api/v1/organs/:id/disable", async (c, session, input) => {
    const artifact_id = idOf(idIn(c));
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "store.disable_organ",
        { artifact_id },
        "organ-disable",
      ),
    );
  });

  route(app, server, "POST", "/api/v1/organs/:id/archive", async (c, session, input) => {
    const artifact_id = idOf(idIn(c));
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "store.archive_organ",
        { artifact_id },
        "organ-archive",
      ),
    );
  });

  route(app, server, "POST", "/api/v1/organs/:id/restore", async (c, session, input) => {
    const artifact_id = idOf(idIn(c));
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "store.restore_organ",
        { artifact_id },
        "organ-restore",
      ),
    );
  });

  route(app, server, "GET", "/api/v1/hardware/status", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("ability.hardware", {}))),
  );

  route(app, server, "GET", "/api/v1/hooks", async (c) => {
    const site = server.ports.site;
    if (site?.hooks === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.site);
    return answer(c, await site.hooks());
  });

  route(app, server, "GET", "/api/v1/tokenizer/status", async (c) => {
    const list = await read(systemOf(server), (kernel) =>
      kernel.call("tokenizer.list_profiles", {}),
    );
    return answer(c, { items: list.profiles });
  });

  route(app, server, "GET", "/api/v1/traces", async (c, session) => {
    const project_id = queryText(c, "project_id");
    if (project_id !== undefined && !allows(session.grant, project_id)) throw notFound();
    const page = await read(systemOf(server), (kernel) =>
      kernel.call("ledger.list_traces", {
        ...(project_id === undefined ? {} : { project_id }),
        ...pageOf(c),
      }),
    );
    // A trace of another project is not listed, whatever the kernel gave; so a page may be short. The name of a trace is text too.
    const shown = page.items.filter((one) => allows(session.grant, one.project_id ?? undefined));
    return answer(c, {
      items: await Promise.all(
        shown.map(async (one) => ({ ...one, name: await redactedIn(server, one.name) })),
      ),
      next_cursor: page.next_cursor,
    });
  });

  route(app, server, "GET", "/api/v1/traces/:traceId", async (c) => {
    const trace_id = idOf(c.req.param("traceId") ?? "");
    const spans = await read(systemOf(server), (kernel) =>
      kernel.call("ledger.query_trace", { trace_id }),
    );
    // The attributes of a span hold text (a prompt, a tool's output): every string of them goes through the kernel's redactor.
    return answer(c, {
      items: await Promise.all(
        spans.map(async (span) => ({
          ...span,
          attributes: await redactedValue(server, span.attributes),
        })),
      ),
    });
  });
}

/** A text that leaves the page with the stored secret values replaced by the kernel's redactor (`trust.redact`). */
async function redactedIn(server: Server, text: string): Promise<string> {
  const clean = await read(systemOf(server), (kernel) => kernel.call("trust.redact", { text }));
  return clean.text;
}

/** The hits with their title and passage redacted: the text that a hit shows is text that leaves the server. */
async function redactedHits(server: Server, hits: readonly MemoryHit[]): Promise<MemoryHit[]> {
  return Promise.all(
    hits.map(async (hit) => ({
      ...hit,
      title: await redactedIn(server, hit.title ?? ""),
      passage: await redactedIn(server, hit.passage),
    })),
  );
}

/** Every string inside a value, redacted. The shape of the value and its other members stay as they are. */
async function redactedValue(server: Server, value: unknown): Promise<unknown> {
  if (typeof value === "string") return redactedIn(server, value);
  if (Array.isArray(value)) return Promise.all(value.map((item) => redactedValue(server, item)));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      await Promise.all(
        Object.entries(value).map(async ([key, item]) => [key, await redactedValue(server, item)]),
      ),
    );
  return value;
}

/** The project a read is for. It is named, and a session that may not see it is told that there is no such project. */
function projectOf(c: Request, session: Session, name = "project_id"): string {
  const project_id = queryText(c, name);
  if (project_id === undefined) throw badRequest(`name the ${name}`);
  if (!allows(session.grant, project_id)) throw notFound();
  return project_id;
}

const MODES: readonly string[] = ["auto", "keyword", "hybrid", "deep"];
const GALAXY_LIMIT = 2000;
const LAYER_FOLDERS: readonly string[] = [
  "00_working",
  "10_episodic",
  "20_semantic",
  "30_procedural",
];

/** The way the search is made: the memory program picks the steps by itself when none is named (`auto`). */
function modeIn(value: string | undefined): string {
  if (value === undefined) return "auto";
  if (MODES.includes(value)) return value;
  throw badRequest(`mode has to be one of ${MODES.join(", ")}`);
}

/**
 * A folder that is private, as the memory program names it: `private`, with any marks on its letters and in any case. A note in such a
 * folder, or a note that asks to stay away from the AI, is never shown; the program does not index it, and the page checks it again.
 */
function isPrivateFolder(name: string): boolean {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").trim().toLowerCase() === "private";
}

/** A path of a note as the memory program names it: a Markdown file in a layer folder, with no private folder and no hidden name. */
function notePathOk(path: string): boolean {
  const parts = path.split("/");
  const folders = parts.slice(0, -1);
  const name = parts[parts.length - 1] ?? "";
  return (
    parts.length >= 2 &&
    parts.length <= 9 &&
    LAYER_FOLDERS.includes(parts[0] ?? "") &&
    parts.every((part) => part !== "" && part !== "." && part !== ".." && !part.includes("\\")) &&
    !parts.some((part) => part.startsWith(".")) &&
    !folders.some(isPrivateFolder) &&
    name.toLowerCase().endsWith(".md")
  );
}

/**
 * The hits a page may show: each one checked against the kernel's contract, of the project asked, and outside private folders. A
 * `conflicts_with` is shown only when every note in it is shown too, so that no hidden note is named by its ID.
 */
type MemoryHit = ContractTypes["MemoryHit"];

function visibleHits(hits: readonly unknown[], project: string): MemoryHit[] {
  const checked = hits.map((hit) => {
    const found = contractSchemas.MemoryHit.safeParse(hit);
    if (!found.success)
      throw new ApiError(503, "ERR_UNAVAILABLE", "the memory answered a hit in another form");
    return found.data;
  });
  const shown = checked.filter(
    (hit) =>
      hit.project_id === project && !hit.rel_path.split("/").slice(0, -1).some(isPrivateFolder),
  );
  const ids = new Set(shown.map((hit) => hit.note_id));
  return shown.map((hit) =>
    hit.conflicts_with === undefined || hit.conflicts_with.every((id) => ids.has(id))
      ? hit
      : { ...hit, conflicts_with: undefined },
  );
}

/** A note of a project that the session may see. Any other note is not there, as far as the session can tell. */
async function noteOf(session: Session, note_id: string | undefined) {
  if (note_id === undefined) throw badRequest("name the note_id");
  const note = await read(session.kernel, (kernel) => kernel.call("memory.get_note", { note_id }));
  if (!allows(session.grant, note.project_id)) throw notFound();
  return note;
}
