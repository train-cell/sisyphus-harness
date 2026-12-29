/** `ci-file github|gitlab`: a file that a person puts into a project, so that a model reads each pull request there (`work/ci.ts`). It is only printed. */
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { KNOWN_PROVIDERS } from "../models/known.ts";
import { ciFileOf, KEY, PLACES, type Place } from "../work/ci.ts";

/** Each word goes into a file that a shell reads, so it has only signs that mean nothing there. */
const FORMS = {
  release: /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~%-]+)*$/u,
  sums: /^[0-9a-f]{64}$/u,
  model: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/u,
  price: /^\d{1,6}(?:\.\d{1,6})?(?:,\d{1,6}(?:\.\d{1,6})?){2}$/u,
  "max-cost": /^\d{1,4}(?:\.\d{1,2})?$/u,
} as const;
const WANTED: Readonly<Record<keyof typeof FORMS, string>> = {
  release: "the https address of the folder with the files of your release, without a / at its end",
  sums: "the SHA-256 of the file SHA256SUMS of that release, 64 signs: shasum -a 256 SHA256SUMS",
  model: "PROVIDER/MODEL",
  price: "IN,CACHED,OUT, dollars for a million tokens",
  "max-cost": "dollars, such as 0.50",
};

export const ciFile: Command = {
  name: "ci-file",
  places: ["PLACE"],
  options: {
    release: { type: "string" },
    sums: { type: "string" },
    model: { type: "string" },
    price: { type: "string" },
    "max-cost": { type: "string" },
  },
  summary: "prints a file with which GitHub or GitLab checks each pull request",
  help: `PLACE is ${PLACES.join(" or ")}. The file is printed and nothing is written. It installs a release of your own, held to its digest, reads
the change with check-changes and has the right to read and no other. The key comes from the secrets of that place, as ${KEY}.

  --release URL          ${WANTED.release}
  --sums SHA256          ${WANTED.sums}
  --model NAME           ${WANTED.model}. PROVIDER is one of ${KNOWN_PROVIDERS.map(({ id }) => id).join(", ")}
  --price IN,CACHED,OUT  dollars for a million tokens, as for: models add
  --max-cost USD         for one look (1 without it)`,
  run: print,
};

async function print({ given, output }: Invocation): Promise<ExitCode> {
  const [named = ""] = given.places;
  const place = PLACES.find((one) => one === named);
  if (place === undefined) throw new UsageError(`PLACE is ${PLACES.join(" or ")}, not "${named}"`);
  const wish = (name: keyof typeof FORMS, usual?: string): string => {
    const value = textOf(given, name) ?? usual;
    if (value === undefined || !FORMS[name].test(value))
      throw new UsageError(`--${name} is ${WANTED[name]}`);
    return value;
  };
  const [release, sums, full] = [wish("release"), wish("sums"), wish("model")];
  const provider = KNOWN_PROVIDERS.find(({ id }) => full.startsWith(`${id}/`));
  const model = full.slice((provider?.id.length ?? 0) + 1);
  if (provider === undefined || model === "")
    throw new UsageError(
      `--model is PROVIDER/MODEL, and PROVIDER is one of ${KNOWN_PROVIDERS.map(({ id }) => id).join(", ")}`,
    );
  const text = ciFileOf(place satisfies Place, {
    ...{ release, sums, provider: provider.id, model, secret: provider.secret },
    ...{ price: wish("price"), mostCost: wish("max-cost", "1") },
  });
  output.result({ place, text }, () => text.trimEnd());
  return EXIT.success;
}
