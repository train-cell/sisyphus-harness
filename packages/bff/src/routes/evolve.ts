/**
 * The evolution surfaces (plan Appendix B and C): flags and model profiles, the kill switch and automatic promotion, away mode, the
 * radar of ideas, arena reports, the queue of candidates with their approval and rejection, the economics, the gaps, and the search of
 * sessions. The kernel keeps all of it. This server asks it again on each request and keeps nothing of its own.
 */
import {
  contractSchemas,
  KernelError,
  type MethodName,
  type MethodResults,
} from "@harness/protocol";
import { boolIn, boolOptionalIn, type Fields, numberIn, textIn } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import { change, idOf, read } from "../kernel.ts";
import { oneOf, optional, pageOf, queryText, timeIn, wordOf } from "../query.ts";
import { allows, type Session } from "../sessions.ts";
import { type Asked, waitingChanges, yesTo } from "../waiting.ts";
import {
  type AbilityView,
  type BudgetRow,
  type BudgetView,
  type CandidateView,
  type ChangeQueue,
  standingOf,
} from "../wire.ts";
import { idIn } from "./runs.ts";
import { systemOf } from "./sessions.ts";
import { of } from "./setup.ts";
import { type App, answer, type Input, route, type Server } from "./web.ts";

const LONGEST_NAME = 200;
const LONGEST_REASON = 500;
const LONGEST_QUERY = 500;
const DEFAULT_LIMIT = 50;
const DEFAULT_SEARCH_LIMIT = 20;
/** The changes of one part that are read to find where one of them stands. */
const LONGEST_PART_LIST = 200;

/** The kinds of a flag's value, and the JSON type that each of them carries. */
const VALUE_TYPES: Readonly<Record<string, "boolean" | "number" | "string">> = {
  switch: "boolean",
  number: "number",
  text: "string",
};

