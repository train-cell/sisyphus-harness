/**
 * The memory, the secrets, the organs, the hardware, the tokenizer profiles and the traces (plan Appendix B and C). The kernel keeps
 * them. A memory note belongs to a project, and a session sees only the notes of its projects. A secret and an organ belong to the whole
 * person: their rows say so (scope person), and a session for some projects is refused them in the router.
 */
import { createHash } from "node:crypto";
import { type ContractTypes, contractSchemas, type KernelClient } from "@harness/protocol";
import { type Fields, textIn } from "../body.ts";
import { briefly } from "../briefly.ts";
import { ApiError, apiErrorOf, badRequest, notFound } from "../errors.ts";
import { change, idOf, read } from "../kernel.ts";
import type { SiteMemoryChange, SiteOrganWish } from "../ports.ts";
import { limitIn, oneOf, pageOf, queryText } from "../query.ts";
import { allows, type Session } from "../sessions.ts";
import { NEEDS } from "../table.ts";
import type { HardwareStatus } from "../wire.ts";
import { changeOnce } from "./evolve.ts";
import { idIn } from "./runs.ts";
import { systemOf } from "./sessions.ts";
import { of } from "./setup.ts";
import { type App, answer, type Input, type Request, route, type Server } from "./web.ts";

/** How long one reading of the computer and of the models serves every page that asks (plan §15). */
const HARDWARE_FRESH_MS = 2_000;
const LONGEST_NAME = 200;
const LONGEST_QUERY = 500;
const LONGEST_REASON = 500;
const LONGEST_SECRET = 8_192;
const DEFAULT_LIMIT = 20;
const LONGEST_TITLE = 200;
const LONGEST_BODY = 20_000;
const MOST_TAGS = 20;

