/**
 * The memory, the secrets, the organs, the hardware, the tokenizer profiles and the traces (plan Appendix B and C). The kernel keeps
 * them. A memory note belongs to a project, and a session sees only the notes of its projects. A secret and an organ belong to the whole
 * person, so a session that is limited to some projects may not change them, and it never reads a secret back.
 */
import { createHash } from "node:crypto";
import { textIn } from "../body.ts";
import { ApiError, badRequest, notFound } from "../errors.ts";
import { idOf, read } from "../kernel.ts";
import { allows, type Session } from "../sessions.ts";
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
    const project_id = projectOf(c, session);
    const query = c.req.query("q");
    if (query === undefined || query.trim() === "" || [...query].length > LONGEST_QUERY)
      throw badRequest(`q has to be a text with 1 to ${LONGEST_QUERY} letters`);
    const for_ai = flagOf(c.req.query("for_ai"), "for_ai");
    const limit = limitIn(c.req.query("limit")) ?? DEFAULT_LIMIT;
    const hits = await read(session.kernel, (kernel) =>
      kernel.call("memory.fts_search", { project_id, query, for_ai, limit }),
    );
    return answer(c, { items: hits });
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
    const note = await noteOf(session, queryText(c, "note_id"));
    return answer(c, note);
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
    wholePerson(session);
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
    wholePerson(session);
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
    wholePerson(session);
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
    wholePerson(session);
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
    wholePerson(session);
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
    wholePerson(session);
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
    // A trace of another project is not listed, whatever the kernel gave; so a page may be short.
    return answer(c, {
      items: page.items.filter((one) => allows(session.grant, one.project_id ?? undefined)),
      next_cursor: page.next_cursor,
    });
  });

  route(app, server, "GET", "/api/v1/traces/:traceId", async (c) => {
    const trace_id = idOf(c.req.param("traceId") ?? "");
    const spans = await read(systemOf(server), (kernel) =>
      kernel.call("ledger.query_trace", { trace_id }),
    );
    return answer(c, { items: spans });
  });
}

/** The project a read is for. It is named, and a session that may not see it is told that there is no such project. */
function projectOf(c: Request, session: Session): string {
  const project_id = queryText(c, "project_id");
  if (project_id === undefined) throw badRequest("name the project_id");
  if (!allows(session.grant, project_id)) throw notFound();
  return project_id;
}

/** A note of a project that the session may see. Any other note is not there, as far as the session can tell. */
async function noteOf(session: Session, note_id: string | undefined) {
  if (note_id === undefined) throw badRequest("name the note_id");
  const note = await read(session.kernel, (kernel) => kernel.call("memory.get_note", { note_id }));
  if (!allows(session.grant, note.project_id)) throw notFound();
  return note;
}

/** A switch of the page in the query: true or false, and nothing else. */
function flagOf(value: string | undefined, name: string): boolean {
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw badRequest(`${name} has to be true or false`);
}

/** The secrets and the organs belong to the whole person: a session for some projects may not change them. */
function wholePerson(session: Session): void {
  if (session.grant.projects !== null)
    throw new ApiError(
      403,
      "ERR_NOT_FOR_PROJECT",
      "this session is for some projects only; a secret or an organ belongs to the whole person",
    );
}
