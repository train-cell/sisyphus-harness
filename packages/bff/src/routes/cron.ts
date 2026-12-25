/**
 * Cron: the jobs that run on a schedule (plan Appendix C). The kernel keeps them and checks what each job may do. A job has no project
 * in its record, so its rows are for the whole person (scope person): only the owner's connection lists and changes them, and the
 * kernel answers each change with its own refusal. The body of a new job is passed on as it came, and the kernel checks each field.
 */
import { boolOptionalIn, type Fields, textIn } from "../body.ts";
import { idOf, read } from "../kernel.ts";
import { pageOf } from "../query.ts";
import { changeOnce } from "./evolve.ts";
import { idIn } from "./runs.ts";
import { type App, answer, route, type Server } from "./web.ts";

const LONGEST_UTC = 40;

/** The fields that the page sent, without those it did not send. */
function sent(fields: Fields): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function textOptional(fields: Fields, name: string): string | undefined {
  return fields[name] === undefined ? undefined : textIn(fields, name, LONGEST_UTC);
}

export function cronRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/cron", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("cron.list", pageOf(c)))),
  );

  route(app, server, "POST", "/api/v1/cron", async (c, session, input) => {
    const { command_id: _command, ...job } = sent(input.fields);
    return answer(
      c,
      await changeOnce(server, session, input, "cron.register", job, "cron-register"),
      201,
    );
  });

  route(app, server, "POST", "/api/v1/cron/:id/trigger", async (c, session, input) => {
    const job_id = idOf(idIn(c));
    const event = input.fields.event === undefined ? undefined : textIn(input.fields, "event", 200);
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "cron.trigger_now",
        { job_id, ...(event === undefined ? {} : { event }) },
        "cron-trigger",
      ),
    );
  });

  route(app, server, "POST", "/api/v1/cron/:id/pause", async (c, session, input) => {
    const job_id = idOf(idIn(c));
    const expected = boolOptionalIn(input.fields, "expected");
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "cron.pause",
        { job_id, ...(expected === undefined ? {} : { expected }) },
        "cron-pause",
      ),
    );
  });

  route(app, server, "POST", "/api/v1/cron/:id/resume", async (c, session, input) => {
    const job_id = idOf(idIn(c));
    const expected = boolOptionalIn(input.fields, "expected");
    const next_run_utc = textOptional(input.fields, "next_run_utc");
    const replaces_utc = textOptional(input.fields, "replaces_utc");
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "cron.resume",
        {
          job_id,
          ...(expected === undefined ? {} : { expected }),
          ...(next_run_utc === undefined ? {} : { next_run_utc }),
          ...(replaces_utc === undefined ? {} : { replaces_utc }),
        },
        "cron-resume",
      ),
    );
  });
}
