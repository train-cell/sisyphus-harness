/**
 * `evolve switches [MODEL]` (plan §10.2, §4 rule 7): the flag lab for a person. It finds out by trying which switches help one model, and what it finds
 * is one proposed change like every other one. The search itself is the engine's (`python/harness_evolve/flaglab`), and its arm is made here as the
 * night makes the one of its trials: this harness, with the model and the settings of the person, in an empty home for each attempt.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { armFor, namesIn } from "../daemon/night-hands.ts";
import { Interrupted, NotAvailable, Refused, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { wrapped } from "../show/look.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import { EVERY_MODEL, isOn, PROPOSE, storedFlags } from "../work/flags.ts";
import { shortChange } from "./about.ts";
import { mustAgree, YES } from "./ask.ts";
import { languageOf } from "./language.ts";
import { ATTEMPTS, everyTen } from "./prove.ts";
import { wordsIn } from "./words.ts";

/** What the engine has found (`Report.as_json` in `python/harness_evolve/flaglab/report.py`). `said`: the same for a person. */
interface Found {
  readonly said: string;
  /** Nothing when no attempt began. */
  readonly used: { readonly attempts: number } | null;
  readonly candidate_id: string | null;
}

const DEFAULT = { tokens: 10_000_000, minutes: 480 } as const;

export const evolveSwitches: Command = {
  name: "evolve switches",
  places: ["MODEL?"],
  options: {
    ...YES,
    only: { type: "string" },
    tokens: { type: "string" },
    minutes: { type: "string" },
    "max-cost": { type: "string" },
    tasks: { type: "string" },
    look: { type: "boolean" },
  },
  summary:
    "find out which switches help a model, by trying them on tasks, and propose the best set",
  help: `MODEL is PROVIDER/MODEL as ${BRAND.command} models shows it. Without it, the model that you work with.
  --only a,b      try only these switches
  --tokens N      the most that the search may use (${DEFAULT.tokens.toLocaleString("en-US")})
  --minutes N     the longest that it may take (${DEFAULT.minutes})
  --max-cost USD  the most that it may cost. A model that is paid or not on this computer needs it
  --tasks FOLDER  other tasks than those of the program, of at least five kinds
  --look          only say what helps, and propose nothing
  -y, --yes       do not ask again. Needed where there is no terminal
Nothing is switched by it. A better set becomes one change, which goes through a trial and waits for your yes. What you have set for exactly
this model stays as it is. Ctrl-C stops the search, and the same command goes on where it was.`,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const { appHome } = kernel;
    const language = languageOf(io.env);
    const words = wordsIn(language);
    const tokens = amountOf(invocation, "tokens") ?? DEFAULT.tokens;
    const minutes = amountOf(invocation, "minutes") ?? DEFAULT.minutes;
    const dollars = amountOf(invocation, "max-cost") ?? 0;
    const tasks = textOf(given, "tasks");
    const isOnlyTold = given.options.look === true;
    const system = await kernel.system();
    if (!isOn(PROPOSE, EVERY_MODEL, await storedFlags(system)))
      throw new Refused("ERR_EVOLVE_OFF", words.engineOff);
    const name = given.places[0] ?? namesIn(await readModels(appHome))[0];
    if (name === undefined) throw new NotAvailable(words.noArm.no_model);
    const made = await armFor({ appHome, system, signal: io.interrupted }, name, dollars);
    if ("code" in made) {
      if (made.code === "not_local") throw new Refused("ERR_BUDGET", words.dollarsNeeded(name));
      const why = [
        words.noArm[made.code] ?? made.code,
        ...(made.why === undefined ? [] : [made.why]),
      ];
      throw new NotAvailable(`${name}: ${why.join(": ")}`);
    }
    const count = (number: number) => number.toLocaleString(language === "el" ? "el-GR" : "en-US");
    const cost = made.isFree ? null : dollars.toFixed(2);
    const most = words.mostUsed(count(tokens), count(minutes), cost);
    const shown = [
      look.strong(words.switchesOf(name)),
      words.switchesHow(tasks ?? words.ownTasks, most),
      isOnlyTold ? words.switchesTold : words.switchesLater,
    ];
    await mustAgree(
      invocation,
      shown.map((line) => wrapped(line, look.width)).join("\n"),
      words.askSwitches,
      words,
    );
    const file = join(appHome, "evals", `lab-${process.pid}.json`);
    try {
      mkdirSync(join(appHome, "evals"), { recursive: true, mode: 0o700 });
      writeFileSync(file, JSON.stringify(made.arm), { mode: 0o600 });
      const args = [
        ...["-m", "harness_evolve", "flags", "--app-home", appHome, "--arm", file],
        ...["--tokens", String(tokens), "--minutes", String(minutes), "--language", language],
        ...["--only", textOf(given, "only") ?? ""],
        ...(made.isFree ? [] : ["--dollars", String(dollars)]),
        ...(made.arm.local === true ? [] : ["--allow-live"]),
        ...(made.prices === null ? [] : ["--prices", made.prices]),
        ...(tasks === undefined ? [] : ["--suite", resolve(io.cwd, tasks)]),
        ...(isOnlyTold ? ["--report-only"] : []),
      ];
      const say = everyTen((number) => output.note(look.quiet(`· ${words.attempts(number)}`)));
      const { code, out, err } = await askPython({
        ...{ args, io },
        onLine: (line) => say(Number(ATTEMPTS.exec(line)?.[1] ?? 0)),
      });
      if (io.interrupted.aborted) throw new Interrupted(words.searchStopped);
      if (code !== 0) {
        const refused = refusalIn("evolve", err);
        if (refused !== null) throw new Refused(refused.code, refused.words);
        throw new NotAvailable(`the engine broke off: ${err.trim().split("\n").at(-1) ?? code}`);
      }
      const { said, ...found } = JSON.parse(out) as Found;
      const { candidate_id: id } = found;
      const next = id === null ? [] : [wrapped(words.beginsTrial(shortChange(id)), look.width)];
      output.result(found, () => [said, ...next].join("\n"));
      // Nothing was tried: the computer has other work, or a limit of the owner says when the next search may begin.
      return (found.used?.attempts ?? 0) > 0 ? EXIT.success : EXIT.unavailable;
    } finally {
      rmSync(file, { force: true });
    }
  },
};

/** An amount above zero, or nothing. */
function amountOf({ given }: Invocation, name: string): number | undefined {
  const typed = textOf(given, name);
  if (typed === undefined) return undefined;
  const found = Number(typed);
  if (Number.isFinite(found) && found > 0 && (name !== "tokens" || Number.isInteger(found)))
    return found;
  throw new UsageError(`--${name} takes a number above 0, and not ${JSON.stringify(typed)}`);
}