export function evolveRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/flags", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("flags.list", pageOf(c)))),
  );

  route(app, server, "PUT", "/api/v1/flags", async (c, session, input) => {
    const { fields } = input;
    const setting = {
      flag_id: textIn(fields, "flag_id", LONGEST_NAME),
      model_id: textIn(fields, "model_id", LONGEST_NAME),
      value: flagValueIn(fields, "value"),
      default_value: flagValueIn(fields, "default_value"),
      proven_benefit: boolIn(fields, "proven_benefit"),
      ...optionalTextIn(fields, "evidence_run_id"),
      ...optionalTextIn(fields, "expected"),
    };
    await server.cleaner.mayReplace(await flagNow(session, setting), setting);
    return answer(c, await changeOnce(server, session, input, "flags.set", setting, "flag"));
  });

  route(app, server, "GET", "/api/v1/profiles", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("profiles.list", pageOf(c)))),
  );

  route(app, server, "GET", "/api/v1/budget", async (c, session) =>
    answer(c, await budgetOf(session)),
  );

  route(app, server, "GET", "/api/v1/killswitch", async (c, session) =>
    answer(c, await switches(session)),
  );

  route(app, server, "PUT", "/api/v1/killswitch", async (c, session, input) => {
    const evolution_enabled = boolOptionalIn(input.fields, "evolution_enabled");
    const growth_enabled = boolOptionalIn(input.fields, "growth_enabled");
    if (evolution_enabled === undefined && growth_enabled === undefined)
      throw badRequest("say which switch to change: evolution_enabled or growth_enabled");
    const wish = {
      ...(evolution_enabled === undefined ? {} : { evolution_enabled }),
      ...(growth_enabled === undefined ? {} : { growth_enabled }),
    };
    return answer(
      c,
      await changeOnce(server, session, input, "guards.set_killswitch", wish, "killswitch"),
    );
  });

  route(app, server, "GET", "/api/v1/autopromote", async (c, session) =>
    answer(c, (await switches(session)).autopromote),
  );

  route(app, server, "PUT", "/api/v1/autopromote", async (c, session, input) => {
    const enabled = boolIn(input.fields, "enabled");
    const after = await changeOnce<{ autopromote: unknown }>(
      server,
      session,
      input,
      "guards.set_autopromote",
      { enabled },
      "autopromote",
    );
    return answer(c, after.autopromote);
  });

  route(app, server, "GET", "/api/v1/away", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("kernel.away_mode_status", {}))),
  );

  // An on needs its end and its reason; an off is the kernel's end (until_utc null) and has no reason or limits.
  route(app, server, "POST", "/api/v1/away", async (c, session, input) => {
    const enabled = boolIn(input.fields, "enabled");
    const limits = ["may_run", "max_tokens", "max_cost_usd"].filter(
      (name) => input.fields[name] !== undefined,
    );
    if (!enabled && (input.fields.reason !== undefined || limits.length > 0))
      throw badRequest("an off has no reason and no limits: send enabled false alone");
    if (!enabled) {
      return answer(
        c,
        await changeOnce(
          server,
          session,
          input,
          "kernel.away_mode_set",
          { until_utc: null },
          "away-off",
        ),
      );
    }
    const may_run = input.fields.may_run;
    if (
      may_run !== undefined &&
      (!Array.isArray(may_run) || may_run.some((one) => typeof one !== "string"))
    )
      throw badRequest("may_run has to be a list of texts");
    const max_cost_usd = input.fields.max_cost_usd;
    if (
      max_cost_usd !== undefined &&
      (typeof max_cost_usd !== "number" || !Number.isFinite(max_cost_usd) || max_cost_usd < 0)
    )
      throw badRequest("max_cost_usd has to be a number of zero or more");
    const params: Record<string, unknown> = {
      until_utc: textIn(input.fields, "until_utc", 64),
      reason: textIn(input.fields, "reason", 200),
    };
    if (may_run !== undefined) params.may_run = may_run;
    if (input.fields.max_tokens !== undefined)
      params.max_tokens = numberIn(input.fields, "max_tokens");
    if (max_cost_usd !== undefined) params.max_cost_usd = max_cost_usd;
    return answer(
      c,
      await changeOnce(server, session, input, "kernel.away_mode_set", params, "away-on"),
    );
  });

  // A rollback takes back the promoted version of one part, and only the one the person looked at: the page names its digest, and a
  // version that was promoted meanwhile is not taken back. The look is inside the command, so the same command gives the same answer.
  route(app, server, "POST", "/api/v1/evolve/rollback/:artifactId", async (c, session, input) => {
    const artifact_id = idOf(c.req.param("artifactId") ?? "");
    if (
      input.fields.force_overwrite_drift !== undefined &&
      typeof input.fields.force_overwrite_drift !== "boolean"
    )
      throw badRequest("force_overwrite_drift has to be true or false");
    const force = input.fields.force_overwrite_drift === true;
    const reason = textIn(input.fields, "reason", 200);
    const candidate_sha256 = textIn(input.fields, "candidate_sha256", 64);
    if (!/^[0-9a-f]{64}$/.test(candidate_sha256))
      throw badRequest(
        "candidate_sha256 has to be the digest of the promoted version, 64 hex letters",
      );
    // Over changed files the page sends the digest of the edit it has seen, and nothing else is taken back.
    const seen = force ? textIn(input.fields, "edited_sha256", 64) : null;
    if (seen !== null && !/^[0-9a-f]{64}$/.test(seen))
      throw badRequest("edited_sha256 has to be the digest of the edited file, 64 hex letters");
    const with_later = boolOptionalIn(input.fields, "with_later") ?? false;
    return answer(
      c,
      await server.commands.once(
        session,
        input.commandId,
        { act: "rollback", artifact_id, candidate_sha256, reason, with_later, seen },
        "asks",
        async () => {
          const { candidate } = await promotedOf(session, artifact_id);
          if (candidate.candidate_sha256 !== candidate_sha256)
            throw new ApiError(
              409,
              "ERR_STALE_BASE",
              "another version was promoted meanwhile. Look at the page again",
            );
          // Only the edit that the person has seen is overwritten: a file edited once more is refused, and nothing is written.
          const drift = await read(session.kernel, (kernel) =>
            kernel.call("store.check_drift", { artifact_id }),
          );
          const edited = force && drift.drifted ? seen : null;
          if (edited !== null && drift.live !== edited)
            throw new ApiError(
              409,
              "ERR_STALE_BASE",
              "the file was edited again since you looked. Look at the page again",
            );
          const story = await change(session.kernel, (kernel) =>
            kernel.call("promotion.roll_back", {
              command_id: input.commandId,
              candidate_id: candidate.candidate_id,
              reason,
              with_later,
              ...(edited === null ? {} : { edited_sha256: edited }),
            }),
          );
          // The kernel keeps the copy of the edits under the digest of the edit, in the store of the app home.
          return {
            ...story,
            drift_copy: edited === null ? null : `store/artifacts/${artifact_id}/drift/${edited}`,
          };
        },
      ),
    );
  });

  route(app, server, "GET", "/api/v1/ideas", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("ideas.list", pageOf(c)))),
  );

  route(app, server, "GET", "/api/v1/arena/runs", async (c, session) => {
    const page = await read(session.kernel, (kernel) => kernel.call("arena.list_runs", pageOf(c)));
    return answer(c, page);
  });

  route(app, server, "GET", "/api/v1/arena/runs/:id", async (c, session) => {
    const arena_run_id = idOf(idIn(c));
    return answer(
      c,
      await read(session.kernel, (kernel) => kernel.call("arena.get_run", { arena_run_id })),
    );
  });

  route(app, server, "GET", "/api/v1/evolve/queue", async (c, session) => {
    const artifact_id = queryText(c, "artifact_id");
    const cluster_id = queryText(c, "cluster_id");
    const status = oneOf(c, "status", CANDIDATE_STATUSES);
    const { limit = DEFAULT_LIMIT, cursor } = pageOf(c);
    const about = {
      ...optional("artifact_id", artifact_id),
      ...optional("cluster_id", cluster_id),
    };
    const page = await queueOf(session, { ...about, ...optional("status", status) }, limit, cursor);
    // Asked about one part, the page also sees whether its files were edited by hand: the digest of those edits is what a rollback names.
    const drift =
      artifact_id === undefined
        ? null
        : await read(session.kernel, (kernel) => kernel.call("store.check_drift", { artifact_id }));
    const queue: ChangeQueue = {
      ...page,
      drift: drift === null ? null : { drifted: drift.drifted, live_sha256: drift.live },
    };
    return answer(c, queue);
  });

  // The story is there for a correction that the person has taught and for a change that the gate has not judged yet: then the
  // decision is null, and the story says where the change stands (status, reason, way, what waits for whom).
  route(app, server, "GET", "/api/v1/evolve/candidates/:id", async (c, session) => {
    const candidate_id = idOf(idIn(c));
    const decision = await read(session.kernel, (kernel) =>
      kernel.call("promotion.decision", { candidate_id }),
    );
    const story = await read(session.kernel, (kernel) =>
      kernel.call("promotion.rollout", { candidate_id }),
    );
    // Where the change stands for the person comes from the same rule as the queue: the proposal of the part, read by `standingOf`.
    // A part with more changes than one page is not searched further, and then the kernel's own status stands.
    const parts = await read(session.kernel, (kernel) =>
      kernel.call("promotion.candidates", {
        artifact_id: story.artifact_id,
        limit: LONGEST_PART_LIST,
      }),
    );
    const proposal = parts.items.find(({ candidate }) => candidate.candidate_id === candidate_id);
    const standing = proposal === undefined ? story.status : standingOf(proposal);
    const view: CandidateView = { candidate_id, decision, story, standing };
    return answer(c, view);
  });

  // The lines of a change, file by file, as the terminal shows them. The port reads the store and compares every file with its manifest;
  // a file that is not what the manifest says is refused, and the answer says so.
  route(app, server, "GET", "/api/v1/evolve/candidates/:id/change", async (c) => {
    const candidate_id = idOf(idIn(c));
    const found = await of(server, "linesOfChange")(candidate_id);
    if (found === null) throw new ApiError(404, "ERR_NOT_FOUND", "there is no such change");
    if (found.kind === "damaged") throw new ApiError(409, "ERR_LEARN_DRIFT", found.reason);
    return answer(c, { candidate_id, files: found.files });
  });

  route(app, server, "POST", "/api/v1/evolve/candidates/:id/approve", async (c, session, input) => {
    const candidate_id = idOf(idIn(c));
    const candidate_sha256 = textIn(input.fields, "candidate_sha256", 64);
    const { method, params } = await yesTo(session, candidate_id, candidate_sha256);
    return answer(c, await changeOnce(server, session, input, method, params, "approve"));
  });

  route(app, server, "POST", "/api/v1/evolve/candidates/:id/reject", async (c, session, input) => {
    const candidate_id = idOf(idIn(c));
    const reason = textIn(input.fields, "reason", LONGEST_REASON);
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "promotion.reject",
        { candidate_id, reason },
        "reject",
      ),
    );
  });

  route(app, server, "GET", "/api/v1/evolve/economics", async (c, session) =>
    answer(
      c,
      await read(session.kernel, (kernel) =>
        kernel.call("promotion.accounts", {
          limit: pageOf(c, DEFAULT_LIMIT).limit ?? DEFAULT_LIMIT,
        }),
      ),
    ),
  );

  // What this computer may carry and the measured level of one model (plan Appendix J3). A model is named by its three words together.
  route(app, server, "GET", "/api/v1/ability", async (c, session) => {
    const provider_id = queryText(c, "provider_id");
    const model_id = queryText(c, "model_id");
    const version = queryText(c, "version");
    const quantization = queryText(c, "quantization");
    const named = [provider_id, model_id, version].filter((one) => one !== undefined).length;
    if (named !== 0 && named !== 3)
      throw badRequest("a model is named by provider_id, model_id and version together");
    const hardware = await read(session.kernel, (kernel) => kernel.call("ability.hardware", {}));
    const model =
      provider_id === undefined || model_id === undefined || version === undefined
        ? null
        : await read(session.kernel, (kernel) =>
            kernel.call("ability.level", {
              provider_id,
              model_id,
              version,
              ...optional("quantization", quantization),
            }),
          );
    const view: AbilityView = { hardware, model };
    return answer(c, view);
  });

  route(app, server, "GET", "/api/v1/brake", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("ability.brake", {}))),
  );

  // The owner lets one model go on, or everybody. The page shows what will change and asks first; the server releases what it names.
  route(app, server, "POST", "/api/v1/brake/release", async (c, session, input) => {
    const named = ["provider_id", "model_id"].filter((name) => input.fields[name] !== undefined);
    if (named.length === 1)
      throw badRequest(
        "a model is released with provider_id and model_id together, or all at once without them",
      );
    const params =
      named.length === 0
        ? {}
        : {
            model: {
              provider_id: textIn(input.fields, "provider_id", LONGEST_NAME),
              model_id: textIn(input.fields, "model_id", LONGEST_NAME),
            },
          };
    return answer(
      c,
      await changeOnce(server, session, input, "ability.release_brake", params, "release_brake"),
    );
  });

  // The last state that passed the full suite, and what a restore would move back now (plan Appendix J4). A person reads it first.
  route(app, server, "GET", "/api/v1/restore/preview", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("store.last_good", {}))),
  );

  // Brings the last good state back in one step. The live version that the preview named must still be the live one, so a change
  // that came after the preview is refused and the preview is read again. A file that a person has edited stays, and the kernel names it.
  route(app, server, "POST", "/api/v1/restore", async (c, session, input) => {
    const state_id = idOf(textIn(input.fields, "state_id", LONGEST_NAME));
    const live_sha256 = textIn(input.fields, "live_sha256", 64);
    // The live version is compared only for a new command. A command that is known gets the answer it got the first time, also
    // when the restore itself has moved the live version. The digest is part of the command, so another digest is another wish.
    const shownLive = async (): Promise<void> => {
      const preview = await read(session.kernel, (kernel) => kernel.call("store.last_good", {}));
      if (preview.live_sha256 !== live_sha256)
        throw new ApiError(
          409,
          "ERR_STALE_BASE",
          "the live version has moved since the preview: read the preview again",
        );
    };
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "store.restore_good",
        { state_id },
        "restore",
        true,
        { state_id, live_sha256 },
        shownLive,
      ),
    );
  });

  route(app, server, "GET", "/api/v1/evolve/gaps", async (c) => {
    const since_utc = timeIn(c, "since");
    if (since_utc === undefined) throw badRequest("since has to be a UTC time: from when on");
    const gaps = await read(systemOf(server), (kernel) =>
      kernel.call("ledger.query_gaps", { since_utc }),
    );
    return answer(c, { items: gaps });
  });

  // Registered before the sessions of one ID, because the first route that fits answers.
  route(app, server, "GET", "/api/v1/sessions/search", async (c, session) => {
    const query = c.req.query("q");
    if (query === undefined || query.trim() === "" || [...query].length > LONGEST_QUERY)
      throw badRequest(`q has to be a text with 1 to ${LONGEST_QUERY} letters`);
    const project_id = queryText(c, "project_id");
    if (project_id === undefined && session.grant.projects !== null)
      throw badRequest("name the project_id to search in: this session sees only some projects");
    const { limit = DEFAULT_SEARCH_LIMIT, cursor } = pageOf(c);
    const page = await read(session.kernel, (kernel) =>
      kernel.call("ledger.session_search", {
        query,
        limit,
        ...optional("cursor", cursor),
        ...optional("session_id", queryText(c, "session_id")),
        ...optional("git_branch", queryText(c, "branch")),
        ...optional("outcome", wordOf(c, "outcome", contractSchemas.TerminalState)),
        ...optional("since", timeIn(c, "since")),
        ...optional("until", timeIn(c, "until")),
        ...(project_id === undefined
          ? { all_projects: true }
          : { project_id, all_projects: false }),
      }),
    );
    // A hit of another project is not shown, whatever the kernel found.
    return answer(c, {
      items: page.items.filter((hit) => allows(session.grant, hit.project_id)),
      next_cursor: page.next_cursor,
    });
  });
}

