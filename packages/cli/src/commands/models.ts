/** `models`, `models find`, `models tokens` and `models use`: which models there are, and which one works. Nothing is chosen for the person (plan §8.1). */
import { BRAND, type ModelLevel } from "@harness/protocol";
import { shortLevel } from "../bench/model/words.ts";
import type { Command } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { askPorts, type FoundServer } from "../models/ask-port.ts";
import { levelsOf } from "../models/levels.ts";
import {
  findModel,
  goneIn,
  goneText,
  isLoopback,
  type ModelsFile,
  namedIn,
  type ProviderSettings,
  quoted,
  readModels,
} from "../models/settings.ts";
import { tokensText } from "../models/token-words.ts";
import { tokensOf } from "../models/tokens.ts";
import { changeModels } from "../models/write.ts";
import { count, hung, type Look, table } from "../show/look.ts";

export const models: Command = {
  name: "models",
  places: [],
  options: {},
  summary: "the models that are set up, and the one that works",
  help: `The settings are in config/models.json of the app folder. Look for model servers: ${BRAND.command} models find
Set up a model that is not on this computer: ${BRAND.command} models add PROVIDER MODEL --price IN,CACHED,OUT
The level of a model says which changes of the harness it may propose: ${BRAND.command} bench model PROVIDER/MODEL`,
  async run({ io, output, kernel, look }) {
    const settings = await readModels(kernel.appHome);
    const levels = await levelsOf(settings, kernel, io.interrupted);
    const gone = goneIn(settings);
    const told = { ...settings, ...(gone.length === 0 ? {} : { gone }) };
    output.result({ ...told, levels: Object.fromEntries(levels) }, () =>
      settingsText(settings, levels, look),
    );
    return EXIT.success;
  },
};

export const modelsFind: Command = {
  name: "models find",
  places: ["PORT..."],
  options: {},
  summary: "ask this computer for model servers, and keep what they offer",
  help: `Asks the usual ports of Ollama, LM Studio, llama.cpp and vLLM on this computer, or each PORT, for the list of models.
No key is sent, no model is loaded, and none is chosen: ${BRAND.command} models use PROVIDER/MODEL`,
  async run({ given, io, output, kernel, look }) {
    const ports = given.places.map(portIn);
    const asked = ports.length > 0 ? ports : (await readModels(kernel.appHome)).ask_ports;
    const servers = await askPorts(asked, io.interrupted);
    if (servers.length === 0)
      throw new NotAvailable(`no model server answers on port ${asked.join(", ")}`);
    const settings = await changeModels(kernel, (before) => withServers(before, servers));
    const levels = await levelsOf(settings, kernel, io.interrupted);
    output.result({ servers, settings }, () => settingsText(settings, levels, look));
    return EXIT.success;
  },
};

export const modelsTokens: Command = {
  name: "models tokens",
  places: ["PROVIDER/MODEL?"],
  options: {},
  summary: "how well the tokens of a model are counted, and what was learned about it",
  help: `A model without a tokenizer file is counted from the letters. Its provider says after each request how many tokens it really had, and from
these numbers a better count is learned. Only numbers are kept, and nothing is switched on by itself. A run counts with it after:
${BRAND.command} flags set tokenizer.calibrated on --model ID`,
  async run({ given, io, output, kernel, look }) {
    const [name] = given.places;
    const settings = await readModels(kernel.appHome);
    const found = await tokensOf(
      name === undefined ? settings : only(settings, namedIn(settings, name)),
      kernel,
    );
    output.result({ models: found }, () => tokensText(found, languageOf(io.env), look));
    return EXIT.success;
  },
};

export const modelsUse: Command = {
  name: "models use",
  places: ["PROVIDER/MODEL"],
  options: {},
  summary: "choose the model for the next runs",
  help: "A run that works keeps the model it began with.",
  async run({ given, output, kernel }) {
    const [name = ""] = given.places;
    const settings = await changeModels(kernel, (before) => {
      // An alias is written as the model it stands for, so the file never names a model by a second name.
      const target = namedIn(before, name);
      if (findModel(before.providers, target) !== null) return { ...before, default: target };
      const all = before.providers.flatMap((one) => namesOf(one));
      const near = all.filter((one) => one.toLowerCase().includes(name.toLowerCase())).slice(0, 5);
      const hint = near.length === 0 ? `${BRAND.command} models` : near.join(", ");
      throw new UsageError(`"${name}" is not set up. See: ${hint}`);
    });
    output.result(settings, () => `✓ ${name} works from the next run on`);
    return EXIT.success;
  },
};

