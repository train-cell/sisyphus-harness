/** `doctor`: what works here, what is missing, and the next step for each (plan H12). */
import { homedir } from "node:os";
import { resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { bundleOf } from "../doctor/bundle.ts";
import { factsOf } from "../doctor/bundle-facts.ts";
import { type Finding, findingsOf, type State } from "../doctor/checks.ts";
import { cleaned, personalOf } from "../doctor/clean.ts";
import { mustBeNew, previewOf, writeNew } from "../doctor/write.ts";
import { PersonNeeded } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { cells, type Look, wrapped } from "../show/look.ts";

const WORDS = {
  addYes: "nobody can be asked here. Read the lines above and add --yes",
  unchanged: "nothing was written",
};

export const doctor: Command = {
  name: "doctor",
  places: [],
  options: {
    "no-servers": { type: "boolean" },
    bundle: { type: "string" },
    yes: { type: "boolean", short: "y" },
  },
  summary: "what works here, what is missing, and the next step",
  help: `Looks and changes nothing. No key is sent and no model is started.

  --no-servers   do not ask the model servers of this computer for their list
  --bundle FILE  write a support bundle to FILE: first it shows what it holds and what was taken out or left out, then it writes
                 the file, after a yes or with --yes. A file that is there is never written over.
  --yes          write the bundle without asking`,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const asksServers = given.options["no-servers"] !== true;
    const file = given.options.bundle;
    if (typeof file === "string") return bundleTo(file, invocation, asksServers);
    // What a program reads is what stands in a report of a problem. The person here reads the names of their own things.
    const isReport = output.form !== "human";
    const findings = await findingsOf({
      ...{ env: io.env, kernel, signal: io.interrupted },
      ...{ asksServers, isReport },
    });
    const isReady = findings.every(({ state }) => state !== "missing");
    const { value: checks } = cleaned(findings, personalOf(io.env.HOME ?? homedir()));
    output.result({ is_ready: isReady, checks }, () => text(findings, isReady, look));
    return isReady ? EXIT.success : EXIT.unavailable;
  },
};

/** Shows the bundle first, and writes it only after a yes or with `--yes`. Nothing is written over a file that is there. */
async function bundleTo(
  file: string,
  { given, io, output, kernel }: Invocation,
  asksServers: boolean,
): Promise<ExitCode> {
  const target = resolve(io.cwd, file);
  mustBeNew(target, file);
  const bundle = bundleOf(
    await factsOf({ env: io.env, kernel, signal: io.interrupted, asksServers }),
  );
  output.note(previewOf(target, bundle, "The support bundle"));
  if (given.options.yes !== true) {
    if (!hasPerson(io)) throw new PersonNeeded(WORDS.addYes);
    if (!(await askYes(io, `Write the bundle to ${target}?`, WORDS.unchanged)))
      throw new PersonNeeded(WORDS.unchanged);
  }
  const bytes = writeNew(target, file, bundle.text);
  output.result(
    { written: target, bytes, redactions: bundle.redactions },
    () => `Written: ${target} (${bytes} bytes)`,
  );
  return EXIT.success;
}

const SIGN: Readonly<Record<State, string>> = { ok: "✓", limited: "!", missing: "✗" };

function text(findings: readonly Finding[], isReady: boolean, look: Look): string {
  const longest = Math.max(...findings.map(({ name }) => cells(name)));
  const isNarrow = look.width < 60;
  const lines = findings.flatMap(({ name, state, says, next, isCommand }) => {
    const paint = { ok: look.good, limited: look.warn, missing: look.bad }[state];
    const before = " ".repeat(isNarrow ? 4 : longest + 4);
    const body = wrapped(says, look.width, before);
    const first = `${paint(SIGN[state])} ${name}`;
    const step =
      isCommand === true ? `${before}→ ${next}` : wrapped(`→ ${next}`, look.width, before);
    return [
      ...(isNarrow
        ? [first, body]
        : [`${first}${" ".repeat(longest - cells(name) + 2)}${body.trimStart()}`]),
      ...(next === undefined ? [] : [look.quiet(step)]),
    ];
  });
  const end = isReady
    ? `Ready. Without a model: ${BRAND.command} demo --offline`
    : "Not ready: do the steps with ✗ first.";
  return [...lines, "", end].join("\n");
}
