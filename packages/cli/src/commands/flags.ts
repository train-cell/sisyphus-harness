/** `flags` and `flags set`: what is switched on, for every model or for one (plan §4 rule 6: everything has an off switch). */
import { BRAND, type KernelClient } from "@harness/protocol";
import { ASKS_PROFILE } from "@harness/tools";
import { oneLine } from "@harness/tools/text";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { findModel, type ModelsFile, namedIn, namesOf, readModels } from "../models/settings.ts";
import { foldedWords } from "../names.ts";
import { storedParts } from "../parts/in-use.ts";
import { everyMeasured, MEASURED_FLAGS, type Switches, withSwitches } from "../parts/switches.ts";
import { type Look, table } from "../show/look.ts";
import {
  EVERY_MODEL,
  type FeatureFlag,
  type FlagValue,
  isOn,
  KNOWN_FLAGS,
  storedFlags,
  storeFlag,
} from "../work/flags.ts";
import { type HeldBack, reachOf, reachText } from "../work/held-back.ts";

export const flags: Command = {
  name: "flags",
  places: ["WORDS..."],
  options: {},
  summary: "the features that can be switched on and off",
  help: `Each one is off until you switch it on: ${BRAND.command} flags set FLAG on
${BRAND.command} flags WORDS shows only the switches that have every one of these words in their name or in what they do, and says where each stands: stored, or default.
A line with the name of a model counts for this model instead of the line for all.
A line that says "measured" was found by trying: it counts for its model until you set another value for it.
A line that says "not for" names a model that does not get the feature although it is on, and why: its profile says no.
A number such as 3× says how often the feature changed something in your tasks of the last 30 days.`,
  async run({ given, io, output, kernel, look }) {
    const words = given.places.map(foldedWords);
    const system = kernel.hasHome ? await kernel.system() : null;
    const stored = system === null ? [] : await storedFlags(system);
    const measured = system === null ? [] : await measuredNow(system, { output, kernel, look });
    const shown = KNOWN_FLAGS.filter(({ flag_id, what }) => {
      const text = foldedWords(`${flag_id} ${what}`);
      return words.every((word) => text.includes(word));
    });
    const heldBack = new Map<string, readonly HeldBack[]>();
    for (const { flag_id } of shown) {
      const reach = await reachOf(flag_id, onIn(flag_id, stored, measured), { kernel, io });
      if (reach !== null) heldBack.set(flag_id, reach.held_back);
    }
    const found = shown.map(({ flag_id, what, off }) => {
      const rows = stored.filter((row) => row.flag_id === flag_id);
      const own = rows.filter(({ model_id }) => model_id !== EVERY_MODEL);
      return {
        flag_id,
        what,
        value: (rows.find(({ model_id }) => model_id === EVERY_MODEL)?.value ?? off).value,
        models: Object.fromEntries(own.map(({ model_id, value }) => [model_id, value.value])),
        // The word of the person for a model comes first.
        measured: Object.fromEntries(
          measured.flatMap(({ modelId, isOn: found }) => {
            const is_on = MEASURED_FLAGS.has(flag_id) ? found.get(flag_id) : undefined;
            const isTheirs = own.some(({ model_id }) => model_id === modelId);
            return is_on === undefined || isTheirs ? [] : [[modelId, is_on]];
          }),
        ),
        // "stored" when a row for every model is written, by the person or by the harness; "default" when none is.
        where: (rows.some(({ model_id }) => model_id === EVERY_MODEL) ? "stored" : "default") as
          | "stored"
          | "default",
        proven_benefit: rows.some((row) => row.proven_benefit),
        // The row for every model has the uses of all of them.
        times_used_30d: Math.max(0, ...rows.map((row) => row.times_fired_30d)),
        // Models that do not get it although it is on.
        held_back: heldBack.get(flag_id) ?? [],
      };
    });
    output.result({ flags: found }, () =>
      words.length === 0
        ? listText(found, look, false)
        : found.length === 0
          ? `· no switch has the words ${words.join(" ")}. \`flags\` shows them all`
          : listText(found, look, true),
    );
    return EXIT.success;
  },
};

