/**
 * The messenger channel of the owner and the commands in the background (plan Appendix C, §13, H12). The channel is looked at without a
 * connection. Its pairing is begun by the person at this computer, and by nobody else: the code of it opens the owner's account to a device.
 */
import { boolOptionalIn } from "../body.ts";
import { ApiError } from "../errors.ts";
import { idOf, read } from "../kernel.ts";
import { limitIn, queryText, USUAL_LISTED } from "../query.ts";
import type { JobView } from "../wire.ts";
import { systemOf } from "./sessions.ts";
import { of } from "./setup.ts";
import { type App, answer, route, type Server } from "./web.ts";

const NO_PLUGIN = "the plugin of the WhatsApp channel is not in this installation";

export function channelRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/gateways/whatsapp/status", async (c) => {
    const status = await of(server, "whatsApp")();
    if (status === null) throw new ApiError(501, "ERR_UNAVAILABLE", NO_PLUGIN);
    return answer(c, status);
  });

  route(app, server, "POST", "/api/v1/gateways/whatsapp/pair", async (c, session, input) => {
    const stop = boolOptionalIn(input.fields, "stop") === true;
    const made = await server.commands.once(
      session,
      input.commandId,
      { act: "pair-whatsapp", stop },
      "asks",
      () => (stop ? of(server, "stopPairing")() : of(server, "pairWhatsApp")()),
    );
    if (typeof made === "string") throw new ApiError(409, "ERR_PAIRING", made);
    if (made === null && !stop) throw new ApiError(501, "ERR_UNAVAILABLE", NO_PLUGIN);
    return answer(c, { pairing: made });
  });

  route(app, server, "GET", "/api/v1/jobs", async (c) => {
    const session_id = queryText(c, "session");
    const limit = limitIn(c.req.query("limit")) ?? USUAL_LISTED;
    const found = await read(systemOf(server), (kernel) =>
      kernel.call("jobs.list", {
        ...(session_id === undefined ? {} : { session_id: idOf(session_id) }),
        limit,
      }),
    );
    const jobs = found.map(
      (job): JobView => ({
        job_id: job.job_id,
        run_id: job.run_id,
        session_id: job.session_id,
        project_id: job.project_id,
        title: job.title,
        state: job.state === "running" || job.state === "lost" ? job.state : "ended",
        end: job.end?.end ?? null,
        code: job.end?.code ?? null,
        printed_bytes: job.log.reduce((sum, piece) => sum + piece.bytes, 0),
        started_at: job.started_at,
        ended_at: job.ended_at,
      }),
    );
    return answer(c, { jobs });
  });
}
