/** `config` and `config set`: every setting in one list, by words, and the way to change it (plan §14, H12). */
import { BRAND } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { foldedWords } from "../names.ts";
import { allSettings, type Setting } from "../settings/all.ts";
import { fit, hung, type Look } from "../show/look.ts";
import { flagsSet } from "./flags.ts";
import { modelsUse } from "./models.ts";

export const config: Command = {
  name: "config",
  places: ["WORDS..."],
  options: {},
  summary: "every setting: how it stands, where that is written and how it changes",
  help: `WORDS shows only the settings that have every one of these words in their name or in what they do. Capitals and accents do not matter.
Each one says its value, where it comes from (default, switches or a file of the app folder), and the command that changes it.
Files that can have an address or the name of a key in them are only named, and never shown.
${BRAND.command} config set KEY VALUE changes the ones that a command can change.`,
  async run({ given, output, kernel, look }) {
    const words = given.places.map(foldedWords);
    const all = await allSettings(kernel);
    const found = all.filter((one) => {
      const text = foldedWords(`${one.key} ${one.what} ${one.from}`);
      return words.every((word) => text.includes(word));
    });
    output.result({ settings: found, folder: kernel.appHome }, () =>
      found.length === 0
        ? hung(
            `· no setting has the words ${given.places.join(" ")}. Without words you see them all`,
            look.width,
          )
        : found.map((one) => settingText(one, look, words.length > 0)).join("\n"),
    );
    return EXIT.success;
  },
};

export const configSet: Command = {
  name: "config set",
  places: ["KEY", "VALUE"],
  options: { model: { type: "string" } },
  summary: "change a setting that a command can change",
  help: `KEY is the name that ${BRAND.command} config shows. A switch changes as with \`flags set\`, and models.default as with \`models use\`. For any
other one it says in which file it stands: nothing is written there for you.
      --model ID   a switch only for this model`,
  run(invocation): Promise<ExitCode> {
    const [key = "", value = ""] = invocation.given.places;
    const model = invocation.given.options.model;
    if (key === "models.default" && model === undefined) return as(modelsUse, invocation, [value]);
    return other(invocation, key, value);
  },
};

async function other(invocation: Invocation, key: string, value: string): Promise<ExitCode> {
  const { given, kernel } = invocation;
  const found = (await allSettings(kernel)).find((one) => one.key === key);
  if (found === undefined)
    throw new UsageError(`there is no setting "${key}". ${BRAND.command} config WORDS finds it`);
  if (found.change?.startsWith("flags set ") === true)
    return as(flagsSet, invocation, [key, value], given.options);
  if (given.options.model !== undefined) throw new UsageError("--model is only for a switch");
  throw new UsageError(
    found.change === null
      ? `${key} is changed by hand, in ${fileOf(found)} of ${kernel.appHome}`
      : `${key} changes with: ${asTyped(found.change)}`,
  );
}

const as = (
  command: Command,
  invocation: Invocation,
  places: readonly string[],
  options: Invocation["given"]["options"] = {},
): Promise<ExitCode> =>
  command.run({ ...invocation, given: { ...invocation.given, places, options } });

/** A default stands in no file yet, and the name of the setting says in which one it would. */
function fileOf({ key, from }: Setting): string {
  if (from !== "default") return from;
  const name = key.split(".")[0] ?? "";
  return name === "rules" || name === "private-words"
    ? `config/${name}.toml`
    : `config/${name}.json`;
}

const asTyped = (change: string): string =>
  change.startsWith("/") ? change : `${BRAND.command} ${change}`;

/** One line each. With words the ways to change it stand below. */
function settingText(one: Setting, look: Look, isWhole: boolean): string {
  const value =
    one.value === null
      ? "–"
      : typeof one.value === "string"
        ? one.value
        : JSON.stringify(one.value);
  const shown = value === "true" ? "on" : value === "false" ? "off" : value;
  const line = `${one.key} = ${shown}`;
  if (!isWhole) return fit(`${line}${one.from === "default" ? "" : `  (${one.from})`}`, look.width);
  const change = one.change === null ? `by hand in ${fileOf(one)}` : asTyped(one.change);
  return [
    look.strong(hung(line, look.width)),
    hung(`  ${one.what}`, look.width, "  "),
    look.quiet(hung(`  from: ${one.from} · change: ${change}`, look.width, "  ")),
  ].join("\n");
}
