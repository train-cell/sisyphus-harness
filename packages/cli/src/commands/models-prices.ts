/** `models prices`: what the models that are set up cost by a public list, and a yes before anything of it counts (plan H8). It connects to nobody. */
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { askYes } from "../ask.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import {
  lookAtPrices,
  type PriceChange,
  type PriceLook,
  publicListIn,
} from "../models/public-list.ts";
import {
  isLoopback,
  type ModelSettings,
  type PriceSettings,
  readModels,
} from "../models/settings.ts";
import { changeModels } from "../models/write.ts";
import { count, type Look, table } from "../show/look.ts";

const LIST = "https://models.dev/api.json";
const MOST_BYTES = 64 << 20;

export const modelsPrices: Command = {
  name: "models prices",
  places: ["FILE"],
  options: { yes: { type: "boolean", short: "y" } },
  summary: "prices and windows of your models out of a public list that you have fetched",
  help: `FILE is the list of models.dev. This program does not fetch it: nobody hears which models you have.
  curl -o list.json ${LIST}
  ${BRAND.command} models prices list.json

It shows what would change for the models that are set up, and writes it after a yes. Models on this computer cost nothing and are left out.
When a long request costs more and the window of the model reaches so far, the higher price is taken, or no limit of money could hold.
The list is made by strangers: compare a price that matters with the page of the provider.
  --yes   write it without asking`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const typed = given.places[0] ?? "";
  const { text, day } = await listAt(resolve(io.cwd, typed), typed);
  const list = publicListIn(text);
  if (list === null)
    throw new UsageError(
      `${typed} is not the list of models.dev. Fetch it with: curl -o list.json ${LIST}`,
    );
  const file = await readModels(kernel.appHome);
  const found = lookAtPrices(file, list, day);
  const { changes, left } = found;
  const shown = {
    changes: changes.map(({ model, from, to, above }) => ({
      ...{ model, above },
      ...{ from: numbersOf(from), to: numbersOf(to) },
    })),
    left,
  };
  if (changes.length === 0) {
    const isFar = file.providers.some(({ base_url }) => !isLoopback(new URL(base_url)));
    output.result({ ...shown, written: false }, () =>
      isFar
        ? ["Nothing would change.", ...leftText(found)].join("\n")
        : "No model of a provider on the internet is set up here.",
    );
    return EXIT.success;
  }
  const isYes = given.options.yes === true;
  if (!isYes) {
    if (output.form === "human") output.note(changesText(found, look));
    if (!hasPerson(io)) {
      if (output.form === "human")
        throw new PersonNeeded("nobody can be asked here. Read the lines above and add --yes");
      output.result({ ...shown, written: false }, () => "");
      return EXIT.personNeeded;
    }
    const question = `Write ${changes.length === 1 ? "this" : "these"} into config/models.json?`;
    if (!(await askYes(io, question, "nothing was written")))
      throw new PersonNeeded("nothing was written");
  }
  await changeModels(kernel, (before) => ({
    ...before,
    providers: before.providers.map((provider) => ({
      ...provider,
      models: provider.models.map((one) => {
        const change = changes.find(({ model }) => model === `${provider.id}/${one.id}`);
        if (change === undefined) return one;
        // Only what was shown: whatever somebody has changed meanwhile beside it stays.
        const { context_window, max_output_tokens, price } = change.to;
        return { ...one, context_window, max_output_tokens, price };
      }),
    })),
  }));
  output.result({ ...shown, written: true }, () =>
    [
      ...(isYes ? [changesText(found, look)] : []),
      `✓ written: ${count(changes.length, "model")}, with the prices of ${day}`,
    ].join("\n"),
  );
  return EXIT.success;
}

async function listAt(
  place: string,
  typed: string,
): Promise<{ readonly text: string; readonly day: string }> {
  try {
    const { size, mtime } = await stat(place);
    if (size > MOST_BYTES) throw new UsageError(`${typed} has more than ${MOST_BYTES >> 20} MiB`);
    // The day of the file is the day on which the prices were read. A clock that goes ahead makes no price of tomorrow.
    const day = new Date(Math.min(mtime.getTime(), Date.now())).toISOString().slice(0, 10);
    return { text: await readFile(place, "utf8"), day };
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`${typed} cannot be read (${codeOf(error)})`);
  }
}

const numbersOf = ({ context_window, max_output_tokens, price }: ModelSettings) => ({
  ...{ context_window, max_output_tokens, price },
});

const money = (price: PriceSettings | null, name: keyof Omit<PriceSettings, "as_of">): string =>
  price === null ? "?" : `$${price[name]}`;
const tokens = (value: number | null): string =>
  value === null ? "?" : value.toLocaleString("en");

function changesText(found: PriceLook, look: Look): string {
  const step = (from: string, to: string) => (from === to ? to : `${from} → ${to}`);
  const rows = found.changes.map(({ model, from, to, above }: PriceChange) => [
    above === null ? model : `${model} *`,
    step(money(from.price, "input_per_mtok"), money(to.price, "input_per_mtok")),
    step(money(from.price, "cached_input_per_mtok"), money(to.price, "cached_input_per_mtok")),
    step(money(from.price, "output_per_mtok"), money(to.price, "output_per_mtok")),
    step(tokens(from.context_window), tokens(to.context_window)),
    step(tokens(from.max_output_tokens), tokens(to.max_output_tokens)),
  ]);
  const high = found.changes.filter(({ above }) => above !== null);
  return [
    table(
      [["model", "read", "from the cache", "written", "window", "answer"], ...rows],
      look.width,
    ),
    "Dollars for a million tokens.",
    ...high.map(
      ({ model, above }) =>
        `* ${model}: the price of a request above ${tokens(above)} tokens, because its window reaches so far`,
    ),
    ...leftText(found),
  ].join("\n");
}

const leftText = ({ left }: PriceLook): string[] =>
  left.map(({ model, why }) => `· ${model} stays as it is: ${why}`);
