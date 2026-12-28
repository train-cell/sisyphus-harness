/**
 * Sessions: the list, one session, a new one, a message to it, and a stop of its run (plan Appendix C). The kernel keeps the sessions
 * in its ledger, which belongs to the system principal. A server without that connection, or without the port for a message, says so.
 */
import { NO_MODEL } from "../accounts.ts";
import { textIn } from "../body.ts";
import { namesOf } from "../conversation-names.ts";
import { ApiError, badRequest, notFound } from "../errors.ts";
import { change, idOf, read, runFor } from "../kernel.ts";
import { phoneSession } from "../phone-view.ts";
import { ProjectNames } from "../project-names.ts";
import { limitIn, newestOf, optional, queryText, USUAL_LISTED } from "../query.ts";
import { allows, type KernelLine, type Session } from "../sessions.ts";
import { cursorIn } from "../stream/sse.ts";
import { NEEDS } from "../table.ts";
import type { NamedSession, PhoneSessions, SessionList } from "../wire.ts";
import { actsNow } from "./acting.ts";
import { wordsIn } from "./message-words.ts";
import { idIn, messageModeIn, modeIn, reasonIn, requireRevision, stream, talkOf } from "./runs.ts";
import { type App, answer, route, type Server } from "./web.ts";

/** The kernel lists no more. */
const MOST_LISTED = 500;
const LONGEST_TEXT = 200_000;
const LONGEST_NAME = 200;
/** The longest name of a conversation, in letters. The terminal refuses a longer one as well (`MOST_LETTERS` in the names of the CLI). */
const LONGEST_CONVERSATION_NAME = 60;

