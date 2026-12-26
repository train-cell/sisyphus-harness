/** One run: begin it, read it, follow it, stop it. */
import { contractSchemas } from "@harness/protocol";
import { textIn } from "../body.ts";
import { ApiError, badRequest, notFound } from "../errors.ts";
import { change, read, runFor } from "../kernel.ts";
import type { Talk } from "../ports.ts";
import { limitIn, newestOf, oneOf, optional, queryText, USUAL_LISTED, wordOf } from "../query.ts";
import { allows, type Session } from "../sessions.ts";
import { followClean } from "../stream/clean.ts";
import { cursorIn, sseBody } from "../stream/sse.ts";
import { NEEDS } from "../table.ts";
import { RUN_MODES, type RunList, type RunMode, type RunView } from "../wire.ts";
import { openQuestions } from "./approvals.ts";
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
  /** The ID of a project comes from its folder, so as long as the server lives it has the same name. */
  const names = new Map<string, string>();

  route(app, server, "GET", "/api/v1/runs", async (c, session) => {
    const asked = {
      ...optional("session_id", queryText(c, "session_id")),
      ...optional("origin_id", wordOf(c, "origin_id", contractSchemas.OriginId)),
      ...(oneOf(c, "open", ["true"]) === undefined ? {} : { open: true }),
    };
    const { shown, has_more } = await newestOf(
      {
        grant: session.grant,
        project: queryText(c, "project_id"),
        limit: limitIn(c.req.query("limit")) ?? USUAL_LISTED,
      },
      (run: RunList["runs"][number]) => run.created_at,
      async (project, limit) => {
        const { runs } = await read(session.kernel, (kernel) =>
          kernel.call("run.list", { ...asked, limit, ...optional("project_id", project) }),
        );
        return runs;
      },
    );
    for (const { project_id: id, run_id } of shown) {
      if (names.has(id)) continue;
      const { contract } = await read(session.kernel, (kernel) =>
        kernel.call("run.get", { run_id }),
      );
      names.set(id, contract.project.display_name);
    }
    const list: RunList = {
      runs: shown,
      has_more,
      projects: Object.fromEntries(
        shown.map(({ project_id: id }) => [id, names.get(id) ?? id] as const),
      ),
    };
    return answer(c, list);
  });

  route(app, server, "POST", "/api/v1/runs", async (c, session, input) => {
    const wish = {
      goal: textIn(input.fields, "goal", LONGEST_GOAL),
      mode: modeIn(input.fields.mode),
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
    const { run, effects, approvals } = await read(session.kernel, (kernel) =>
      kernel.call("run.review", { run_id }),
    );
    const { answers, ...open } = approvals;
    const seen = openQuestions(session, open, server.now());
    const view: RunView = {
      run,
      branch: await ports.branch(run),
      effects,
      approvals: { ...seen, answers, hasHidden: open.tampered.length > seen.tampered.length },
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

/** The events of one run from a cursor, as server-sent events. Used by the run and by a session that has one run. */
export function stream(server: Server, session: Session, runId: string, after: number): Response {
  const giveBack = server.places.take(session);
  const end = new AbortController();
  end.signal.addEventListener("abort", giveBack, { once: true });
  const signal = AbortSignal.any([end.signal, session.ended]);
  const messages = followClean(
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
