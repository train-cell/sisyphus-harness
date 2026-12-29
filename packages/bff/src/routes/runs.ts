/** One run: begin it, read it, follow it, stop it. */
import { contractSchemas, type MethodResults } from "@harness/protocol";
import { Accounts } from "../accounts.ts";
import { boolOptionalIn, textIn } from "../body.ts";
import { withConversation } from "../conversation-names.ts";
import { ApiError, badRequest, notFound } from "../errors.ts";
import { change, read, runFor } from "../kernel.ts";
import { phoneRun } from "../phone-view.ts";
import type { Talk } from "../ports.ts";
import { ProjectNames } from "../project-names.ts";
import {
  newestOf,
  oneOf,
  optional,
  pageOf,
  queryText,
  timeIn,
  USUAL_LISTED,
  wordOf,
} from "../query.ts";
import { allows, type Session } from "../sessions.ts";
import { followAs } from "../stream/clean.ts";
import { cursorIn, sseBody } from "../stream/sse.ts";
import { NEEDS } from "../table.ts";
import {
  MESSAGE_MODES,
  type MessageMode,
  type PhoneRunView,
  RUN_MODES,
  type RunList,
  type RunMode,
  type RunView,
} from "../wire.ts";
import { openQuestions } from "./approvals.ts";
import { wordsIn } from "./message-words.ts";
import { of } from "./setup.ts";
import {
  type App,
  answer,
  asWritten,
  type Input,
  type Request,
  route,
  type Server,
} from "./web.ts";

const LONGEST_GOAL = 200_000;
const LONGEST_REASON = 500;