export function sessionRoutes(app: App, server: Server): void {
  const projects = new ProjectNames();
  route(app, server, "GET", "/api/v1/sessions", async (c, session) => {
    const out = (await server.ports.archived?.()) ?? new Set<string>();
    const { shown, has_more } = await newestOf(
      {
        grant: session.grant,
        project: queryText(c, "project_id"),
        limit: limitIn(c.req.query("limit")) ?? USUAL_LISTED,
      },
      (one: { readonly updated_at: string }) => one.updated_at,
      async (project) => {
        const asked = { limit: MOST_LISTED, ...optional("project_id", project) };
        const { sessions } = await read(systemOf(server), (kernel) =>
          kernel.call("ledger.session_list", asked),
        );
        // Nobody has talked in the session of a trial or of an account, so it takes no place of one that a person knows. Only the job works in the
        // conversation of a job: a message there is refused, and what a job does is not for a phone. A question beside a task (`/aside` in
        // the terminal) has such an ID.
        return sessions.filter(
          ({ surface, session_id, model_profile }) =>
            surface !== "eval" &&
            model_profile !== NO_MODEL &&
            !session_id.startsWith("aside-") &&
            !out.has(session_id) &&
            (session.device === null || surface !== "cron"),
        );
      },
    );
    const names = await namesOf(server);
    const named: NamedSession[] = shown.map((one) => ({
      ...one,
      name: names.get(one.session_id) ?? null,
    }));
    if (session.device !== null) {
      const phone = [];
      for (const one of named)
        phone.push(phoneSession(one, await projects.ofConversation(session, one)));
      const known: PhoneSessions = { sessions: phone, has_more };
      return answer(c, known);
    }
    const list: SessionList = { sessions: named, has_more };
    return answer(c, list);
  });

  route(app, server, "POST", "/api/v1/sessions", async (c, session, input) => {
    const project_id = textIn(input.fields, "project_id", LONGEST_NAME);
    if (!allows(session.grant, project_id)) throw notFound();
    const mode = modeIn(input.fields.mode);
    const model_profile = textIn(input.fields, "model_profile", LONGEST_NAME);
    const worktree_path =
      input.fields.worktree === undefined ? null : textIn(input.fields, "worktree", 4096);
    const created = await change(systemOf(server), (kernel) =>
      kernel.call("ledger.session_create", {
        command_id: input.commandId,
        surface: "studio",
        mode,
        model_profile,
        project_id,
        worktree_path,
      }),
    );
    return answer(c, created, 201);
  });

  route(app, server, "GET", "/api/v1/sessions/:id", async (c, session) => {
    const record = await sessionFor(server, session, idOf(idIn(c)));
    const names = await namesOf(server);
    const named: NamedSession = { ...record, name: names.get(record.session_id) ?? null };
    return answer(c, named);
  });

  // A name is the person's own, and the person gives it at the computer. A phone only reads, so it may not change one.
  route(app, server, "PUT", "/api/v1/sessions/:id/name", async (c, session, input) => {
    const record = await sessionFor(server, session, idOf(idIn(c)));
    if (session.device !== null)
      throw new ApiError(
        403,
        "ERR_DENIED",
        "this phone only reads. A name is given at the computer",
      );
    const names = server.ports.names;
    if (names === undefined)
      throw new ApiError(
        501,
        "ERR_UNAVAILABLE",
        "this server keeps no names of conversations; the command that starts it gives one",
      );
    const { session_id } = record;
    // An empty name takes the name away, as `sessions name --remove` does in the terminal.
    if (input.fields.name === "") {
      await names.take(session_id);
      return answer(c, { session_id, name: null });
    }
    const given = await names.give(
      session_id,
      textIn(input.fields, "name", LONGEST_CONVERSATION_NAME),
    );
    if ("refused" in given) throw badRequest(given.refused);
    return answer(c, { session_id, name: given.name });
  });

  route(app, server, "GET", "/api/v1/sessions/:id/events", async (c, session) => {
    const record = await sessionFor(server, session, idOf(idIn(c)));
    const run_id = await oneRunOf(session, record.session_id);
    return stream(server, session, run_id, cursorIn(c.req.header("last-event-id")));
  });

  route(app, server, "POST", "/api/v1/sessions/:id/messages", async (c, session, input) => {
    const record = await sessionFor(server, session, idOf(idIn(c)));
    // A message starts a run, so a phone that only reads may not send one: only a phone that answers for the owner may. The mark is read
    // from the kernel now: a mark that was taken away after the phone began its session counts at once.
    if (!(await actsNow(server, session)))
      throw new ApiError(
        403,
        "ERR_DENIED",
        "this phone only reads. A message starts a run, so only a phone that answers for you may send one",
      );
    if (record.project_id === null)
      throw new ApiError(
        409,
        "ERR_NO_PROJECT",
        "this session has no project, so a message has nowhere to run",
      );
    const goal = await wordsIn(server, input.fields, "text", LONGEST_TEXT);
    // A phone goes on as the conversation does. What a run may do without a question is chosen at the computer, whoever holds the phone.
    if (session.device !== null && input.fields.mode !== undefined)
      throw new ApiError(
        403,
        "ERR_DENIED",
        "a phone does not choose the mode of a run. Its message goes on in the mode of the conversation",
      );
    // Without a mode the task goes on as the conversation does. The next task of a fork names worktree.
    const mode = input.fields.mode === undefined ? undefined : messageModeIn(input.fields.mode);
    const { continueRun } = server.ports;
    if (continueRun === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.continue);
    const session_id = record.session_id;
    const begun = await server.commands.once(
      session,
      input.commandId,
      { act: "message", session_id, goal, ...(mode === undefined ? {} : { mode }) },
      "stays",
      async () => {
        try {
          const made = await continueRun({
            session_id,
            goal,
            ...(mode === undefined ? {} : { mode }),
          });
          server.metrics.run();
          return made;
        } catch (error) {
          throw await whyNotBegun(session, session_id, error);
        }
      },
    );
    return answer(c, begun, 201);
  });

  route(app, server, "POST", "/api/v1/sessions/:id/steer", async (c, session, input) => {
    const { session_id } = await sessionFor(server, session, idOf(idIn(c)));
    // Words turn a run, so a phone that only reads sends none. The mark is read from the kernel now, as for a message.
    if (!(await actsNow(server, session)))
      throw new ApiError(
        403,
        "ERR_DENIED",
        "this phone only reads. Only a phone that answers for you may tell a run something",
      );
    const text = await wordsIn(server, input.fields, "text", LONGEST_TEXT);
    const talk = talkOf(server);
    const done = await server.commands.once(
      session,
      input.commandId,
      { act: "steer", session_id, text },
      "asks",
      async () => {
        const run_id = await openRunOf(session, session_id);
        // The run is in the key: words that a run has left unread are no message for the next one.
        const key = `${input.commandId}/${run_id}`;
        if (!(await talk.steer({ session_id, run_id, text, key })))
          throw noOpenRun("the run had ended before it could read this. Send it as a message");
        return { run_id };
      },
    );
    return answer(c, done);
  });

  route(app, server, "POST", "/api/v1/sessions/:id/compact", async (c, session, input) => {
    const { session_id } = await sessionFor(server, session, idOf(idIn(c)));
    const talk = talkOf(server);
    const done = await server.commands.once(
      session,
      input.commandId,
      { act: "compact", session_id },
      "asks",
      async () => {
        await talk.compact({ session_id, key: input.commandId });
        const { runs } = await read(session.kernel, (kernel) =>
          kernel.call("run.list", { session_id, open: true }),
        );
        return { run_id: runs.length === 1 ? (runs[0]?.run_id ?? null) : null };
      },
    );
    // Nothing is shorter yet: that comes with the next request to the model.
    return answer(c, done, 202);
  });

  route(app, server, "POST", "/api/v1/sessions/:id/cancel", async (c, session, input) => {
    const record = await sessionFor(server, session, idOf(idIn(c)));
    const reason = reasonIn(input);
    const expected = requireRevision(input);
    // The choice of the run is inside the command, so that a repeat after the run has ended still gets the first answer. The
    // revision check is not a second command, because the command is the same one.
    const { run } = await server.commands.once(
      session,
      input.commandId,
      { act: "stop", session_id: record.session_id, expected, ...reason },
      "asks",
      async () => {
        const run_id = await openRunOf(session, record.session_id);
        if ((await runFor(session, run_id)).lease_epoch !== expected)
          throw new ApiError(409, "ERR_STALE_BASE", "the run changed meanwhile. Look at it again");
        return change(session.kernel, (kernel) =>
          kernel.call("run.cancel", { command_id: input.commandId, run_id, ...reason }),
        );
      },
    );
    return answer(c, { run }, 200, run.lease_epoch);
  });
}

