/** One run: begin it, read it, follow it, stop it. */
import { textIn } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import { change, read, runFor } from "../kernel.ts";
import type { Session } from "../sessions.ts";
import { follow } from "../stream/follow.ts";
import { cursorIn, sseBody } from "../stream/sse.ts";
import { RUN_MODES, type RunMode, type RunView } from "../wire.ts";
import { openQuestions } from "./approvals.ts";
import { type App, answer, type Input, type Request, route, type Server } from "./web.ts";

const LONGEST_GOAL = 200_000;
const LONGEST_REASON = 500;

export function runRoutes(app: App, server: Server): void {
  const { ports, commands } = server;

  route(app, server, "POST", "/api/v1/runs", async (c, session, input) => {
    const wish = {
      goal: textIn(input.fields, "goal", LONGEST_GOAL),
      mode: modeIn(input.fields.mode),
    };
    const { begin, project } = ports;
    if (begin === null || project === null)
      throw new ApiError(501, "ERR_UNAVAILABLE", "this server was not started in a project");
    const begun = await commands.once(
      session,
      input.commandId,
      { act: "begin", ...wish },
      "stays",
      () => begin(wish),
    );
    return answer(c, begun, 201);
  });

  route(app, server, "GET", "/api/v1/runs/:id", async (c, session) => {
    const { run_id } = await runFor(session, idIn(c));
    const { run, effects, approvals } = await read(session.kernel, (kernel) =>
      kernel.call("run.review", { run_id }),
    );
    const { answers, ...open } = approvals;
    const seen = openQuestions(open, session.grant, server.now());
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
    const command_id = input.commandId;
    const expected = requireRevision(input);
    const reason =
      input.fields.reason === undefined
        ? {}
        : { reason: textIn(input.fields, "reason", LONGEST_REASON) };
    const { run_id } = await runFor(session, idIn(c));
    const content = { act: "cancel", run_id, expected, ...reason };
    const { run } = await commands.once(session, command_id, content, "asks", async () => {
      // Somebody has resumed the run since the page looked at it. Then the person has not seen what would be stopped.
      if ((await runFor(session, run_id)).lease_epoch !== expected)
        throw new ApiError(
          409,
          "ERR_STALE_BASE",
          "the run was resumed meanwhile. Look at it again",
        );
      return change(session.kernel, (kernel) =>
        kernel.call("run.cancel", { command_id, run_id, ...reason }),
      );
    });
    return answer(c, { run }, 200, run.lease_epoch);
  });
}

export const idIn = (c: Request): string => c.req.param("id") ?? "";

/** A change of a route that takes a revision has one; the table says so, so this is the one place that reads it. */
export function requireRevision(input: Input): number {
  if (input.expected === null) throw badRequest("expected_revision has to be a whole number");
  return input.expected;
}

function modeIn(value: unknown): RunMode {
  const mode = RUN_MODES.find((one) => one === value);
  if (mode === undefined) throw badRequest(`mode has to be one of ${RUN_MODES.join(", ")}`);
  return mode;
}

function stream(server: Server, session: Session, runId: string, after: number): Response {
  const giveBack = server.places.take(session);
  const end = new AbortController();
  end.signal.addEventListener("abort", giveBack, { once: true });
  const messages = follow({
    line: session.kernel,
    runId,
    after,
    signal: AbortSignal.any([end.signal, session.ended]),
    ...server.follow,
  });
  const ends = { end, revoked: session.ended };
  const body = sseBody(
    messages,
    server.aliveMs === undefined ? ends : { ...ends, aliveMs: server.aliveMs },
  );
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" },
  });
}