export function runRoutes(app: App, server: Server): void {
  const { ports, commands } = server;
  const projects = new ProjectNames();
  const accounts = new Accounts(server.system);
  route(app, server, "GET", "/api/v1/runs", async (c, session) => {
    const asked = {
      ...optional("session_id", queryText(c, "session_id")),
      ...optional("origin_id", wordOf(c, "origin_id", contractSchemas.OriginId)),
      ...optional("outcome", wordOf(c, "outcome", contractSchemas.TerminalState)),
      ...optional("git_branch", queryText(c, "branch")),
      ...optional("since", timeIn(c, "since")),
      ...optional("until", timeIn(c, "until")),
      ...(oneOf(c, "open", ["true"]) === undefined ? {} : { open: true }),
    };
    // A phone reads conversations. The runs of the jobs and of the trials are in none that it is given.
    if (session.device !== null && asked.session_id === undefined)
      throw badRequest("a phone asks for the runs of one conversation: name the session_id");
    const project = queryText(c, "project_id");
    const { limit = USUAL_LISTED, cursor } = pageOf(c, USUAL_LISTED);
    // One question of the kernel is one page with its cursor. A session that sees several projects asks each of them, and
    // there is no cursor between those answers, so it has to name the project to go on. A project that the session may not
    // see is never asked of the kernel: it takes the path of several projects, which lists nothing for it.
    const whole =
      session.grant.projects === null || (project !== undefined && allows(session.grant, project));
    if (cursor !== undefined && !whole && project === undefined)
      throw badRequest(
        "name the project_id to go on from a cursor: this session sees several projects",
      );
    const page = whole
      ? await read(session.kernel, (kernel) =>
          kernel.call("run.list", {
            ...asked,
            limit,
            ...optional("cursor", cursor),
            ...optional("project_id", project),
          }),
        ).then((found) => ({
          shown: found.runs,
          has_more: found.next_cursor !== null,
          next_cursor: found.next_cursor,
        }))
      : await newestOf(
          { grant: session.grant, project, limit },
          (run: MethodResults["run.list"]["runs"][number]) => run.created_at,
          async (one, ask) => {
            const { runs } = await read(session.kernel, (kernel) =>
              kernel.call("run.list", { ...asked, limit: ask, ...optional("project_id", one) }),
            );
            return runs;
          },
        ).then(({ shown, has_more }) => ({ shown, has_more, next_cursor: null }));
    const shown = await accounts.mark(page.shown);
    const names: Record<string, string> = {};
    for (const { project_id: id, run_id } of shown)
      names[id] ??= await projects.ofRun(session, id, run_id);
    const list: RunList = {
      runs: await withConversation(server, shown),
      has_more: page.has_more,
      next_cursor: page.next_cursor,
      projects: names,
    };
    return answer(c, list);
  });

  route(app, server, "POST", "/api/v1/runs", async (c, session, input) => {
    const wish = {
      goal: await wordsIn(server, input.fields, "goal", LONGEST_GOAL),
      mode: modeIn(input.fields.mode),
      // A goal that was held to the models of this computer is held to them again when somebody runs it again.
      ...(boolOptionalIn(input.fields, "local_only") === true ? { local_only: true } : {}),
    };
    const { begin, project } = ports;
    if (begin === null || project === null)
      throw new ApiError(501, "ERR_UNAVAILABLE", "this server was not started in a project");
    // The run is begun in the project of this server: a session for other projects does not begin one here.
    if (!allows(session.grant, project.id)) throw notFound();
    const begun = await commands.once(
      session,
      input.commandId,
      { act: "begin", ...wish },
      "stays",
      async () => {
        const made = await begin(wish);
        server.metrics.run();
        return made;
      },
    );
    return answer(c, begun, 201);
  });

  route(app, server, "GET", "/api/v1/runs/:id", async (c, session) => {
    const { run_id } = await runFor(session, idIn(c));
    const { run, effects, approvals, ...told } = await read(session.kernel, (kernel) =>
      kernel.call("run.review", { run_id }),
    );
    const is_lost = told.is_lost && !(await accounts.holds(run.session_id));
    const { answers, ...open } = approvals;
    const seen = openQuestions(session, open, server.now());
    const branch = await ports.branch(run);
    if (session.device !== null) {
      // Without the answers that were given: they have the words of questions that this phone may not see.
      const known: PhoneRunView = { run: phoneRun(run), is_lost, branch, approvals: seen };
      return answer(c, known, 200, run.lease_epoch);
    }
    const kinds = open.questions.flatMap(({ approval }) => {
      const kind = ports.always?.kindOf(approval, run) ?? null;
      return kind === null ? [] : [[approval.approval_id, kind] as const];
    });
    const hasHidden = open.tampered.length > seen.tampered.length;
    const view: RunView = {
      ...{ run, is_lost, branch, effects },
      approvals: { ...seen, answers, hasHidden, always: Object.fromEntries(kinds) },
    };
    return answer(c, view, 200, run.lease_epoch);
  });

  route(app, server, "GET", "/api/v1/runs/:id/receipt", async (c, session) => {
    const { run_id } = await runFor(session, idIn(c));
    return answer(
      c,
      await read(session.kernel, (kernel) => kernel.call("run.receipt", { run_id })),
    );
  });

  route(app, server, "GET", "/api/v1/runs/:id/costs", async (c, session) => {
    const { run_id } = await runFor(session, idIn(c));
    if (ports.costsOf === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.costs);
    return answer(c, await ports.costsOf(run_id));
  });

  route(app, server, "GET", "/api/v1/runs/:id/agents", async (c, session) => {
    const { run_id } = await runFor(session, idIn(c));
    if (ports.agentsOf === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.agents);
    return answer(c, await ports.agentsOf(run_id));
  });

  // The costs of this month, as the terminal's `costs` counts them (plan §15, R18). It only reads: a change of them is not a route.
  route(app, server, "GET", "/api/v1/costs", async (c) =>
    answer(c, await of(server, "costsView")()),
  );

  route(app, server, "GET", "/api/v1/runs/:id/events", async (c, session) => {
    const after = cursorIn(c.req.header("last-event-id"));
    const { run_id } = await runFor(session, idIn(c));
    return stream(server, session, run_id, after);
  });

  route(app, server, "POST", "/api/v1/runs/:id/cancel", async (c, session, input) => {
    const reason = reasonIn(input);
    const { run_id } = await runFor(session, idIn(c));
    const { run } = await changeRun(server, session, input, run_id, "cancel", reason, () =>
      change(session.kernel, (kernel) =>
        kernel.call("run.cancel", { command_id: input.commandId, run_id, ...reason }),
      ),
    );
    return answer(c, { run }, 200, run.lease_epoch);
  });

  route(app, server, "POST", "/api/v1/runs/:id/resume", async (c, session, input) => {
    const { run_id } = await runFor(session, idIn(c));
    const { run } = await changeRun(server, session, input, run_id, "resume", {}, async () => {
      const reply = await change(session.kernel, (kernel) =>
        kernel.call("run.resume", { command_id: input.commandId, run_id }),
      );
      // The token of the new worker belongs to the runtime. It is never sent to a page, and it is not kept here either.
      return { run: reply.run };
    });
    return answer(c, { run }, 200, run.lease_epoch);
  });

  route(app, server, "POST", "/api/v1/runs/:id/reconcile", async (c, session, input) => {
    const { run_id } = await runFor(session, idIn(c));
    const effect_id = textIn(input.fields, "effect_id", 200);
    const record = await changeRun(server, session, input, run_id, "reconcile", { effect_id }, () =>
      change(session.kernel, (kernel) =>
        kernel.call("run.reconcile", { command_id: input.commandId, run_id, effect_id }),
      ),
    );
    return answer(c, record, 200, input.expected);
  });

  // Words can arrive in the moment in which a run ends: after its last look at them, and before its end is written down.
  route(app, server, "GET", "/api/v1/runs/:id/unread", async (c, session) => {
    const { run_id, session_id, receipt } = await runFor(session, idIn(c));
    // A run that works still reads them.
    const items = receipt === undefined ? [] : await talkOf(server).unread({ session_id, run_id });
    // Words with a hidden secret in them are not the words of the person any more, so no run may begin with them.
    return answer(c, { items }, 200, null, { tells: true });
  });

  route(app, server, "POST", "/api/v1/runs/:id/unread/forget", async (c, session, input) => {
    const { run_id, session_id, receipt } = await runFor(session, idIn(c));
    const message_id = textIn(input.fields, "message_id", 200);
    if (receipt === undefined)
      throw new ApiError(409, "ERR_CONFLICT", "the run works still, and it will read these words");
    const wish = { session_id, run_id, message_id };
    const forgotten = await server.commands.once(
      session,
      input.commandId,
      { act: "forget", ...wish },
      "asks",
      async () => ({ forgotten: await talkOf(server).forget(wish) }),
    );
    return answer(c, forgotten);
  });
}

