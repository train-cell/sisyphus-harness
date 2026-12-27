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
import { of } from "./setup.ts";
import { type App, answer, route, type Server } from "./web.ts";

const LONGEST_UTC = 40;
const LONGEST_WORDS = 2000;
const LONGEST_NAME = 64;
const LONGEST_ZONE = 64;
const LONGEST_SHOWN = 400;

/** The fields that the page sent, without those it did not send. */
function sent(fields: Fields): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/** The fields of a new job as a person wrote them: when, in words, and what the job says. */
function wishOf(fields: Fields): { name: string; when: string; text: string; timezone: string } {
  return {
    name: textIn(fields, "name", LONGEST_NAME),
    when: textIn(fields, "when", LONGEST_WORDS),
    text: textIn(fields, "text", LONGEST_WORDS),
    timezone: textIn(fields, "timezone", LONGEST_ZONE),
  };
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
    const { resumeJob } = server.ports.site ?? {};
    // Whoever names no plan means "from now on". With the old plan, the kernel would take the moments of the pause for missed ones, and run.
    const isBare = [expected, next_run_utc, replaces_utc].every((one) => one === undefined);
    if (isBare && resumeJob !== undefined)
      return answer(
        c,
        await server.commands.once(
          session,
          input.commandId,
          { act: "cron-resume", job_id },
          "asks",
          () => resumeJob(job_id),
        ),
      );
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

  // The page's own reads and changes. The moments and the runs come from the cron package, so the words are the same as in the terminal.
  route(app, server, "GET", "/api/v1/cron/view", async (c) => {
    const language = c.req.query("language");
    return answer(
      c,
      await of(
        server,
        "jobsView",
      )({
        ...pageOf(c),
        ...(language === undefined ? {} : { language }),
      }),
    );
  });

  // The lasting program that starts the jobs. The site reads it in the same way as the terminal does.
  route(app, server, "GET", "/api/v1/daemon", async (c) => {
    const language = c.req.query("language");
    return answer(c, await of(server, "daemonView")(language === undefined ? {} : { language }));
  });

  route(app, server, "POST", "/api/v1/cron/proposals", async (c, _session, input) =>
    answer(c, await of(server, "proposeJob")(wishOf(input.fields))),
  );

  route(app, server, "POST", "/api/v1/cron/new", async (c, session, input) => {
    const wish = wishOf(input.fields);
    const shown = textIn(input.fields, "shown", LONGEST_SHOWN)
      .split(",")
      .map((moment) => moment.trim());
    const save = of(server, "saveJob");
    // A second try with the same command gives the job that the first made, and no second job.
    const made = await server.commands.once(
      session,
      input.commandId,
      { act: "cron-new", ...wish, shown },
      "stays",
      () => save({ ...wish, shown }),
    );
    return answer(c, made, 201);
  });
}
