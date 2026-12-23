/** `flags` and `flags set`: what is switched on, for every model or for one (plan §4 rule 6: everything has an off switch). */
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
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
  places: [],
  options: {},
  summary: "the features that can be switched on and off",
  help: `Each one is off until you switch it on: ${BRAND.command} flags set FLAG on
A line with the name of a model counts for this model instead of the line for all.`,
  async run({ output, kernel, look }) {
    const stored = kernel.hasHome ? await storedFlags(await kernel.system()) : [];
    const listed = KNOWN_FLAGS.map(({ flag_id, what, off }) => {
      const rows = stored.filter((row) => row.flag_id === flag_id);
      const own = rows.filter(({ model_id }) => model_id !== EVERY_MODEL);
      return {
        flag_id,
        what,
        value: (rows.find(({ model_id }) => model_id === EVERY_MODEL)?.value ?? off).value,
        models: Object.fromEntries(own.map(({ model_id, value }) => [model_id, value.value])),
        proven_benefit: rows.some((row) => row.proven_benefit),
      };
    });
    output.result({ flags: listed }, () => listText(listed, look));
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
  readonly models: Readonly<Record<string, FlagValue["value"]>>;
}

const listText = (listed: readonly Listed[], look: Look): string =>
  table(
    listed.flatMap(({ flag_id, what, value, models }) => [
      [worded(value), flag_id, what],
      ...Object.entries(models).map(([model, own]) => [worded(own), `  for ${model}`, ""]),
    ]),
    look.width,
  );