export const flagsSet: Command = {
  name: "flags set",
  places: ["FLAG", "VALUE"],
  options: { model: { type: "string" } },
  summary: "switch a feature on or off for the next runs",
  help: `VALUE is on, off or a number, as the flag wants it. A run that works keeps what it began with.
      --model MODEL   only for this model: PROVIDER/MODEL, or the name that its provider gives it`,
  async run({ given, io, output, kernel, look }) {
    const [id = "", word = ""] = given.places;
    const flag = KNOWN_FLAGS.find(({ flag_id }) => flag_id === id);
    if (flag === undefined) {
      const names = KNOWN_FLAGS.map(({ flag_id }) => flag_id).join(", ");
      throw new UsageError(`there is no flag "${id}". There are: ${names}`);
    }
    const value = valueIn(word);
    const problem = value === null ? "must be on, off or a number" : flag.problem(value);
    if (value === null || problem !== null) throw new UsageError(`${id} ${problem}`);
    const named = textOf(given, "model");
    const file = named === undefined ? null : await readModels(kernel.appHome);
    const known = file === null || named === undefined ? null : ownNameIn(file, named);
    const model = named === undefined ? EVERY_MODEL : (known ?? named);
    if (file !== null && known === null) output.note(look.warn(unknownText(file, model)));
    const owner = await kernel.owner();
    const before = (await storedFlags(owner)).find(
      (row): row is FeatureFlag => row.flag_id === id && row.model_id === model,
    );
    const row = await storeFlag(owner, flag, value, model, before);
    const isEvery = model === EVERY_MODEL;
    const shared = file === null ? [] : sharedText(file, model);
    const system = await kernel.system();
    const stored = await storedFlags(system);
    const others = stored.filter(
      (one) => isEvery && one.flag_id === id && one.value.value !== value.value,
    );
    const ownLines = others.map(
      ({ model_id, value: own }) => `  ${model_id} keeps its own line: ${worded(own.value)}`,
    );
    const asked = value.value === true ? ASKS_PROFILE.get(id) : undefined;
    const measured = asked === undefined ? [] : await measuredNow(system, { output, kernel, look });
    const only = isEvery ? null : model;
    const reach =
      asked === undefined
        ? null
        : await reachOf(id, onIn(id, stored, measured), { kernel, io }, only);
    output.result({ ...row, held_back: reach?.held_back ?? [] }, () => {
      const whom = isEvery ? "every model" : model;
      if (asked === undefined || reach === null)
        return [
          `✓ ${id} is ${worded(value.value)} for ${whom}, from the next run on`,
          ...shared,
          ...ownLines,
        ].join("\n");
      return [
        isEvery
          ? `✓ ${id} is on, from the next run on, for every model whose profile allows it`
          : `✓ ${id} is on for ${model}, from the next run on, if its profile allows it`,
        ...shared,
        ...ownLines,
        ...reachText(reach, asked, look),
      ].join("\n");
    });
    return EXIT.success;
  },
};

/** The name that the provider gives a model, which is the one of its line. A person may also write `provider/model` or a second name, as everywhere else. */
function ownNameIn(file: ModelsFile, name: string): string | null {
  const isOwn = file.providers.some(({ models }) => models.some(({ id }) => id === name));
  return isOwn ? name : (findModel(file.providers, namedIn(file, name))?.model.id ?? null);
}

/** A line has the name of the model alone, so it counts at every provider that has one of this name. */
function sharedText({ providers }: ModelsFile, model: string): readonly string[] {
  const having = providers.filter(({ models }) => models.some(({ id }) => id === model));
  const names = having.map(({ id }) => `${id}/${model}`).join(", ");
  return having.length < 2
    ? []
    : [
        `  ${having.length} providers have a model of this name. It counts for each of them: ${names}`,
      ];
}

/** The line is kept, because a model can be set up later. Until then it counts for nobody, and the person has to know that. */
function unknownText({ providers }: ModelsFile, name: string): string {
  const names = providers.flatMap(namesOf);
  const there = names.length === 0 ? "None is set up" : `There are: ${names.join(", ")}`;
  return `no model that is set up has the name "${oneLine(name, 100)}", so this counts for none of them. ${there}`;
}

const measuredNow = async (
  system: KernelClient,
  { kernel, output, look }: Pick<Invocation, "kernel" | "output" | "look">,
): Promise<readonly Switches[]> =>
  everyMeasured(await storedParts(system, kernel.appHome, null), (text) =>
    output.note(look.warn(text)),
  );

/** Whether the switch is on for a model, as a run of it finds it: what was measured counts, too. */
const onIn =
  (flag_id: string, stored: readonly FeatureFlag[], measured: readonly Switches[]) =>
  (modelId: string): boolean => {
    const found = measured.find((one) => one.modelId === modelId);
    return isOn(
      flag_id,
      modelId,
      found === undefined ? stored : withSwitches(stored, modelId, found),
    );
  };

function valueIn(word: string): FlagValue | null {
  if (word === "on" || word === "off") return { kind: "switch", value: word === "on" };
  return /^\d{1,9}(?:\.\d{1,6})?$/.test(word) ? { kind: "number", value: Number(word) } : null;
}

const worded = (value: FlagValue["value"]): string =>
  typeof value === "boolean" ? (value ? "on" : "off") : String(value);

interface Listed {
  readonly flag_id: string;
  readonly what: string;
  readonly value: FlagValue["value"];
  readonly where: "stored" | "default";
  readonly models: Readonly<Record<string, FlagValue["value"]>>;
  readonly measured: Readonly<Record<string, boolean>>;
  readonly times_used_30d: number;
  readonly held_back: readonly HeldBack[];
}

const listText = (listed: readonly Listed[], look: Look, withWhere: boolean): string =>
  table(
    listed.flatMap(({ flag_id, what, value, where, models, measured, held_back, ...rest }) => [
      [
        withWhere ? `${worded(value)} (${where})` : worded(value),
        flag_id,
        rest.times_used_30d === 0 ? "" : `${rest.times_used_30d}×`,
        what,
      ],
      ...Object.entries(models).map(([model, own]) => [worded(own), `  for ${model}`, "", ""]),
      ...Object.entries(measured).map(([model, is_on]) => [
        ...[worded(is_on), `  for ${model}`, "", "measured"],
      ]),
      ...held_back.map(({ model, why }) => ["", `  not for ${model}`, "", why]),
    ]),
    look.width,
  );
