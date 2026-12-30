/**
 * `evolve prove CHANGE` (plan §10.1, §10.3): the trial of one change now, for a person who does not wait for the night. It is the work of the night
 * with this one change and nothing else, by the same engine, with the same models and the same limits, so whoever stops it loses nothing: the same
 * command goes on where it was, and so does the next night.
 */
import { standingOf } from "@harness/bff/wire";
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { improving } from "../daemon/improve.ts";
import { nightDayOf, runEngine } from "../daemon/night.ts";
import { NIGHT_HOUR, nightHour } from "../daemon/night-settings.ts";
import { Interrupted, NotAvailable, Refused } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { fit, wrapped } from "../show/look.ts";
import { refusalIn } from "../trials/python.ts";
import { EVERY_MODEL, storedFlags } from "../work/flags.ts";
import { aboutOf, idOf, shortChange } from "./about.ts";
import { mustAgree, YES } from "./ask.ts";
import { findChange } from "./changes.ts";
import { languageOf } from "./language.ts";
import { setAsideFor, trialText, waitsForTrial } from "./trial.ts";
import { wordsIn } from "./words.ts";

/** What the engine says while it works (`_tell_attempts` in `python/harness_evolve/__main__.py`). */
export const ATTEMPTS = /^evolve: attempts (\d+)$/;
/** A line for each attempt would run the question out of the window: some two thousand of them are one trial. */
const EVERY = 10;

/** Says every tenth number that it hears. */
export function everyTen(say: (number: number) => void): (number: number) => void {
  let told = 0;
  return (number) => {
    if (number < told + EVERY) return;
    told = number;
    say(number);
  };
}

export const evolveProve: Command = {
  name: "evolve prove",
  places: ["CHANGE"],
  options: YES,
  summary: "begin the trial of a change now, or go on with it, and do not wait for the night",
  help: `CHANGE is its ID or the beginning of it, as ${BRAND.command} evolve shows it, or "last".
  -y, --yes       do not ask again. Needed where there is no terminal
Your model does the same tasks with the change and without it, up to some two thousand times, so it can take many hours. What it may use at
most was set aside with the change. Ctrl-C stops it and nothing is lost: the same command goes on where it was, and so does the night while
${BRAND.command} daemon runs. A change that has passed waits for your yes: ${BRAND.command} evolve approve CHANGE.`,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const language = languageOf(io.env);
    const words = wordsIn(language);
    const system = await kernel.system();
    const typed = given.places[0] ?? "";
    const change = await findChange(system, typed, words, ["staged", "evaluating"]);
    const id = idOf(change);
    const short = shortChange(id);
    if (!waitsForTrial(change))
      throw new Refused("ERR_NOT_WAITING", words.noTrialHere(words.states[standingOf(change)]));
    const set = (await setAsideFor(system, [change])).get(id);
    if (set === undefined) throw new Refused("ERR_NO_MONEY", words.cannotTry(short));
    const about = aboutOf(change, words).map(([name, text]) => fit(`${name}: ${text}`, look.width));
    const shown = [`${words.trial}: ${trialText(set, language, words)}`, "", words.takesHours];
    const lines = [short, ...about, ...shown.map((line) => wrapped(line, look.width))];
    await mustAgree(invocation, lines.join("\n"), words.askProve, words);
    const rows = await storedFlags(system);
    const hour = rows.find(
      ({ flag_id, model_id }) => flag_id === NIGHT_HOUR.flag_id && model_id === EVERY_MODEL,
    );
    const say = everyTen((number) => output.note(look.quiet(`· ${words.attempts(number)}`)));
    const start = runEngine(kernel.appHome, (line) => say(Number(ATTEMPTS.exec(line)?.[1] ?? 0)));
    const night = nightDayOf(new Date(), nightHour(hour?.value));
    const work = improving({ appHome: kernel.appHome, kernel: system, start, night });
    const { code, out, err } = await work(["night", "--candidate", id], io.interrupted);
    if (io.interrupted.aborted) throw new Interrupted(words.trialStopped(short));
    if (code !== 0) {
      const refused = refusalIn("evolve", err);
      if (refused !== null) throw new Refused(refused.code, refused.words);
      throw new NotAvailable(`the engine broke off: ${err.trim().split("\n").at(-1) ?? code}`);
    }
    const said = JSON.parse(out) as { code: string; said: Record<string, string> };
    const now = await system.call("promotion.rollout", { candidate_id: id });
    output.result({ candidate_id: id, code: said.code, status: now.status }, () =>
      wrapped(said.said[language] ?? said.said.en ?? said.code, look.width),
    );
    return DONE.has(said.code) ? EXIT.success : EXIT.unavailable;
  },
};

/** The trial has come to its end, or it waits for somebody who judges it. Every other code says what was missing. */
const DONE: ReadonlySet<string> = new Set([
  ...["accepted", "by_itself", "rejected", "undecided", "waits"],
]);
