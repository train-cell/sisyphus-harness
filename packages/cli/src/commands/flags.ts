/** `flags` and `flags set`: what is switched on, for every model or for one (plan §4 rule 6: everything has an off switch). */
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { foldedWords } from "../names.ts";
import { storedParts } from "../parts/in-use.ts";
import { everyMeasured, MEASURED_FLAGS } from "../parts/switches.ts";
import { type Look, table } from "../show/look.ts";
import {
  EVERY_MODEL,
  type FeatureFlag,
  type FlagValue,
  KNOWN_FLAGS,
  storedFlags,
  storeFlag,
} from "../work/flags.ts";

export const flags: Command = {
  name: "flags",
  places: ["WORDS..."],
  options: {},
  summary: "the features that can be switched on and off",
  help: `Each one is off until you switch it on: ${BRAND.command} flags set FLAG on
${BRAND.command} flags WORDS shows only the switches that have every one of these words in their name or in what they do, and says where each stands: stored, or default.
A line with the name of a model counts for this model instead of the line for all.
A line that says "measured" was found by trying: it counts for its model until you set another value for it.
A number such as 3× says how often the feature changed something in your tasks of the last 30 days.`,
  async run({ given, output, kernel, look }) {
    const words = given.places.map(foldedWords);
    const system = kernel.hasHome ? await kernel.system() : null;
    const stored = system === null ? [] : await storedFlags(system);
    const measured =
      system === null
        ? []
        : await everyMeasured(await storedParts(system, kernel.appHome, null), (text) =>
            output.note(look.warn(text)),
          );
    const listed = KNOWN_FLAGS.map(({ flag_id, what, off }) => {
      const rows = stored.filter((row) => row.flag_id === flag_id);
      const own = rows.filter(({ model_id }) => model_id !== EVERY_MODEL);
      return {
        flag_id,
        what,
        value: (rows.find(({ model_id }) => model_id === EVERY_MODEL)?.value ?? off).value,
        models: Object.fromEntries(own.map(({ model_id, value }) => [model_id, value.value])),
        // The word of the person for a model comes first.
        measured: Object.fromEntries(
          measured.flatMap(({ modelId, isOn }) => {
            const is_on = MEASURED_FLAGS.has(flag_id) ? isOn.get(flag_id) : undefined;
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
      };
    });
    const found = listed.filter(({ flag_id, what }) => {
      const text = foldedWords(`${flag_id} ${what}`);
      return words.every((word) => text.includes(word));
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
      --model ID   only for this model, by the name that its provider gives it`,
  async run({ given, output, kernel }) {
    const [id = "", word = ""] = given.places;
    const flag = KNOWN_FLAGS.find(({ flag_id }) => flag_id === id);
    if (flag === undefined) {
      const names = KNOWN_FLAGS.map(({ flag_id }) => flag_id).join(", ");
      throw new UsageError(`there is no flag "${id}". There are: ${names}`);
    }
    const value = valueIn(word);
    const problem = value === null ? "must be on, off or a number" : flag.problem(value);
    if (value === null || problem !== null) throw new UsageError(`${id} ${problem}`);
    const model = textOf(given, "model") ?? EVERY_MODEL;
    const owner = await kernel.owner();
    const before = (await storedFlags(owner)).find(
      (row): row is FeatureFlag => row.flag_id === id && row.model_id === model,
    );
    const row = await storeFlag(owner, flag, value, model, before);
    const whom = model === EVERY_MODEL ? "every model" : model;
    output.result(row, () => `✓ ${id} is ${worded(value.value)} for ${whom}, from the next run on`);
    return EXIT.success;
  },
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
}

const listText = (listed: readonly Listed[], look: Look, withWhere: boolean): string =>
  table(
    listed.flatMap(({ flag_id, what, value, where, models, measured, times_used_30d: times }) => [
      [
        withWhere ? `${worded(value)} (${where})` : worded(value),
        flag_id,
        times === 0 ? "" : `${times}×`,
        what,
      ],
      ...Object.entries(models).map(([model, own]) => [worded(own), `  for ${model}`, "", ""]),
      ...Object.entries(measured).map(([model, is_on]) => [
        ...[worded(is_on), `  for ${model}`, "", "measured"],
      ]),
    ]),
    look.width,
  );