export function surfaceRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/memory/search", async (c, session) => {
    const project = projectOf(c, session);
    const query = c.req.query("q");
    if (query === undefined || query.trim() === "" || [...query].length > LONGEST_QUERY)
      throw badRequest(`q has to be a text with 1 to ${LONGEST_QUERY} letters`);
    // The memory program picks the steps by itself when none is named (`auto`).
    const mode = oneOf(c, "mode", MODES) ?? "auto";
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
        items: visibleHits(asked.value.hits, project),
      });
    // Without the memory program the kernel's own full-text search still answers, and the page says why the program did not.
    const reason = asked === null ? NEEDS.site : asked.reason;
    const hits = await read(session.kernel, (kernel) =>
      kernel.call("memory.fts_search", { project_id: project, query, for_ai: true, limit }),
    );
    return answer(c, {
      mode: "keyword",
      worker: { available: false, reason },
      items: visibleHits(hits, project),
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
      await fromIndex(
        server,
        session,
        (kernel) =>
          kernel.call("memory.graph", { project_id, ...(limit === undefined ? {} : { limit }) }),
        ({ nodes }) => nodes.length === 0,
      ),
    );
  });

  route(app, server, "GET", "/api/v1/memory/note", async (c, session) => {
    const project = projectOf(c, session);
    const path = queryText(c, "path");
    // A path that is not a note of a layer, or that is in a private folder, gets the answer of a path that is not there.
    if (path === undefined || !notePathOk(path)) throw notFound();
    const site = server.ports.site;
    if (site?.memoryNote === undefined) throw new ApiError(503, "ERR_UNAVAILABLE", NEEDS.site);
    const found = await site.memoryNote(project, path);
    if (found.kind === "unavailable") throw new ApiError(503, "ERR_UNAVAILABLE", found.reason);
    if (found.value === null || found.value.rel_path !== path) throw notFound();
    return answer(c, found.value);
  });

  route(app, server, "GET", "/api/v1/memory/probation", async (c, session) => {
    const project_id = projectOf(c, session);
    return answer(
      c,
      await fromIndex(
        server,
        session,
        (kernel) => kernel.call("memory.list_probation", { project_id, ...pageOf(c) }),
        ({ items }) => items.length === 0,
      ),
    );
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

  route(app, server, "POST", "/api/v1/memory/notes/:id/correct", async (c, session, input) => {
    const note_id = idOf(idIn(c));
    const content_sha256 = textIn(input.fields, "content_sha256", 64);
    const layer = layerIn(input.fields);
    const title = textIn(input.fields, "title", LONGEST_TITLE);
    const body = textIn(input.fields, "body", LONGEST_BODY);
    const tags = tagsIn(input.fields);
    return answer(
      c,
      await server.commands.once(
        session,
        input.commandId,
        { act: "note-correct", note_id, content_sha256, layer, title, body, tags },
        "stays",
        async () => {
          const correct = portOf(server.ports.site?.memoryCorrect);
          // The program reads the files first: a note that changed since the page read it is seen as changed, and not corrected.
          await server.ports.site?.memoryReadFiles?.();
          const note = await sameNoteAs(session, note_id, content_sha256);
          return doneOf(
            await correct(note_id, {
              project: note.project_id,
              layer: LAYER_NAMES[layer] ?? "",
              title,
              body,
              tags,
            }),
          );
        },
      ),
    );
  });

  route(app, server, "POST", "/api/v1/memory/notes/:id/forget", async (c, session, input) => {
    const note_id = idOf(idIn(c));
    const content_sha256 = textIn(input.fields, "content_sha256", 64);
    return answer(
      c,
      await server.commands.once(
        session,
        input.commandId,
        { act: "note-forget", note_id, content_sha256 },
        "stays",
        async () => {
          const forget = portOf(server.ports.site?.memoryForget);
          await server.ports.site?.memoryReadFiles?.();
          await sameNoteAs(session, note_id, content_sha256);
          return doneOf(await forget(note_id));
        },
      ),
    );
  });

  route(app, server, "POST", "/api/v1/memory/rebuild", async (c, session, input) => {
    return answer(
      c,
      await server.commands.once(
        session,
        input.commandId,
        { act: "memory-rebuild" },
        "stays",
        async () => {
          const rebuild = portOf(server.ports.site?.memoryRebuild);
          return { items: doneOf(await rebuild()) };
        },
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

  // The organs of the page: the kernel's list, and beside it the plugins as the terminal's `plugins` command accounts them (R27).
  route(app, server, "GET", "/api/v1/organs", async (c, session) => {
    const page = await read(session.kernel, (kernel) =>
      kernel.call("store.list_organs", pageOf(c)),
    );
    const plugins =
      server.ports.site?.organsView === undefined
        ? { kind: "unavailable" as const, reason: NEEDS.site }
        : await of(server, "organsView")(c.req.query("language") === "el" ? "el" : "en");
    return answer(c, { ...page, plugins });
  });

  // Turning on, putting away and bringing back are acts of the terminal's engine: it moves the files and writes the account of the plugin
  // anew, so its 30 days begin where they have to. It looks itself whether the plugin is pinned or at work, right before it acts.
  const wishOf = (c: Request, act: SiteOrganWish["act"], input: Input): SiteOrganWish => ({
    organ_id: idOf(idIn(c)),
    act,
    command_id: input.commandId,
    language: c.req.query("language") === "el" ? "el" : "en",
  });
  const moveOnce = <T>(session: Session, wish: SiteOrganWish, act: () => Promise<T>): Promise<T> =>
    server.commands.once(
      session,
      wish.command_id,
      { act: `organ-${wish.act}`, organ_id: wish.organ_id },
      "asks",
      act,
    );
  const moved = async (wish: SiteOrganWish) => {
    const done = await of(server, "moveOrgan")(wish);
    if (done.kind === "moved") {
      const { organ_id, before, after } = done;
      return { organ_id, before, after };
    }
    if (done.code === "ERR_NOT_FOUND") throw notFound();
    throw new ApiError(409, done.code, done.text);
  };

  route(app, server, "POST", "/api/v1/organs/:id/enable", async (c, session, input) => {
    const wish = wishOf(c, "enable", input);
    const { organ_id: artifact_id, command_id } = wish;
    const isOn = await moveOnce(session, wish, async () => {
      // A server that has no command line around it asks the kernel alone.
      if (server.ports.site?.moveOrgan === undefined)
        return change(session.kernel, (kernel) =>
          kernel.call("store.enable_organ", { command_id, artifact_id }),
        );
      await moved(wish);
      return { artifact_id, restored: true };
    });
    return answer(c, isOn);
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

  for (const act of ["archive", "restore"] as const)
    route(app, server, "POST", `/api/v1/organs/:id/${act}`, async (c, session, input) => {
      const wish = wishOf(c, act, input);
      return answer(c, await moveOnce(session, wish, () => moved(wish)));
    });

  // Every open page asks for this every two seconds. One reading serves all of them that ask within that time.
  const hardwareNow = briefly(
    HARDWARE_FRESH_MS,
    async (session: Session): Promise<HardwareStatus> => {
      // What was measured once, and how the computer is at this moment, with the owner's models.
      const [measured, { machine, free_bytes }] = await read(session.kernel, (kernel) =>
        Promise.all([
          kernel.call("ability.hardware", {}),
          kernel.call("kernel.resource_status", {}),
        ]),
      );
      // A file of models with a mistake in it takes the models away, and not the memory, the heat and the disk.
      // intentionally ignored: the page of the models says what is wrong with the file
      const models = (await server.ports.modelsNow?.().catch(() => null)) ?? null;
      return { ...measured, machine, free_bytes, models };
    },
  );
  route(app, server, "GET", "/api/v1/hardware/status", async (c, session) =>
    answer(c, await hardwareNow(session)),
  );

  route(app, server, "GET", "/api/v1/hooks", async (c) => {
    const site = server.ports.site;
    if (site?.hooks === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.site);
    return answer(c, await site.hooks());
  });

  route(app, server, "GET", "/api/v1/permissions", async (c) => {
    const site = server.ports.site;
    if (site?.permissions === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.site);
    return answer(c, await site.permissions());
  });

  route(app, server, "GET", "/api/v1/folder", async (c) => {
    const { folder } = server.ports.site ?? {};
    if (folder === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.site);
    return answer(c, { asks: await folder() });
  });
  route(app, server, "POST", "/api/v1/folder", async (c, session, input) => {
    const { answerFolder } = server.ports.site ?? {};
    if (answerFolder === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.site);
    const sha256 = textIn(input.fields, "sha256", 64);
    const word = input.fields.answer;
    if (word !== "yes" && word !== "no") throw badRequest("answer has to be yes or no");
    const did = { act: "folder", sha256, word };
    const asks = await server.commands.once(session, input.commandId, did, "stays", async () => {
      const kept = await answerFolder(sha256, word);
      if (kept === null)
        throw new ApiError(
          409,
          "ERR_STALE_BASE",
          "the folder starts something else by now. Read it again",
        );
      return kept;
    });
    return answer(c, { asks });
  });

  route(app, server, "GET", "/api/v1/tokenizer/status", async (c) => {
    const list = await read(systemOf(server), (kernel) =>
      kernel.call("tokenizer.list_profiles", {}),
    );
    return answer(c, { items: list.profiles });
  });

  route(app, server, "POST", "/api/v1/tokenizer/calibrate", async (c, _session, input) => {
    const wish = {
      provider_id: textIn(input.fields, "provider_id", LONGEST_NAME),
      model_id: textIn(input.fields, "model_id", LONGEST_NAME),
    };
    return answer(
      c,
      await read(systemOf(server), (kernel) => kernel.call("tokenizer.calibrate_drift", wish)),
    );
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
    const items = page.items.filter((one) => allows(session.grant, one.project_id ?? undefined));
    return answer(c, { items, next_cursor: page.next_cursor });
  });

  route(app, server, "GET", "/api/v1/traces/:traceId", async (c, session) => {
    const trace_id = idOf(c.req.param("traceId") ?? "");
    // One run is one trace. A session for some projects sees the trace of its own runs only, and a trace that is no run of
    // theirs is not found; the spans are read after that check.
    if (session.grant.projects !== null) {
      const { contract } = await read(systemOf(server), (kernel) =>
        kernel.call("run.get", { run_id: trace_id }),
      );
      if (!allows(session.grant, contract.project.project_id)) throw notFound();
    }
    // More than 4 MiB of spans are kept as a blob, and what the kernel keeps for a program that works for no run belongs to `home`.
    const spans = await read(systemOf(server), (kernel) =>
      kernel.call(
        "ledger.query_trace",
        { trace_id },
        { resolveLargeAnswer: { projectId: "home" } },
      ),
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

/**
 * An answer from the index of the notes. The memory program reads the files first, as a search does: without that the index is empty until
 * somebody has searched. When the program could not read them, an empty answer says nothing about the notes, so the reason is said instead.
 */
async function fromIndex<T>(
  server: Server,
  session: Session,
  ask: (kernel: KernelClient) => Promise<T>,
  isEmpty: (found: T) => boolean,
): Promise<T> {
  const files = await server.ports.site?.memoryReadFiles?.();
  const found = await read(session.kernel, ask);
  if (files?.kind === "unavailable" && isEmpty(found))
    throw new ApiError(503, "ERR_UNAVAILABLE", files.reason);
  return found;
}

const MODES = ["auto", "keyword", "hybrid", "deep"] as const;
const LAYER_FOLDERS: readonly string[] = [
  "00_working",
  "10_episodic",
  "20_semantic",
  "30_procedural",
];
// The name the memory program keeps a note under, for the folder the page reads from the path of the note.
const LAYER_NAMES: Readonly<Record<string, string>> = {
  "00_working": "working",
  "10_episodic": "episodic",
  "20_semantic": "semantic",
  "30_procedural": "procedural",
};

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

/** A port of a change of the memory. Without it the change answers unavailable, with the reason, and changes nothing. */
function portOf<T>(port: T | undefined): T {
  if (port === undefined) throw new ApiError(503, "ERR_UNAVAILABLE", NEEDS.site);
  return port;
}

/** What the program answered: the value, or the failure with the program's code. Unavailable is a state, never a success. */
function doneOf<T>(change: SiteMemoryChange<T>): T {
  if (change.kind === "done") return change.value;
  if (change.kind === "unavailable") throw new ApiError(503, "ERR_UNAVAILABLE", change.reason);
  const failure = Object.assign(new Error(change.message), { code: change.code });
  throw apiErrorOf(failure);
}

/**
 * The note as the kernel has it now, when it is still the text that the page read (its digest). A note that changed meanwhile is
 * refused as changed: nothing is decided on a text that the person has not seen.
 */
async function sameNoteAs(session: Session, note_id: string, content_sha256: string) {
  const note = await noteOf(session, note_id);
  if (note.content_sha256 !== content_sha256)
    throw new ApiError(409, "ERR_STALE_BASE", "the note changed since you looked at it", "safe");
  return note;
}

/** The layer of a note as its folder names it: one of the four. */
function layerIn(fields: Fields): string {
  const value = fields.layer;
  if (typeof value !== "string" || !LAYER_FOLDERS.includes(value))
    throw badRequest("layer has to be one of the four layers of the memory");
  return value;
}

/** The tags of a note: a list of at most twenty words, each with 1 to 64 letters. Absent means none. */
function tagsIn(fields: Fields): string[] {
  const value = fields.tags;
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > MOST_TAGS ||
    !value.every((tag) => typeof tag === "string" && tag.trim() !== "" && [...tag].length <= 64)
  )
    throw badRequest(`tags has to be a list of at most ${MOST_TAGS} words of 1 to 64 letters`);
  return value as string[];
}

/** A note of a project that the session may see. Any other note is not there, as far as the session can tell. */
async function noteOf(session: Session, note_id: string | undefined) {
  if (note_id === undefined) throw badRequest("name the note_id");
  const note = await read(session.kernel, (kernel) => kernel.call("memory.get_note", { note_id }));
  if (!allows(session.grant, note.project_id)) throw notFound();
  return note;
}
