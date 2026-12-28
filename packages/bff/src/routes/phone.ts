/**
 * What a paired phone asks beside the routes that it shares with the page of this computer (plan H15 "Mobile"): one look at the status, and
 * the words of a recording. The status has the few facts that the phone shows and nothing else: whoever finds the phone reads no reason,
 * no goal of a job, no path and no cost in it.
 */
import { textIn } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import { read } from "../kernel.ts";
import type { ModelsNow } from "../models-now.ts";
import type { Session } from "../sessions.ts";
import type { Heard, PhoneStatus } from "../wire.ts";
import { actsNow } from "./acting.ts";
import { of } from "./setup.ts";
import { type App, answer, route, type Server } from "./web.ts";

/** So many jobs stand on the page of a phone. */
const MOST_JOBS = 5;
const JOBS_READ = 100;
/** Base64 letters of one recording: a minute of a wav with 16,000 to 24,000 samples a second. */
const LONGEST_SOUND = 3_880_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** A part that cannot be read now is null, and the others are still said. */
async function part<T>(ask: () => Promise<T>): Promise<T | null> {
  try {
    return await ask();
  } catch {
    // intentionally ignored: null is the answer for this part, and the page says that it could not be read
    return null;
  }
}

/** The names of the models in memory, and nothing else that is known of them. Null when no server says what it has there. */
function loadedIn(now: ModelsNow | null): string[] | null {
  const said = (now?.providers ?? []).flatMap(({ loaded }) => (loaded === null ? [] : [loaded]));
  return said.length === 0 ? null : [...new Set(said.flat().map(({ name }) => name))].sort();
}

export function phoneRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/mobile/status", async (c, session) => {
    const line = session.kernel;
    const [away, switches, machine, models, loaded, jobs, channel] = await Promise.all([
      part(() => read(line, (kernel) => kernel.call("kernel.away_mode_status", {}))),
      part(() => read(line, (kernel) => kernel.call("guards.killswitch_status", {}))),
      part(() => read(line, (kernel) => kernel.call("kernel.resource_status", {}))),
      part(() => of(server, "answeringModels")()),
      part(async () => loadedIn((await server.ports.modelsNow?.()) ?? null)),
      part(() => read(line, (kernel) => kernel.call("cron.list", { limit: JOBS_READ }))),
      part(() => of(server, "channelState")()),
    ]);
    const on = (jobs?.items ?? []).filter(({ enabled }) => enabled);
    const timeOf = (utc: string | null | undefined) =>
      utc === null || utc === undefined ? Number.POSITIVE_INFINITY : Date.parse(utc);
    on.sort((a, b) => timeOf(a.next_run_utc) - timeOf(b.next_run_utc));
    const status: PhoneStatus = {
      away: away && { is_on: away.is_on, until_utc: away.until_utc },
      switches: switches && {
        evolution_enabled: switches.evolution_enabled,
        growth_enabled: switches.growth_enabled,
      },
      machine: machine && {
        memory_free_percent: machine.machine.memory_free_percent,
        memory_total_bytes: machine.machine.memory_total_bytes,
        gpu_busy_percent: machine.machine.gpu_busy_percent,
      },
      models: models && [...new Set(models.servers.flatMap((one) => one.models))].sort(),
      loaded,
      jobs: jobs && {
        next: on
          .slice(0, MOST_JOBS)
          .map(({ name, next_run_utc }) => ({ name, next_utc: next_run_utc ?? null })),
        more: on.length > MOST_JOBS || jobs.next_cursor !== null,
      },
      channel,
    };
    return answer(c, status);
  });

  // Listening is work of this computer, so one recording of a session is heard at a time.
  const listening = new WeakSet<Session>();
  route(app, server, "POST", "/api/v1/voice/transcribe", async (c, session, input) => {
    // The words go into a message, and a message begins a run. A phone that only reads has no use for them.
    if (!(await actsNow(server, session)))
      throw new ApiError(403, "ERR_DENIED", "this phone only reads, so it sends no message");
    const sound = textIn(input.fields, "sound", LONGEST_SOUND);
    if (sound.length % 4 !== 0 || !BASE64.test(sound))
      throw badRequest("sound has to be the bytes of a recording in base64");
    const hear = of(server, "hear");
    const heard = await server.commands.once(
      session,
      input.commandId,
      { act: "transcribe", sound },
      "asks",
      async (): Promise<Heard> => {
        if (listening.has(session))
          throw new ApiError(
            429,
            "ERR_TOO_MANY",
            "a recording of this phone is heard now. Wait until it is done",
            "safe",
          );
        listening.add(session);
        try {
          return await hear(Buffer.from(sound, "base64"));
        } finally {
          listening.delete(session);
        }
      },
    );
    return answer(c, heard);
  });
}