/** Intentionally empty: the step before a change when there is none to take, so nothing is looked at first. */
const NO_STEP = async (): Promise<void> => {};

/**
 * A change of the kernel that the page asks for once, with one command. The kernel repeats its answer for the same command, when the
 * method says so (`sendCommand`). A method that does not repeat is kept here by this server, so its fingerprint must hold no secret.
 */
export async function changeOnce<T>(
  server: Server,
  session: Session,
  input: Input,
  method: MethodName,
  params: Record<string, unknown>,
  act: string,
  sendCommand = true,
  fingerprint: Record<string, unknown> = params,
  /** Runs inside what is done once, before the change: a command that is known gets its first answer, and this step is not run again. */
  before: () => Promise<void> = NO_STEP,
): Promise<T> {
  return server.commands.once(
    session,
    input.commandId,
    { act, ...fingerprint },
    sendCommand ? "asks" : "stays",
    async () => {
      await before();
      return change(session.kernel, (kernel) =>
        kernel.call(method, sendCommand ? { command_id: input.commandId, ...params } : params),
      ) as Promise<T>;
    },
  );
}

/** What a flag says now. One that nobody has set says nothing. */
async function flagNow(
  session: Session,
  { flag_id, model_id }: { flag_id: string; model_id: string },
) {
  try {
    return await read(session.kernel, (kernel) => kernel.call("flags.get", { flag_id, model_id }));
  } catch (error) {
    if (error instanceof KernelError && error.code === "ERR_NOT_FOUND") return null;
    throw error;
  }
}