/** The way to speak to a session, when the command that has started this server gives one. */
export function talkOf({ ports }: Server): Talk {
  if (ports.talk === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.talk);
  return ports.talk;
}

export const idIn = (c: Request): string => c.req.param("id") ?? "";

/**
 * A change of a run that the page has seen at one revision. It goes through only while the run still has that revision: somebody who
 * resumed it meanwhile has changed what would be stopped. A repeat of the same command gets the answer that it got the first time.
 */
export function changeRun<T>(
  server: Server,
  session: Session,
  input: Input,
  run_id: string,
  act: string,
  extra: Readonly<Record<string, string>>,
  call: () => Promise<T>,
): Promise<T> {
  const expected = requireRevision(input);
  const content = { act, run_id, expected, ...extra };
  return server.commands.once(session, input.commandId, content, "asks", async () => {
    if ((await runFor(session, run_id)).lease_epoch !== expected)
      throw new ApiError(409, "ERR_STALE_BASE", "the run changed meanwhile. Look at it again");
    return call();
  });
}

/** The free text of a stop, which the kernel keeps for the people who read the record. */
export function reasonIn(input: Input): Readonly<Record<string, string>> {
  return input.fields.reason === undefined
    ? {}
    : { reason: textIn(input.fields, "reason", LONGEST_REASON) };
}

/** A change of a route that takes a revision has one; the table says so, so this is the one place that reads it. */
export function requireRevision(input: Input): number {
  if (input.expected === null) throw badRequest("expected_revision has to be a whole number");
  return input.expected;
}

export function modeIn(value: unknown): RunMode {
  const mode = RUN_MODES.find((one) => one === value);
  if (mode === undefined) throw badRequest(`mode has to be one of ${RUN_MODES.join(", ")}`);
  return mode;
}

/**
 * The mode of a message to a conversation. Both of these leave the project as it is: a plan changes nothing, and the other works in a copy.
 * A message never gives a conversation more rights over the project than it has: for that somebody begins a run and chooses the mode there.
 */
export function messageModeIn(value: unknown): MessageMode {
  const mode = MESSAGE_MODES.find((one) => one === value);
  if (mode === undefined)
    throw badRequest(`the mode of a message is one of ${MESSAGE_MODES.join(", ")}`);
  return mode;
}

/** The events of one run from a cursor, as server-sent events. Used by the run and by a session that has one run. */
export function stream(server: Server, session: Session, runId: string, after: number): Response {
  const giveBack = server.places.take(session);
  const end = new AbortController();
  end.signal.addEventListener("abort", giveBack, { once: true });
  const signal = AbortSignal.any([end.signal, session.ended]);
  const messages = followAs(
    session,
    { line: session.kernel, runId, after, signal, ...server.follow },
    server.cleaner,
  );
  const ends = { end, revoked: session.ended };
  const body = sseBody(
    messages,
    server.aliveMs === undefined ? ends : { ...ends, aliveMs: server.aliveMs },
  );
  const headers = {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
  };
  return asWritten(new Response(body, { headers }));
}
