/**
 * Looks whether an experiment can work with models of the person: `node evals/experiments/lib/look.ts EXPERIMENT FOLDER --base SHORT --model NAME
 * [--small NAME] [--here FOLDER]`. No model is asked for that. FOLDER gets what each attempt gets (`live.ts`), and the last line
 * of the output says which models these are and what one attempt can use at most. The names are the ones of `config/models.json` in the home of
 * the person, where nothing is changed.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { appHomeOf } from "../../../packages/cli/src/kernel.ts";
import { MODELS_FILE, readModels } from "../../../packages/cli/src/models/settings.ts";
import { BUDGETS } from "../../../packages/cli/src/work/budget.ts";
import {
  chooseModel,
  type KnownModel,
  meet,
  mustBeUsable,
} from "../../../packages/cli/src/work/provider.ts";
import { parseStrict } from "../../../packages/protocol/src/index.ts";
import { mostCost, mostReserved } from "../../../packages/router/src/index.ts";
import { DEFAULT_SETTINGS } from "../../../packages/runtime/src/index.ts";
import { envOfKernel, mustWork } from "../../arena/settings.ts";
import { ExperimentError } from "./errors.ts";
import { type Home, openHome, writeConfig } from "./home.ts";
import { FILES, FORMAT } from "./live.ts";
import { HERE, members, readShared, type SharedSettings, type Values } from "./settings.ts";

const interrupt = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());

const refused = (why: string) => new ExperimentError("ERR_LIVE_MODEL", why);

async function main(words: readonly string[]): Promise<void> {
  const { experiment, folder, base, model, small, here } = typed(words);
  const { env } = process;
  const [settings, written] = readShared(experiment, here);
  const { token_limit, time_limit_s } = members(written.limits, "limits");
  const [tokens, seconds] = [Number(token_limit), Number(time_limit_s)];
  const appHome = appHomeOf(env);
  const file = await readModels(appHome);
  const chosen = new Map<string, KnownModel>();
  for (const [played, name] of namesFor(settings, model, small)) {
    const one = chooseModel(file, name);
    mustBeUsable(one);
    chosen.set(played, await meet(one, interrupt.signal));
  }
  const all = [...chosen.values()];
  if (new Set(all.map(({ name }) => name)).size < all.length)
    throw refused(`${experiment} compares two models, and both names mean the same one`);
  const dear = all.find(({ isLocal, info }) => !isLocal && info.price === null);
  if (dear !== undefined)
    throw refused(
      `${dear.name} is not on this computer and has no price in ${MODELS_FILE}, so no budget could hold it. Write the price down, also when it is 0`,
    );

  // An answer may be as long as ever until the tokens of the task are used up. So the limit never cuts one that would still have counted.
  const mostTokens = tokens + Math.max(...all.map(({ info }) => info.maxOutputTokens));
  const prices = all.flatMap(({ info: { price } }) => (price === null ? [] : [price]));
  const usd = Math.max(0, ...prices.map((price) => mostCost(mostTokens, price)));
  const reserved = Math.max(0, ...prices.map((price) => mostReserved(mostTokens, price)));
  const { max_turns: answers } = BUDGETS.balanced;

  const laid = [...chosen].map(([played, { name }]): [string, string] => [played, name]);
  const own = rawModels(appHome);
  const limits = join(appHome, "config", FILES.limits);
  const allowed = existsSync(limits) ? parseStrict(readFileSync(limits, "utf8")) : null;
  for (const one of all)
    await mustAnswer(join(folder, "check"), base, one, onlyOf(own, [one]), allowed, {
      tokens: mostTokens,
      usd: reserved,
    });

  const isLocal = all.every((one) => one.isLocal);
  const usual = chosen.get(settings.defaultModel)?.name;
  const routing = settings.routing.map((played) => chosen.get(played)?.name ?? "");
  const models = {
    ...onlyOf(own, all),
    default: usual,
    ...(routing.length === 0
      ? {}
      : { routing: { models: routing, prefer: "economy", local_only: isLocal } }),
  };
  put(folder, FILES.models, models);
  if (allowed !== null) put(folder, FILES.limits, allowed);
  put(folder, FILES.live, {
    ...{ format: FORMAT, models: Object.fromEntries(laid), seconds },
    words: [
      ...["--max-tokens", String(mostTokens), "--max-turns", String(answers)],
      // The Arena holds the seconds of an attempt. This one is for the earlier work, which it does not see.
      ...["--max-minutes", String(Math.ceil(seconds / 60))],
      // The tokens end an attempt, and never the money: a request reserves more than it can cost.
      ...(reserved === 0 ? [] : ["--max-cost", (Math.ceil(reserved * 1e4) / 1e4).toFixed(4)]),
      ...(isLocal ? ["--local-only"] : []),
    ],
  });
  const told = {
    models: laid.map(([played, name]) => ({
      ...{ played, name, is_local: chosen.get(played)?.isLocal },
      price: chosen.get(played)?.info.price ?? null,
    })),
    most: { tokens: mostTokens, usd, answers, repeats: DEFAULT_SETTINGS.sharedRetries },
    ...{ home: appHome, models_file: models },
  };
  process.stdout.write(`${JSON.stringify({ live: told })}\n`);
}

function typed(words: readonly string[]) {
  const { positionals, values } = parseArgs({
    args: [...words],
    allowPositionals: true,
    options: {
      here: { type: "string", default: HERE },
      base: { type: "string" },
      model: { type: "string" },
      small: { type: "string" },
    },
  });
  const [experiment, folder, ...rest] = positionals;
  const { base, model, small, here } = values;
  const isWhole = experiment !== undefined && folder !== undefined && rest.length === 0;
  if (!isWhole || base === undefined || model === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "say the experiment, a folder, --base and --model");
  return { experiment, folder, base, model, small, here };
}

/** The first name is for the model that does everything, and the second one for the small one beside it. */
function namesFor(
  { id, models, defaultModel }: SharedSettings,
  model: string,
  small: string | undefined,
): readonly (readonly [string, string])[] {
  const others = [...models.keys()].filter((name) => name !== defaultModel);
  if (others.length === 0 && small !== undefined)
    throw refused(`${id} works with one model, so leave --small out`);
  if (others.length > 0 && small === undefined)
    throw refused(
      `${id} asks whether a small model can take a part of the work of a large one. Name the large one with --model and the small one with --small`,
    );
  return [[defaultModel, model], ...others.map((name) => [name, small ?? ""] as const)];
}