export const modelsAlias: Command = {
  name: "models alias",
  places: ["NAME", "PROVIDER/MODEL?"],
  options: { remove: { type: "boolean" } },
  summary: "a second name for a model that is set up",
  help: `  --remove        takes the name away. The model stays
NAME then stands for PROVIDER/MODEL: a run with --model NAME, ${BRAND.command} models use NAME and ${BRAND.command} models tokens NAME.
A name has small letters, digits, dots and dashes, and no slash. It stands for a model only, never for another name.
When its model goes, the name waits for it: ${BRAND.command} models shows that, and only a use of the name is refused.`,
  async run({ given, output, kernel }) {
    const [alias = "", target] = given.places;
    if ((given.options.remove === true) === (target !== undefined))
      throw new UsageError(
        "give the name and its PROVIDER/MODEL, or --remove to take the name away",
      );
    if (target === undefined) {
      const { aliases = {} } = await changeModels(kernel, (before) => {
        if (before.aliases_problem !== undefined) throw new UsageError(before.aliases_problem);
        const { [alias]: taken, ...rest } = before.aliases ?? {};
        if (taken !== undefined) return { ...before, aliases: rest };
        throw new UsageError(
          `${quoted(alias)} is no name of a model. See: ${BRAND.command} models`,
        );
      });
      output.result(
        { alias, model: null, aliases },
        () => `✓ ${alias} is no name of a model any more`,
      );
      return EXIT.success;
    }
    const settings = await changeModels(kernel, (before) => {
      if (findModel(before.providers, target) === null)
        throw new UsageError(`"${target}" is not set up. See: ${BRAND.command} models`);
      return { ...before, aliases: { ...before.aliases, [alias]: target } };
    });
    output.result(
      { alias, model: target, aliases: settings.aliases ?? {} },
      () => `✓ ${alias} means ${target}`,
    );
    return EXIT.success;
  },
};

/** The settings with this one model. */
function only({ providers }: ModelsFile, name: string): Pick<ModelsFile, "providers"> {
  const found = findModel(providers, name);
  if (found === null) throw new UsageError(`"${name}" is not set up. See: ${BRAND.command} models`);
  return { providers: [{ ...found.provider, models: [found.model] }] };
}

const namesOf = ({ id, models: known }: ProviderSettings): string[] =>
  known.map((model) => `${id}/${model.id}`);

function portIn(word: string): number {
  const port = Number(word);
  if (/^\d{1,5}$/.test(word) && port > 0 && port < 65_536) return port;
  throw new UsageError(`"${word}" is no port`);
}

/** A server that is known already gets its new list. What the person has written about a model stays. */
function withServers(before: ModelsFile, servers: readonly FoundServer[]): ModelsFile {
  const providers = [...before.providers];
  for (const { port, base_url, dialect, models: offered } of servers) {
    const at = providers.findIndex((one) => isSamePlace(one.base_url, port));
    const old = providers[at];
    const known = offered.map(
      ({ id, context_window }) =>
        old?.models.find((one) => one.id === id) ?? {
          id,
          context_window,
          max_output_tokens: null,
          most_tokens_per_picture: null,
          efforts: null,
          price: null,
        },
    );
    // A model that its server does not offer now stays when it is the chosen one, which is never swapped silently, or when something is
    // known about it: the person may have written it.
    const kept = (old?.models ?? []).filter(
      ({ id, ...said }) =>
        known.every((one) => one.id !== id) &&
        (`${old?.id}/${id}` === before.default ||
          Object.values(said).some((value) => value !== null)),
    );
    const next = {
      ...(old ?? { id: freeName(`local-${port}`, providers), dialect, base_url, secret: null }),
      models: [...known, ...kept],
    };
    if (at < 0) providers.push(next);
    else if (offered.length > 0) providers[at] = next;
  }
  return { ...before, providers };
}

function isSamePlace(address: string, port: number): boolean {
  const url = new URL(address);
  return isLoopback(url) && url.port === String(port);
}

function freeName(wanted: string, providers: readonly ProviderSettings[]): string {
  let name = wanted;
  for (let number = 2; providers.some(({ id }) => id === name); number += 1)
    name = `${wanted}-${number}`;
  return name;
}

/** A server that shows nobody its models without a key. What to do about it stands there to be copied: the key itself is in no command. */
function emptyText({ id, secret }: ProviderSettings, look: Look): string[] {
  if (secret !== null) return [look.quiet(`${id}: no models known`)];
  const command = BRAND.command;
  return [
    look.quiet(`${id}: no models known. It wants a key. Set it up with the name of a MODEL there:`),
    `  ${command} models add ${id} MODEL --key ${id}-key`,
    `  ${command} key set ${id}-key`,
    `  ${command} models use ${id}/MODEL`,
  ];
}

function settingsText(
  settings: ModelsFile,
  levels: ReadonlyMap<string, ModelLevel>,
  look: Look,
): string {
  const { default: chosen, providers, aliases = {}, aliases_problem: problem } = settings;
  if (providers.length === 0)
    return `No model is set up. Start a model server, then: ${BRAND.command} models find`;
  const rows = providers.flatMap((provider) =>
    provider.models.map((model) => {
      const name = `${provider.id}/${model.id}`;
      const size =
        model.context_window === null ? "size unknown" : count(model.context_window, "token");
      const place = isLoopback(new URL(provider.base_url))
        ? "on this computer"
        : new URL(provider.base_url).host;
      const level = levels.get(name);
      const may = level === undefined ? "not measured" : shortLevel(level);
      return [name === chosen ? "✓" : " ", name, size, place, may];
    }),
  );
  const empty = providers.filter((one) => one.models.length === 0);
  const gone = goneIn(settings);
  return [
    ...(rows.length === 0 ? [] : [table(rows, look.width)]),
    ...Object.entries(aliases).map(([name, target]) =>
      gone.includes(name)
        ? look.warn(`! ${hung(goneText(name, target), look.width - 2)}`)
        : `  ${name} means ${target}`,
    ),
    ...(problem === undefined
      ? []
      : [look.warn(`! ${hung(`${problem}. No second name works until then`, look.width - 2)}`)]),
    ...empty.flatMap((one) => emptyText(one, look)),
    ...(chosen === null ? ["", `Choose one: ${BRAND.command} models use PROVIDER/MODEL`] : []),
  ].join("\n");
}
