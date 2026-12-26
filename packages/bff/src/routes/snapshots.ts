/**
 * Time travel: the turns of a session, one of them, and a new session forked from a turn (plan Appendix C, H1). The kernel keeps the
 * snapshots, and they are read and forked with the system principal.
 */
import { numberIn } from "../body.ts";
import { badRequest } from "../errors.ts";
import { lookAt } from "../fork.ts";
import { change, idOf, read } from "../kernel.ts";
import { pageOf } from "../query.ts";
import { idIn } from "./runs.ts";
import { sessionFor, systemOf } from "./sessions.ts";
import { type App, answer, route, type Server } from "./web.ts";

export function snapshotRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/sessions/:id/snapshots", async (c, session) => {
    const record = await sessionFor(server, session, idOf(idIn(c)));
    const page = await read(systemOf(server), (kernel) =>
      kernel.call("ledger.session_turns", { session_id: record.session_id, ...pageOf(c) }),
    );
    return answer(c, page);
  });

  route(app, server, "GET", "/api/v1/sessions/:id/snapshots/:turn", async (c, session) => {
    const record = await sessionFor(server, session, idOf(idIn(c)));
    const turn_index = turnIn(c.req.param("turn"));
    const snapshot = await read(systemOf(server), (kernel) =>
      kernel.call("ledger.get_turn_snapshots", { session_id: record.session_id, turn_index }),
    );
    return answer(c, snapshot);
  });

  route(app, server, "GET", "/api/v1/sessions/:id/fork", async (c, session) => {
    const record = await sessionFor(server, session, idOf(idIn(c)));
    const turn = turnIn(c.req.query("turn"));
    const look = await read(systemOf(server), (kernel) => lookAt(kernel, record.session_id, turn));
    return answer(c, look);
  });

  route(app, server, "POST", "/api/v1/sessions/:id/fork", async (c, session, input) => {
    const source = await sessionFor(server, session, idOf(idIn(c)));
    const at_turn = numberIn(input.fields, "turn");
    // The look is read before the fork is made: what the new conversation does not have is said in the answer.
    const look = await read(systemOf(server), (kernel) =>
      lookAt(kernel, source.session_id, at_turn),
    );
    const forked = await change(systemOf(server), (kernel) =>
      kernel.call("ledger.fork_session", {
        command_id: input.commandId,
        source_id: source.session_id,
        at_turn,
      }),
    );
    return answer(c, { ...(forked as object), ...look }, 201);
  });
}

function turnIn(text: string | undefined): number {
  const turn = Number(text);
  if (text === undefined || !/^\d+$/.test(text) || !Number.isSafeInteger(turn))
    throw badRequest("the turn has to be a whole number of zero or more");
  return turn;
}
