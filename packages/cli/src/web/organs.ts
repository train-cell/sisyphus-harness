/**
 * What the terminal's `plugins` command says about each plugin, for the page (plan §11; M7.4 R27 and R28): the engine's account of every
 * plugin with the words of the terminal, the eight kinds of organ, and what waits for the person. It reads only. The engine writes nothing
 * here, and the kernel keeps its records as it does for the terminal.
 */
import { PassThrough, Readable } from "node:stream";
import type {
  SiteOrgan,
  SiteOrganComing,
  SiteOrganMoved,
  SiteOrgansView,
  SiteOrganWait,
  SiteOrganWish,
} from "@harness/bff";
import { isDamaged } from "@harness/bff/wire";
import { BRAND, type KernelClient, type Proposal } from "@harness/protocol";
import { Refused } from "../errors.ts";
import { idOf, shortChange } from "../history/about.ts";
import { allChanges } from "../history/changes.ts";
import type { Language } from "../history/language.ts";
import { setAsideFor, trialText, waitsForTrial } from "../history/trial.ts";
import { wordsIn } from "../history/words.ts";
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { missingParts, missingText } from "../parts/missing.ts";
import { CASE_OF_A_PLUGIN } from "../plugins/add-gate.ts";
import { isRule, NOTHING, refusal, whyItStays } from "../plugins/commands.ts";
import type { Plugin, Reviewed } from "../plugins/engine.ts";
import { bringBack, putAway, turnOn } from "../plugins/moves.ts";
import { pluginWords } from "../plugins/words.ts";
import { askPython } from "../trials/python.ts";

type Words = ReturnType<typeof pluginWords>;

/** The eight kinds of organ that the contract names (`packages/protocol/src/organ.generated.ts`, OrganKind), in its order. */
export const ORGAN_KINDS = [
  "skill_hook",
  "tokenizer",
  "toolpack",
  "automation",
  "gateway",
  "backend",
  "surface",
  "memory_context",
] as const;

/** The Homeostasis numbers that the engine counts for each plugin: the metrics of the account. */
const METRICS = [
  "uses",
  "errors",
  "wrong",
  "offered",
  "days_in_state",
  "prompt_tokens_30d",
] as const;

/** The longest the engine may take to account the plugins. A page that waits for it does not wait longer than this. */
const ACCOUNTS_MS = 60_000;

/** The plugins of this computer, as the engine accounts them. A missing engine is said with its reason, and nothing is counted here. */
export async function organsViewOf(
  env: Io["env"],
  appHome: string,
  door: KernelDoor,
  language: Language,
): Promise<SiteOrgansView> {
  // A home that nobody has used has nothing to account: the terminal shows nothing and asks no engine, and so does the page.
  if (!door.hasHome) return viewOf(NOTHING, pluginWords(language));
  // The engine reads its records through the kernel, so the kernel runs first, as the terminal's list does.
  const system = await door.system();
  let said: Awaited<ReturnType<typeof askPython>>;
  try {
    said = await askPython({
      args: ["-m", "harness_evolve", "homeostasis", "accounts", "--app-home", appHome],
      io: quietIo(env, appHome),
    });
  } catch (error) {
    return {
      kind: "unavailable",
      reason: error instanceof Error ? error.message : "the engine is not there",
    };
  }
  if (said.code !== 0)
    return {
      kind: "unavailable",
      reason: `the review broke off: ${said.err.trim().split("\n").at(-1) ?? said.code}`,
    };
  const view = viewOf(
    JSON.parse(said.out) as Reviewed,
    pluginWords(language),
    await cameBack(system),
  );
  const missing = (await missingParts(system, appHome)).map((one) => ({
    code: "part_missing",
    text: missingText(one, language),
  }));
  return {
    ...view,
    problems: [...view.problems, ...missing],
    coming: await comingIn(system, language),
  };
}

/** The plugins that wait for their trial: what a person has added, and the tools that the harness has made. */
async function comingIn(
  system: KernelClient,
  language: Language,
): Promise<readonly SiteOrganComing[]> {
  const waiting = [];
  for await (const one of allChanges(system))
    if (!isDamaged(one) && isPlugin(one.candidate) && waitsForTrial(one)) waiting.push(one);
  const aside = await setAsideFor(system, waiting);
  return waiting.map((one) => {
    const candidate_id = idOf(one);
    const set = aside.get(candidate_id);
    const act = set === undefined ? "undo" : "evolve prove";
    return {
      ...{ organ_id: one.candidate.artifact_id, candidate_id, can_be_tried: set !== undefined },
      text: trialText(set, language, wordsIn(language)),
      command: `${BRAND.command} ${act} ${shortChange(candidate_id)}`,
    };
  });
}

