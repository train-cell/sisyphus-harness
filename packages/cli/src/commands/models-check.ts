/** `models check`: whether the server of a model speaks the form as this program needs it (plan H8: "by conformance", §16.4). */
import { BRAND } from "@harness/protocol";
import { type ConformanceFinding, conformanceOf, type ProviderAdapter } from "@harness/runtime";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { keysOf, MODELS_FILE, readModels } from "../models/settings.ts";
import { count } from "../show/look.ts";
import { everySign } from "../show/signs.ts";
import { throughKernel } from "../work/kernel-check.ts";
import {
  chooseModel,
  directAdapterOf,
  howToSet,
  type KnownModel,
  meet,
  missingKeys,
  passedOver,
} from "../work/provider.ts";

const SIGNS = { good: "✓", note: "·", fault: "✗" } as const;
/** What shows whether a key is taken. All the rest is about the server, which is the same behind each key. */
const OF_A_KEY: readonly Finding["check"][] = ["list", "pieces"];

/** `key`: the name of the key it was seen with, where the provider has several. */
interface Finding extends ConformanceFinding {
  readonly key?: string;
}

export const modelsCheck: Command = {
  name: "models check",
  places: ["PROVIDER/MODEL?"],
  options: {},
  summary: "ask a model server on this computer whether it does all that a run needs",
  help: `Asks about ten small things: an answer in pieces, how it counts tokens, whether it keeps the limit of an answer, Greek letters, a call
of a tool and its result, a stop, and a name that no model has. ✓ is good, · works with something missing, ✗ goes wrong in a run.
It ends with 1 at a ✗, and also when the model has called no tool.
Of several keys each stored one is tried, by its name: the first that is taken with all of this, and every other one with a short answer.
Without a name it asks the chosen model. It says nothing about how good the model is: ${BRAND.command} bench model PROVIDER/MODEL
Only a server on this computer is asked, because every request elsewhere costs money. One that wants a key is asked through the kernel, which has it.`,
  run: check,
};

async function check({ given, io, output, kernel, look }: Invocation): Promise<ExitCode> {
  const signal = io.interrupted;
  const chosen = chooseModel(await readModels(kernel.appHome), given.places[0]);
  const model = await meet(chosen, signal);
  const { name, isLocal, info, provider } = model;
  if (!isLocal)
    throw new UsageError(
      `${name} is not on this computer, and this asks only a server on this computer that costs nothing. Its first run shows whether it works: ${BRAND.command} run "…" --model ${name} --max-cost 0.50`,
    );
  // A price says that this server passes the words on to somebody who takes money, which cannot be seen from here. No budget is proposed for it.
  if (info.price !== null)
    throw new UsageError(
      `${name} has a price written down, so this check does not ask it: a price says that its server may pass the words on to somebody who takes money. If this server passes nothing on, take the price out of ${MODELS_FILE}`,
    );
  const { secret } = provider;
  const stored = await storedKeys(model, kernel, output);
  output.note(
    `${name} gets about ${stored.length < 2 ? "ten" : 8 + 2 * stored.length} small requests. The first one may take long: its server may have to load it. On a slow computer all of them can take some minutes.`,
  );
  // Nobody but the person knows whether a server with a key passes the words on. Whoever has written a price down is refused above.
  if (secret !== null)
    output.note(
      `If its server passes them on to one that takes money, they cost some. Then stop this, and write the price down: ${BRAND.command} models add ${provider.id} ${info.id} --price IN,CACHED,OUT`,
    );
  // The name goes along only where the settings have a list of them.
  const keys = provider.keys === undefined ? [undefined] : stored;
  const findings: Finding[] = [];
  const ask = async (adapter: ProviderAdapter) => {
    for await (const one of seenWith(keys, adapter, model, signal)) findings.push(one);
  };
  try {
    if (secret === null) await ask(directAdapterOf(provider, info));
    else
      await throughKernel({ appHome: kernel.appHome, system: await kernel.system(), model }, ask);
  } catch (error) {
    throw signal.aborted ? new Interrupted("nothing has changed") : error;
  }
  const { works, words } = verdictOf(name, findings);
  output.result({ model: name, works, findings }, () =>
    [
      ...findings.flatMap(({ outcome, detail, key }, at) => {
        const line = `${SIGNS[outcome]} ${everySign(detail.replace(/\s+/g, " "))}`;
        const isNext = key !== undefined && key !== findings[at - 1]?.key;
        return [
          ...(isNext ? [`${at === 0 ? "" : "\n"}With your key "${key}":`] : []),
          outcome === "fault" ? look.warn(line) : line,
        ];
      }),
      ...windowOf(model, findings),
      "",
      words,
    ].join("\n"),
  );
  return works ? EXIT.success : EXIT.failedCheck;
}