/** The promoted version of one part: the one that a rollback takes back. A part with none has nothing to take back. */
async function promotedOf(session: Session, artifact_id: string) {
  const page = await read(session.kernel, (kernel) =>
    kernel.call("promotion.candidates", { artifact_id, status: "promoted", limit: 1 }),
  );
  const [promoted] = page.items;
  if (promoted === undefined)
    throw new ApiError(
      409,
      "ERR_INVALID_TRANSITION",
      "no version of this part is promoted, so there is nothing to roll back",
    );
  return promoted;
}

async function switches(session: Session) {
  return read(session.kernel, (kernel) => kernel.call("guards.killswitch_status", {}));
}

/** `awaiting_approval` is the question of a person for what waits for them. Every other state is asked of the kernel as it stands. */
async function queueOf(
  session: Session,
  asked: Asked,
  limit: number,
  cursor: string | undefined,
): Promise<Omit<ChangeQueue, "drift">> {
  if (asked.status === "awaiting_approval") {
    if (cursor !== undefined) throw badRequest("the list of what waits for a person has no cursor");
    return waitingChanges(session, asked, limit);
  }
  const page = await read(session.kernel, (kernel) =>
    kernel.call("promotion.candidates", { ...asked, limit, ...optional("cursor", cursor) }),
  );
  return { ...page, has_more: page.next_cursor !== null };
}

