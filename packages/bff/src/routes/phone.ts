/**
 * What a paired phone asks beside the routes that it shares with the page of this computer (plan H15 "Mobile"): one look at the status, the
 * switch of away mode (§13), the words of a recording, and the sound of an answer. The status has the few facts that the phone shows and nothing else: whoever finds the phone reads no reason,
 * no goal of a job, no path and no cost in it.
 */
import { KernelError } from "@harness/protocol";
import { boolIn, textIn } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import { change, read } from "../kernel.ts";
import type { ModelsNow } from "../models-now.ts";
import type { Session } from "../sessions.ts";
import {
  type Heard,
  MOST_SPOKEN_LETTERS,
  type PhoneAway,
  type PhoneStatus,
  type Spoken,
} from "../wire.ts";
import { actsNow } from "./acting.ts";
import { of } from "./setup.ts";
import { type App, answer, route, type Server } from "./web.ts";

/** So many jobs stand on the page of a phone. */
const MOST_JOBS = 5;
const JOBS_READ = 100;
/** A night: what away mode takes everywhere when nobody names a time. */
const AWAY_MS = 10 * 3_600_000;
/** The lock of the lasting program (`packages/cli/src/daemon/lock.ts`). */
const LASTING_PROGRAM = { kind: "resource", name: "daemon" } as const;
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
    const [away, switches, machine, models, loaded, jobs, channel, holder] = await Promise.all([
      part(() => read(line, (kernel) => kernel.call("kernel.away_mode_status", {}))),
      part(() => read(line, (kernel) => kernel.call("guards.killswitch_status", {}))),
      part(() => read(line, (kernel) => kernel.call("kernel.resource_status", {}))),
      part(() => of(server, "answeringModels")()),
      part(async () => loadedIn((await server.ports.modelsNow?.()) ?? null)),
      part(() => read(line, (kernel) => kernel.call("cron.list", { limit: JOBS_READ }))),
      part(() => of(server, "channelState")()),
      part(() => read(line, (kernel) => kernel.call("guards.lock_holder", LASTING_PROGRAM))),
    ]);
    const on = (jobs?.items ?? []).filter(({ enabled }) => enabled);
    const timeOf = (utc: string | null | undefined) =>
      utc === null || utc === undefined ? Number.POSITIVE_INFINITY : Date.parse(utc);
    on.sort((a, b) => timeOf(a.next_run_utc) - timeOf(b.next_run_utc));
    const status: PhoneStatus = {
      away: away && {
        is_on: away.is_on,
        until_utc: away.until_utc,
        keeps_awake: away.keeps_awake,
        may_run: away.may_run,
      },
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
      program: holder && holder.holder !== null,
    };
    return answer(c, status);
  });

  route(app, server, "POST", "/api/v1/mobile/away", async (c, session, input) => {
    if (!(await actsNow(server, session)))
      throw new ApiError(403, "ERR_DENIED", "this phone only reads, so it switches nothing");
    const enabled = boolIn(input.fields, "enabled");
    const done = await server.commands.once(
      session,
      input.commandId,
      { act: "phone-away", enabled },
      "asks",
      () => {
        const press = () => switchAway(session, input.commandId, enabled);
        return enabled ? server.awayTurns.run(press) : press();
      },
    );
    return answer(c, done);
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
      (): Promise<Heard> =>
        oneAtOnce(listening, session, "a recording of this phone is heard now", () =>
          hear(Buffer.from(sound, "base64")),
        ),
    );
    return answer(c, heard);
  });

  const speaking = new WeakSet<Session>();
  route(app, server, "POST", "/api/v1/voice/speak", async (c, session, input) => {
    if (!(await actsNow(server, session)))
      throw new ApiError(
        403,
        "ERR_DENIED",
        "this phone only reads, so it gives this computer no work",
      );
    const text = textIn(input.fields, "text", MOST_SPOKEN_LETTERS);
    const form = input.fields.form === undefined ? "ogg" : textIn(input.fields, "form", 3);
    if (form !== "ogg" && form !== "wav") throw badRequest("form has to be ogg or wav");
    const say = of(server, "say");
    // Speaking changes nothing, so a wish that comes twice is spoken twice. Its sound is large and is kept nowhere.
    const spoken: Spoken = await oneAtOnce(speaking, session, "an answer is read aloud now", () =>
      say(text, form),
    );
    // The sound is of words that the page has already had from here.
    return answer(c, spoken, 200, null, { asIs: ["data"] });
  });
}

/** The voice program works for one wish of a session at a time. */
async function oneAtOnce<T>(
  busy: WeakSet<Session>,
  session: Session,
  what: string,
  work: () => Promise<T>,
): Promise<T> {
  if (busy.has(session))
    throw new ApiError(429, "ERR_TOO_MANY", `${what}. Wait until it is done`, "safe");
  busy.add(session);
  try {
    return await work();
  } finally {
    busy.delete(session);
  }
}

/**
 * The mode gives no right to anything. One that is on already is what the person chose, a longer time or other work, and it stays. The page of
 * the computer waits for its turn (`awayTurns`); a terminal or the chat that turns it on between this look and the change is still written over.
 */
async function switchAway(
  { kernel: line }: Session,
  command_id: string,
  enabled: boolean,
): Promise<PhoneAway> {
  const now = async (refused: PhoneAway["refused"] = null): Promise<PhoneAway> => {
    const { is_on, until_utc } = await read(line, (kernel) =>
      kernel.call("kernel.away_mode_status", {}),
    );
    return { is_on, until_utc, refused };
  };
  if (enabled && (await now()).is_on) return now();
  const wish = enabled
    ? { until_utc: new Date(Date.now() + AWAY_MS).toISOString(), may_run: ["cron" as const] }
    : { until_utc: null };
  try {
    await change(line, (kernel) => kernel.call("kernel.away_mode_set", { command_id, ...wish }));
  } catch (error) {
    if (!(error instanceof KernelError && error.code === "ERR_AWAY_REFUSED")) throw error;
    const { machine } = await read(line, (kernel) => kernel.call("kernel.resource_status", {}));
    return now({ battery_percent: machine.battery_percent });
  }
  return now();
}
