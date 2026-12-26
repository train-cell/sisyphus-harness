/**
 * What the terminal's `plugins` command says about each plugin, for the page (plan §11; M7.4 R27 and R28): the engine's account of every
 * plugin with the words of the terminal, the eight kinds of organ, and what waits for the person. It reads only. The engine writes nothing
 * here, and the kernel keeps its records as it does for the terminal.
 */
import { PassThrough, Readable } from "node:stream";
import type { SiteOrgan, SiteOrgansView, SiteOrganWait } from "@harness/bff";
import type { Language } from "../history/language.ts";
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { isRule, NOTHING, refusal, whyItStays } from "../plugins/commands.ts";
import type { Plugin, Reviewed } from "../plugins/engine.ts";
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
  await door.system();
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
  return viewOf(JSON.parse(said.out) as Reviewed, pluginWords(language));
}

/** Nobody answers the engine here: its input is empty, and what it prints is its answer. */
function quietIo(env: Io["env"], appHome: string): Io {
  return {
    stdin: Readable.from([]),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    env,
    cwd: appHome,
    interrupted: AbortSignal.timeout(ACCOUNTS_MS),
  };
}

function viewOf(reviewed: Reviewed, words: Words): SiteOrgansView {
  return {
    kind: "answered",
    switched_on: reviewed.switched_on,
    evolves: reviewed.evolves,
    automatic: reviewed.automatic,
    kinds: ORGAN_KINDS.map((kind) => ({ kind, text: words.kinds[kind] ?? kind })),
    metrics: METRICS,
    organs: reviewed.accounts.map((plugin) => organOf(plugin, words)),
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