/** The states of a candidate, as the kernel names them. A query with another one is refused. */
const CANDIDATE_STATUSES = [
  "approved",
  "awaiting_approval",
  "canary",
  "evaluating",
  "promoted",
  "rejected",
  "rolled_back",
  "shadow",
  "staged",
  "undecided",
] as const;

/** A flag's value as the kernel has it: a switch, a number or a text, with the value of its kind. */
function flagValueIn(
  fields: Fields,
  name: string,
): { kind: string; value: boolean | number | string } {
  const value = fields[name];
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw badRequest(`${name} has to be a switch, a number or a text, with its value`);
  const { kind, value: inner } = value as { kind?: unknown; value?: unknown };
  if (
    typeof kind !== "string" ||
    !Object.hasOwn(VALUE_TYPES, kind) ||
    typeof inner !== VALUE_TYPES[kind]
  )
    throw badRequest(`${name} has to be a switch, a number or a text, with its value`);
  return { kind, value: inner as boolean | number | string };
}

function optionalTextIn(fields: Fields, name: string): Record<string, string> {
  return fields[name] === undefined || fields[name] === null
    ? {}
    : { [name]: textIn(fields, name, LONGEST_NAME) };
}

/** The file of the owner's limits, as the kernel reads it. Nothing else names it: the page shows it in red when it cannot be read. */
const LIMITS_FILE = "config/limits.json";