const noOpenRun = (words: string) => new ApiError(409, "ERR_NO_OPEN_RUN", words);

/** The one run that works in the session now. */
async function openRunOf(session: Session, session_id: string): Promise<string> {
  const { runs } = await read(session.kernel, (kernel) =>
    kernel.call("run.list", { session_id, open: true }),
  );
  const [only] = runs;
  if (only === undefined) throw noOpenRun("this session has no run that is open");
  if (runs.length > 1)
    throw new ApiError(
      409,
      "ERR_AMBIGUOUS_RUN",
      "this session has more than one open run; name one of them by its run ID",
    );
  return only.run_id;
}

/** What was refused because a run of the conversation is still open gets a code of its own: whoever has the words can tell them to that run. */
async function whyNotBegun(session: Session, session_id: string, error: unknown): Promise<unknown> {
  if ((error as { code?: unknown } | null)?.code !== "ERR_USAGE") return error;
  const { runs } = await read(session.kernel, (kernel) =>
    kernel.call("run.list", { session_id, open: true }),
  );
  return runs.length === 0
    ? error
    : new ApiError(
        409,
        "ERR_RUN_OPEN",
        "a run of this conversation has not ended, so no other one begins. Say it to that run",
      );
}

/**
 * The run that a shortcut means: the one open run of the session, or else its one run. Several runs are asked for by their IDs,
 * because a shortcut never picks one of them.
 */
async function oneRunOf(session: Session, session_id: string): Promise<string> {
  const open = await read(session.kernel, (kernel) =>
    kernel.call("run.list", { session_id, open: true }),
  );
  const runs =
    open.runs.length > 0
      ? open.runs
      : (await read(session.kernel, (kernel) => kernel.call("run.list", { session_id }))).runs;
  const only = runs[0];
  if (only === undefined) throw notFound();
  if (runs.length > 1)
    throw new ApiError(
      409,
      "ERR_AMBIGUOUS_RUN",
      "this session has more than one run; ask for one of them by its run ID",
    );
  return only.run_id;
}

/** The ledger's system connection. A route that needs it is unavailable without it, so this is reached only with one. */
export function systemOf(server: Server): KernelLine {
  if (server.system === null) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.system);
  return server.system;
}

/** A session that this session may see. For every other one the answer is the one for a session that does not exist. */
export async function sessionFor(server: Server, session: Session, session_id: string) {
  const record = await read(systemOf(server), (kernel) =>
    kernel.call("ledger.session_get", { session_id }),
  );
  if (!allows(session.grant, record.project_id ?? undefined)) throw notFound();
  return record;
}