/** Whether a run can work with it as it is, and the last line, which says that. A run ends at a key that is not taken, so each one counts. */
function verdictOf(name: string, findings: readonly Finding[]): { works: boolean; words: string } {
  const faults = findings.filter(({ outcome }) => outcome === "fault");
  // Without a call and its result nothing was seen of what a run does all the time.
  const hasWorked = findings.some(({ check, outcome }) => check === "result" && outcome === "good");
  const keys = [...new Set(findings.flatMap(({ key }) => (key === undefined ? [] : [key])))];
  const refused = keys.filter((name) => faults.some(({ key }) => key === name));
  const named = (some: readonly string[]) => some.map((key) => `"${key}"`).join(", ");
  if (faults.length === 0 && hasWorked) {
    const ways = keys.length > 1 ? "each of these keys:" : "your key";
    return {
      works: true,
      words: `${name} can work here${keys.length === 0 ? "" : ` with ${ways} ${named(keys)}`}`,
    };
  }
  if (faults.length === 0)
    return {
      works: false,
      words: `${name} has called no tool, and no work goes without one. Ask once more, and take another model when it stays like this`,
    };
  // The server does its part, and only some of the keys are not taken.
  if (hasWorked && faults.every(({ check }) => OF_A_KEY.includes(check))) {
    const taken = keys.filter((key) => !refused.includes(key));
    return {
      works: false,
      words: `${name} does not work here with your key ${named(refused)}, and it does with ${named(taken)}. What was said stands above. Store another one: ${howToSet(refused)}`,
    };
  }
  return {
    works: false,
    words: `${name} does not work here as it is. What is wrong stands above, in the settings of its server or in the model`,
  };
}

/**
 * What a run gives the model is what somebody has written down, or a careful number. A server without a key is asked at each run. One with a
 * key is asked here, and only the person writes it down.
 */
function windowOf(
  { name, info, provider }: KnownModel,
  findings: readonly ConformanceFinding[],
): string[] {
  const real = findings.find(({ contextWindow }) => contextWindow !== undefined)?.contextWindow;
  const said = provider.models.find(({ id }) => id === info.id)?.context_window ?? null;
  // A smaller number of the person is their choice. A larger one would be cut without a word.
  const isKnown = real === undefined || (said !== null && said <= real);
  if (provider.secret === null || isKnown) return [];
  const [reads, gets] = [count(real, "token"), count(info.contextWindow, "token")];
  return [
    "",
    `${name} reads ${reads} at once, and a run would give it ${gets}. Write it down with:`,
    `  ${BRAND.command} models add ${provider.id} ${info.id} --window ${real}`,
  ];
}

/** What is seen with each key. What the server can do does not depend on it, so that is asked with the first key that is taken, and once. */
async function* seenWith(
  keys: readonly (string | undefined)[],
  adapter: ProviderAdapter,
  { info }: KnownModel,
  signal: AbortSignal,
): AsyncGenerator<Finding, void> {
  let isSeen = false;
  for (const key of keys) {
    const named = key === undefined ? {} : { key };
    const withKey: ProviderAdapter = {
      ...adapter,
      listModels: (stop, chargeId, reads) => adapter.listModels(stop, chargeId, reads, key),
      stream: (request) => adapter.stream({ ...request, ...named }),
    };
    const isShort = isSeen;
    for await (const one of conformanceOf(withKey, info, signal)) {
      yield { ...one, ...named };
      if (!OF_A_KEY.includes(one.check)) isSeen = true;
      else if (isShort && one.check === "pieces") break;
    }
  }
}

/** The names of its keys that are stored. The others are passed over, as in a run. Asked before a home is begun for it: where nothing was ever kept, no key is. */
async function storedKeys(
  { name, provider }: KnownModel,
  kernel: Invocation["kernel"],
  output: Invocation["output"],
): Promise<readonly string[]> {
  const keys = keysOf(provider);
  if (keys.length === 0) return keys;
  const missing = kernel.hasHome ? await missingKeys(provider, await kernel.system()) : keys;
  if (missing.length === keys.length)
    throw new UsageError(
      `${name} wants a key, and none is kept under ${keys.length === 1 ? "its name" : `one of its ${keys.length} names`} yet: ${howToSet(missing)}`,
    );
  if (missing.length > 0) output.note(passedOver(provider, missing));
  return keys.filter((key) => !missing.includes(key));
}