/**
 * What the owner allows and what is used of it. The kernel reads the file and judges each call: this asks it with no call at all (zero
 * tokens, no price), once for all providers and once for each provider the file names, because a provider has its own day. A file that
 * cannot be read is said so, and nothing is shown as a limit that was not read.
 */
async function budgetOf(session: Session): Promise<BudgetView> {
  const asked = (provider_id: string) =>
    read(session.kernel, (kernel) =>
      kernel.call("guards.owner_budget", { provider_id, tokens_high: 0 }),
    );
  let all: Awaited<ReturnType<typeof asked>>;
  try {
    all = await asked("");
  } catch (error) {
    if (error instanceof KernelError && error.code === "ERR_SETTINGS_INVALID")
      return {
        file: LIMITS_FILE,
        state: "unreadable",
        reason: error.message,
        rows: [],
        trials: [],
        wrong_days: [],
      };
    throw error;
  }
  const named = [...new Set(all.limits.map(({ path }) => providerOfPath(path)).filter(isText))];
  const perProvider = new Map<string, Awaited<ReturnType<typeof asked>>>();
  for (const id of named) perProvider.set(id, await asked(id));
  const capOf = (place: string) => ({
    tokens: limitValue(all.limits, `${place}/max_tokens`),
    usd: limitValue(all.limits, `${place}/max_cost_usd`),
    owner: all.limits.some(
      ({ path, set_by }) => path.startsWith(`${place}/`) && set_by === "owner",
    ),
  });
  const row = (
    scope: BudgetRow["scope"],
    name: string | null,
    cap: ReturnType<typeof capOf>,
    totals: Totals | null,
  ): BudgetRow => {
    const held = totals?.reserved_tokens ?? null;
    const used = totals === null ? null : totals.settled_tokens + totals.uncertain_tokens;
    const usd = totals?.cost_known_usd ?? null;
    return {
      scope,
      name,
      set_by: cap.owner ? "owner" : "default",
      limit_tokens: cap.tokens,
      limit_usd: cap.usd,
      used_tokens: used,
      held_tokens: held,
      left_tokens:
        cap.tokens === null || used === null || held === null
          ? null
          : Math.max(0, cap.tokens - used - held),
      used_usd: usd,
      left_usd: cap.usd === null || usd === null ? null : Math.max(0, cap.usd - usd),
      unknown_price_calls: totals?.unknown_cost_entries ?? null,
    };
  };
  const rows: BudgetRow[] = [
    row("turn", null, capOf("/turn"), null),
    row("day", null, capOf("/day"), all.day),
    row("month", null, capOf("/month"), all.month),
    ...named.map((id) =>
      row(
        "provider",
        id,
        capOf(`/providers/${pointerPart(id)}`),
        perProvider.get(id)?.provider_day ?? null,
      ),
    ),
    row("every_other_provider", null, capOf("/provider_day"), null),
  ];
  return {
    file: LIMITS_FILE,
    state: "read",
    reason: null,
    rows,
    trials: ["max_per_cluster", "cooldown_hours", "max_per_day", "max_days"].flatMap((name) => {
      const value = limitValue(all.limits, `/trials/${name}`);
      return value === null ? [] : [{ name, value }];
    }),
    wrong_days: all.limits.flatMap(({ path, value }) =>
      path === "/wrong_days" && Array.isArray(value) ? value.filter(isText) : [],
    ),
  };
}

type Totals = MethodResults["guards.owner_budget"]["day"];
const isText = (value: unknown): value is string => typeof value === "string";

/** The value of one limit as the kernel shows it; null is no limit. */
function limitValue(limits: readonly { path: string; value: unknown }[], path: string) {
  const found = limits.find((one) => one.path === path)?.value;
  return typeof found === "number" ? found : null;
}

/** The provider a limit of the file belongs to, from its path `/providers/<id>/…`; the ID has its slashes escaped as the file does. */
function providerOfPath(path: string): string | null {
  const match = /^\/providers\/([^/]+)\//.exec(path);
  return match?.[1] === undefined ? null : match[1].replaceAll("~1", "/").replaceAll("~0", "~");
}

/** The part of a JSON pointer for one provider ID. */
const pointerPart = (id: string) => id.replaceAll("~", "~0").replaceAll("/", "~1");
