/**
 * Time travel: the turns of a session, one of them, and a new session forked from a turn (plan Appendix C, H1). The kernel keeps the
 * snapshots, and they are read and forked with the system principal.
 */
import { numberIn } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import type { Forks } from "../fork.ts";
import { change, idOf, read } from "../kernel.ts";
import { pageOf } from "../query.ts";
import { NEEDS } from "../table.ts";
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
    const { session_id } = await sessionFor(server, session, idOf(idIn(c)));
    const look = await forksOf(server).look({ session_id, turn: turnIn(c.req.query("turn")) });
    if (look === null) throw notKept();
    return answer(c, look);
  });

  route(app, server, "POST", "/api/v1/sessions/:id/fork", async (c, session, input) => {
    const { session_id } = await sessionFor(server, session, idOf(idIn(c)));
    const turn = numberIn(input.fields, "turn");
    const { files = false } = input.fields;
    if (typeof files !== "boolean") throw badRequest("files has to be true or false");
    const at = { session_id, turn };
    if (files) {
      const { withFiles } = forksOf(server);
      const made = await server.commands.once(
        session,
        input.commandId,
        { act: "fork", ...at, files },
        "stays",
        () => withFiles(at),
      );
      return answer(c, made, 201);
    }
    // What the new conversation lacks is said in the answer. The look comes first: afterwards it would be too late to refuse.
    const look = await server.ports.forks?.look(at);
    if (look === null) throw notKept();
    const forked = await change(systemOf(server), (kernel) =>
      kernel.call("ledger.fork_session", {
        ...{ command_id: input.commandId, source_id: session_id, at_turn: turn },
      }),
    );
    await server.ports.forks?.carry(session_id, forked.session_id);
    return answer(c, { ...forked, ...look?.words }, 201);
  });
}

const notKept = () => new ApiError(404, "ERR_NOT_FOUND", "nothing of this turn was kept");

function forksOf({ ports }: Server): Forks {
  if (ports.forks === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.forks);
  return ports.forks;
}

function turnIn(text: string | undefined): number {
  const turn = Number(text);
  if (text === undefined || !/^\d+$/.test(text) || !Number.isSafeInteger(turn))
    throw badRequest("the turn has to be a whole number of zero or more");
  return turn;
}
