/** `plugins`: what each plugin is used for in 30 days and what follows from it, in the hands of the person (plan §10.7, H3, H12). */
import { BRAND } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { Refused, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { mustAgree, YES } from "../history/ask.ts";
import { type Language, languageOf } from "../history/language.ts";
import { wordsIn } from "../history/words.ts";
import { type MissingPart, missingParts, missingText } from "../parts/missing.ts";
import { facts, type Look, wrapped } from "../show/look.ts";
import { engineSays, type Moved, type Plugin, type Reviewed } from "./engine.ts";
import { bringBack, putAway } from "./moves.ts";
import { pluginWords } from "./words.ts";

type Words = ReturnType<typeof pluginWords>;

const wordsFor = ({ io }: Invocation): Words => pluginWords(languageOf(io.env));
const ID = `ID is the name of a plugin, as ${BRAND.command} plugins shows it.`;

export const plugins: Command = {
  name: "plugins",
  places: [],
  options: {},
  summary: "what each plugin is used for and costs, and which ones nobody needs",
  help: `It counts the last 30 days of real work and changes nothing.
  ${BRAND.command} plugins review        count now, and mark what nobody uses (needs the flag evolve.homeostasis)
  ${BRAND.command} plugins archive ID    put one away, with every byte
  ${BRAND.command} plugins restore ID    bring it back`,
  async run(invocation) {
    const { output, look } = invocation;
    const words = wordsFor(invocation);
    const seen = await lookAt(invocation, "accounts");
    output.result(seen, () => reviewedText(seen, words, look, languageOf(invocation.io.env)));
    return EXIT.success;
  },
};

export const pluginsReview: Command = {
  name: "plugins review",
  places: [],
  options: {},
  summary: "count what the plugins were used for, and mark the ones that nobody uses",
  help: `It needs the flag evolve.homeostasis. A tool pack that nobody uses leaves the prompt and can still be found; every other plugin is
only marked. After 30 more days without use one that is only text goes into the archive when you have switched on
${BRAND.command} evolve auto. In every other case you decide.
While the lasting program runs, the night does the same (${BRAND.command} daemon start). Without it the plugins are looked at when you call this.`,
  async run(invocation) {
    const { output, look } = invocation;
    const words = wordsFor(invocation);
    const seen = await lookAt(invocation, "review");
    output.result(seen, () =>
      [
        reviewedText(seen, words, look, languageOf(invocation.io.env)),
        changedText(seen, words, look),
      ].join("\n\n"),
    );
    return EXIT.success;
  },
};

export const pluginsArchive: Command = {
  name: "plugins archive",
  places: ["ID"],
  options: YES,
  summary: "put a plugin away with every byte it has",
  help: `${ID}
  -y, --yes       do not ask again. Needed where there is no terminal
One that is pinned stays, and so does one that a run works with at this moment.`,
  async run(invocation) {
    const { given, io, output, look } = invocation;
    const [id = ""] = given.places;
    const words = wordsFor(invocation);
    const { accounts } = await lookAt(invocation, "accounts");
    const found = accounts.find(({ organ_id }) => organ_id === id);
    if (found === undefined) throw new UsageError(refusal("ERR_NOT_FOUND", id, words));
    // Said before the question. The engine asks all of it again after the yes.
    const why = whyItStays(found);
    if (why !== null) throw refusedAs(why, id, words);
    const shown = [
      facts([[id, saidOf(found, words)]], look.width),
      wrapped(words.ask(id, found.ring !== null && found.ring !== "ring_2a"), look.width),
    ].join("\n");
    await mustAgree(invocation, shown, words.askYes, wordsIn(languageOf(io.env)));
    const done = await asked(invocation, words, putAway, id);
    output.result(done, () => `${look.good(words.away(id))}\n${words.wayBack(id)}`);
    return EXIT.success;
  },
};

export const pluginsRestore: Command = {
  name: "plugins restore",
  places: ["ID"],
  options: {},
  summary: "bring a plugin back out of the archive",
  help: `${ID}
It comes back byte for byte, works with every switch off, and gets 30 days before anybody judges it again.`,
  async run(invocation) {
    const { given, output, look } = invocation;
    const [id = ""] = given.places;
    const words = wordsFor(invocation);
    const done = await asked(invocation, words, bringBack, id);
    output.result(done, () => look.good(words.back(id)));
    return EXIT.success;
  },
};

export const PLUGINS: readonly Command[] = [plugins, pluginsReview, pluginsArchive, pluginsRestore];

/** What is known in a home that nobody has used: nothing, and no engine is asked. */
export const NOTHING: Reviewed = {
  switched_on: false,
  evolves: false,
  automatic: false,
  accounts: [],
  steps: [],
  proposals: [],
  problems: [],
};

/** Nothing is known in a home that nobody has used, and a look does not make one. */
async function lookAt(invocation: Invocation, what: "accounts" | "review"): Promise<Seen> {
  const { kernel } = invocation;
  if (!kernel.hasHome) return { ...NOTHING, missing: [] };
  const seen = await engineSays<Reviewed>(invocation, what);
  return { ...seen, missing: await missingParts(await kernel.system(), kernel.appHome) };
}
/** With the parts that are in use and have no files any more: the engine counts only what the store has. */
type Seen = Reviewed & { readonly missing: readonly MissingPart[] };

export const refusal = (code: string, id: string, words: Words): string =>
  words.refused[code]?.(id) ?? words.refused.ERR_NOT_FOUND?.(id) ?? code;

function refusedAs(code: string, id: string, words: Words): Error {
  const said = refusal(code, id, words);
  const isNone = code === "ERR_NOT_FOUND" || code === "ERR_NO_PLUGIN";
  return isNone ? new UsageError(said) : new Refused(code, said);
}

/** Why the owner cannot put this away now, or null. */
export function whyItStays({ state, pinned, at_work, kind, reason }: Plugin): string | null {
  if (state === "archived") return "ERR_ARCHIVED";
  if (state === "disabled") return "ERR_ORGAN_DISABLED";
  if (isRule({ state, kind, reason })) return "ERR_NO_PLUGIN";
  if (pinned) return "ERR_PINNED";
  return at_work ? "ERR_IN_USE" : null;
}

/** Learned lines are no plugin. What nobody can read has no kind either. */
export const isRule = ({
  kind,
  state,
  reason,
}: Pick<Plugin, "kind" | "state" | "reason">): boolean =>
  kind === null && state === "active" && reason !== "damaged";

/** An act of the owner. What the engine refuses is said in the language of the person. */
async function asked(
  invocation: Invocation,
  words: Words,
  act: typeof putAway,
  id: string,
): Promise<Moved> {
  if (!invocation.kernel.hasHome) throw refusedAs("ERR_NOT_FOUND", id, words);
  try {
    return await act(invocation, id);
  } catch (error) {
    if (!(error instanceof Refused) || words.refused[error.code] === undefined) throw error;
    throw refusedAs(error.code, id, words);
  }
}

const reasonIn = ({ reason, numbers }: Pick<Plugin, "reason" | "numbers">, words: Words): string =>
  words.reasons[reason]?.(numbers) ?? reason;

function saidOf(plugin: Plugin, words: Words): string {
  const state = words.states[plugin.state] ?? plugin.state;
  const kind = isRule(plugin) ? words.rule : (words.kinds[plugin.kind ?? ""] ?? "");
  return [kind, state, reasonIn(plugin, words), moneyIn(plugin, words)]
    .filter((part) => part !== "")
    .join(" · ");
}

/** What nobody knows is not said here: with a model of this computer that would be every line. `--json` has null for it. */
function moneyIn({ numbers: { money_usd_30d: dollars } }: Plugin, words: Words): string {
  if (dollars === null || dollars === 0) return "";
  return words.money(dollars < 0.0001 ? "< $0.0001" : `$${dollars.toFixed(dollars < 0.1 ? 4 : 2)}`);
}

function reviewedText(seen: Seen, words: Words, look: Look, language: Language): string {
  const { accounts, proposals, problems, missing } = seen;
  const parts = missing.map((one) =>
    look.warn(wrapped(`! ${missingText(one, language)}`, look.width)),
  );
  if (accounts.length + problems.length + missing.length === 0)
    return wrapped(words.none, look.width);
  if (accounts.length > 0)
    parts.push(
      facts(
        accounts.map((one) => [one.organ_id, saidOf(one, words)]),
        look.width,
      ),
    );
  if (proposals.length > 0)
    parts.push(
      [
        look.strong(words.waits),
        ...proposals.map((one) => {
          const does = words.proposals[one.kind]?.(one.organ_id, one.with_.join(", ")) ?? one.kind;
          const why = `${one.organ_id}: ${reasonIn(one, words)}`;
          return `${wrapped(why, look.width)}\n${look.quiet(wrapped(does, look.width, "  "))}`;
        }),
      ].join("\n"),
    );
  if (problems.length > 0)
    parts.push(
      look.warn(
        [
          words.notes,
          ...problems.map(({ code, about, error }) =>
            wrapped(words.problems[code]?.(about, error ?? "") ?? code, look.width, "  "),
          ),
        ].join("\n"),
      ),
    );
  if (!seen.switched_on) parts.push(look.quiet(wrapped(words.isOff, look.width)));
  else if (!seen.evolves) parts.push(look.quiet(wrapped(words.isStopped, look.width)));
  return parts.join("\n\n");
}

function changedText({ steps }: Reviewed, words: Words, look: Look): string {
  if (steps.length === 0) return words.nothingChanged;
  const lines = steps.map(({ organ_id, after, ...why }): [string, string] => [
    organ_id,
    `${words.states[after] ?? after} · ${reasonIn(why, words)}`,
  ]);
  return `${look.strong(words.changed)}\n${facts(lines, look.width)}`;
}