/** `plugin add` names its cases so, and a tool pack or a job on offer is a plugin wherever it comes from. */
const isPlugin = ({ cluster_id, artifact_type }: Proposal["candidate"]): boolean =>
  cluster_id.startsWith(CASE_OF_A_PLUGIN) || GROWN.has(artifact_type);

const GROWN: ReadonlySet<string> = new Set(["mcp_policy", "cron_blueprint"]);

/** When each plugin came back: until then its account says that it was in the archive or turned off. An account that does not know it is left out. */
async function cameBack(system: KernelClient): Promise<ReadonlyMap<string, string>> {
  const isAway = (state: string | undefined) => state === "archived" || state === "disabled";
  const found = new Map<string, string>();
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof accountsAfter>> = await accountsAfter(system, cursor);
    for (const { organ_id, state, state_before, state_since_utc } of page.items)
      if (!isAway(state) && isAway(state_before)) found.set(organ_id, state_since_utc);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return found;
}

const accountsAfter = (system: KernelClient, cursor: string | null) =>
  system.call("ledger.organ_accounts", { limit: 200, ...(cursor === null ? {} : { cursor }) });

/** Nobody answers the engine here: its input is empty, and what it prints is its answer. */
export function quietIo(env: Io["env"], appHome: string): Io {
  return {
    stdin: Readable.from([]),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    env,
    cwd: appHome,
    interrupted: AbortSignal.timeout(ACCOUNTS_MS),
  };
}

/**
 * What a person does with a plugin on the page, by the acts of the terminal (`plugins archive`, `plugins restore`, `plugin on`). A refusal
 * that the terminal has words for is an answer; anything else that goes wrong is thrown.
 */
export async function moveOrganOf(
  env: Io["env"],
  door: KernelDoor,
  { organ_id, act, command_id, language }: SiteOrganWish,
): Promise<SiteOrganMoved> {
  const words = pluginWords(language);
  const refused = (code: string): SiteOrganMoved => {
    return { kind: "refused", code, text: refusal(code, organ_id, words) };
  };
  if (!door.hasHome) return refused("ERR_NOT_FOUND");
  const hands = { io: quietIo(env, door.appHome), kernel: door };
  try {
    const moved = await MOVES[act](hands, organ_id, { command_id });
    return { kind: "moved", ...(moved ?? { organ_id, before: "disabled", after: "active" }) };
  } catch (error) {
    if (error instanceof Refused && words.refused[error.code] !== undefined)
      return refused(error.code);
    throw error;
  }
}
const MOVES = { archive: putAway, restore: bringBack, enable: turnOn } as const;

function viewOf(
  reviewed: Reviewed,
  words: Words,
  back: ReadonlyMap<string, string> = new Map(),
): Extract<SiteOrgansView, { readonly kind: "answered" }> {
  return {
    kind: "answered",
    switched_on: reviewed.switched_on,
    evolves: reviewed.evolves,
    automatic: reviewed.automatic,
    kinds: ORGAN_KINDS.map((kind) => ({ kind, text: words.kinds[kind] ?? kind })),
    metrics: METRICS,
    organs: reviewed.accounts.map((plugin) => {
      const came_back_utc = back.get(plugin.organ_id);
      return {
        ...organOf(plugin, words),
        ...(came_back_utc === undefined ? {} : { came_back_utc }),
      };
    }),
    waits: reviewed.proposals.map(
      (one): SiteOrganWait => ({
        organ_id: one.organ_id,
        kind: one.kind,
        text: words.proposals[one.kind]?.(one.organ_id, one.with_.join(", ")) ?? one.kind,
        reason: one.reason,
        reason_text: reasonOf(one, words),
        numbers: one.numbers,
      }),
    ),
    problems: reviewed.problems.map(({ code, about, error }) => ({
      code,
      text: words.problems[code]?.(about, error ?? "") ?? code,
    })),
  };
}

function organOf(plugin: Plugin, words: Words): SiteOrgan {
  const why = whyItStays(plugin);
  return {
    organ_id: plugin.organ_id,
    kind: plugin.kind,
    kind_text: isRule(plugin) ? words.rule : (words.kinds[plugin.kind ?? ""] ?? ""),
    state: plugin.state,
    state_text: words.states[plugin.state] ?? plugin.state,
    ring: plugin.ring,
    pinned: plugin.pinned,
    at_work: plugin.at_work,
    numbers: plugin.numbers,
    reason: plugin.reason,
    reason_text: reasonOf(plugin, words),
    why_stays: why === null ? null : { code: why, text: refusal(why, plugin.organ_id, words) },
  };
}

const reasonOf = ({ reason, numbers }: Pick<Plugin, "reason" | "numbers">, words: Words): string =>
  words.reasons[reason]?.(numbers) ?? reason;