interface RawProvider {
  readonly id: string;
  readonly models: readonly { readonly id: string }[];
}

/** As the person has written it. What this program does not know about a provider stays in it. */
const rawModels = (appHome: string): readonly RawProvider[] =>
  (
    parseStrict(readFileSync(join(appHome, MODELS_FILE), "utf8")) as unknown as {
      readonly providers: readonly RawProvider[];
    }
  ).providers;

function onlyOf(own: readonly RawProvider[], wanted: readonly KnownModel[]): Values {
  const providers = own.flatMap((provider) => {
    const mine = provider.models.filter(({ id }) =>
      wanted.some((one) => one.provider.id === provider.id && one.info.id === id),
    );
    return mine.length === 0 ? [] : [{ ...provider, models: mine }];
  });
  return { providers };
}

/** In a home of its own with a kernel of its own, as an attempt has it: the model answers, its key is there, and the limits of the person let an
 * attempt come to its end. One that they stop in the middle would say nothing about its arm. */
async function mustAnswer(
  long: string,
  base: string,
  model: KnownModel,
  models: Values,
  allowed: unknown,
  most: { readonly tokens: number; readonly usd: number },
): Promise<void> {
  mkdirSync(long, { recursive: true, mode: 0o700 });
  let home: Home | null = null;
  try {
    writeConfig(long, FILES.models, models);
    if (allowed !== null) writeConfig(long, FILES.limits, allowed);
    home = await openHome(long, await envOfKernel(long, process.env), base);
    const { info, isLocal, provider, name } = model;
    await mustWork(home, { model: info.id, isLocal }, interrupt.signal);
    const { refusal } = await home.system.call("guards.owner_budget", {
      ...{ provider_id: provider.id, tokens_high: most.tokens, cost_usd_high: most.usd },
    });
    if (refusal !== null)
      throw refused(
        `config/limits.json allows less than one attempt with ${name} may need: ${refusal.message}`,
      );
  } finally {
    await home?.close();
    rmSync(long, { recursive: true, force: true });
  }
}

const put = (folder: string, name: string, value: unknown) =>
  writeFileSync(join(folder, name), JSON.stringify(value), { mode: 0o600 });

try {
  await main(process.argv.slice(2));
} catch (error) {
  const { code = "ERR_ARM", message } = error as { code?: string; message: string };
  process.stderr.write(`live: ${code}: ${message}\n`);
  process.exitCode = interrupt.signal.aborted ? 143 : 1;
}
