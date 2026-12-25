/**
 * `learn`, `learn FOCUS...`, `learn on|off` and `learn yes ARTIFACT DIGEST` (plan §9.2, H12): a lesson from the words of the person.
 * The learner proposes it, and only the yes of the person makes it count from the next run on. `/learn` in the terminal interface is this
 * command.
 */
import { randomUUID } from "node:crypto";
import { isDamaged } from "@harness/bff/wire";
import { BRAND, type KernelClient, type Proposal } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { afterYes, sayYes, waiting } from "../history/approval.ts";
import { mustAgree } from "../history/ask.ts";
import { allChanges, changeOf, changeText, whatOf } from "../history/changes.ts";
import { type Language, languageOf } from "../history/language.ts";
import { setFlagsAll } from "../history/status.ts";
import { type Words, wordsIn } from "../history/words.ts";
import { readModels } from "../models/settings.ts";
import { findRun } from "../runs.ts";
import { fit, wrapped } from "../show/look.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import { EVERY_MODEL, isOn, LEARNING_FLAGS, storedFlags } from "../work/flags.ts";
import { type LearnPlace, learnedLines, NOT_TRIED, runsOf, withLearner } from "../work/learn.ts";
import { chooseModel } from "../work/provider.ts";
import type { Trial } from "../work/room.ts";

export const learn: Command = {
  name: "learn",
  places: ["FOCUS..."],
  options: {},
  summary: "say whether learning is on, or keep a lesson from your last correction",
  help: `Without FOCUS it says whether learning is on: ${BRAND.command} learn on, or off with ${BRAND.command} learn off.
With FOCUS, the lesson is taken from the last correction of the conversation. FOCUS is the lesson itself
("use pnpm, not npm"), or the words that say what the lesson is about ("installs").
A lesson is only proposed. It counts from the next run on once you say yes: ${BRAND.command} learn yes ARTIFACT DIGEST`,
  async run(invocation) {
    if (invocation.given.places.length === 0) return statusCommand(invocation);
    return learnCommand(invocation);
  },
};

export const learnOn: Command = {
  name: "learn on",
  places: [],
  options: {},
  summary: "let the harness learn from your words; each lesson still waits for your yes",
  help: `It sets the two learning flags for every model, and lets the harness make new parts (the kill switch of new parts).
Lessons still wait for your yes. Changes of parts that are in use are not switched by this: ${BRAND.command} evolve on does that.`,
  async run(invocation) {
    return switchCommand(invocation, true);
  },
};

export const learnOff: Command = {
  name: "learn off",
  places: [],
  options: {},
  summary: "stop learning from your words",
  help: `It clears the two learning flags and takes the new parts off. What you have said yes to stays, and undo takes it back.
The other kill switch, for changes of parts that are in use, is left as it is.`,
  async run(invocation) {
    return switchCommand(invocation, false);
  },
};

export const learnYes: Command = {
  name: "learn yes",
  places: ["ARTIFACT", "DIGEST"],
  options: {},
  summary: "say yes to a lesson that waits, so that it counts from the next run on",
  help: `ARTIFACT and DIGEST are the two words that the proposal of the lesson prints.
The person sees the line and the digest, and says yes. Nothing counts before that yes.`,
  run: yesCommand,
};

/** Whether learning is on: both learning flags for every model, and the kill switch for new parts. */
async function statusOf(system: KernelClient) {
  const [rows, switches] = await Promise.all([
    storedFlags(system),
    system.call("guards.killswitch_status", {}),
  ]);
  const flags = LEARNING_FLAGS.map(({ flag_id }) => ({
    flag_id,
    on: isOn(flag_id, EVERY_MODEL, rows),
  }));
  const new_parts = switches.growth_enabled;
  return { on: new_parts && flags.every(({ on }) => on), new_parts, flags };
}

async function statusCommand({ output, kernel, look }: Invocation): Promise<ExitCode> {
  const status = await statusOf(await kernel.system());
  output.result(status, () => statusLines(status, look).join("\n"));
  return EXIT.success;
}

async function switchCommand({ output, kernel, look }: Invocation, on: boolean): Promise<ExitCode> {
  const owner = await kernel.owner();
  // Both flags go on before the kill switch, and the kill switch goes off before them: a cut-off command leaves nothing half on.
  if (on) await setFlagsAll(owner, LEARNING_FLAGS, true);
  await owner.call("guards.set_killswitch", { command_id: randomUUID(), growth_enabled: on });
  if (!on) await setFlagsAll(owner, LEARNING_FLAGS, false);
  const status = await statusOf(owner);
  output.result(status, () => statusLines(status, look).join("\n"));
  return EXIT.success;
}

function statusLines(
  { on, new_parts, flags }: Awaited<ReturnType<typeof statusOf>>,
  look: Invocation["look"],
): string[] {
  const word = (isOn: boolean) => (isOn ? "on " : "off");
  return [
    on
      ? look.good("learning is on")
      : `learning is off. Turn it on with: ${BRAND.command} learn on`,
    ...flags.map(({ flag_id, on: isOn }) => `  ${word(isOn)}  ${flag_id}`),
    `  ${word(new_parts)}  new parts (the kill switch of the kernel)`,
  ];
}

async function learnCommand({ given, output, kernel, io, look }: Invocation): Promise<ExitCode> {
  if (!kernel.hasHome) throw new UsageError("there is no conversation yet");
  const system = await kernel.system();
  const run = await system.call("run.get", { run_id: await findRun(system, "last") });
  const trial = { env: io.env, look, note: (text: string) => output.note(look.quiet(`· ${text}`)) };
  const place = await placeOf(kernel.appHome, run, trial);
  const learned = await withLearner(system, place, async (learner) =>
    learner.learn(
      { runs: await runsOf(system, run.session_id) },
      given.places.join(" "),
      io.interrupted,
    ),
  );
  output.result(learned, () => learnedLines(learned).join("\n"));
  return NOT_TRIED.has(learned.code) ? EXIT.failedCheck : EXIT.success;
}

async function yesCommand(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const [artifact_id = "", digest = ""] = given.places;
  const language = languageOf(io.env);
  const words = wordsIn(language);
  const owner = await kernel.owner();
  const change = await waiting(
    owner,
    (await proposalOf(invocation, artifact_id, digest, words)).candidate.candidate_id,
    words,
  );
  // A change that nobody can read cannot be said yes to.
  if (isDamaged(change)) throw new UsageError(whatOf(change, words));
  // The person sees the exact line and the digest before the yes counts (plan §10.1).
  const seen = await changeText(await changeOf(owner, kernel.appHome, change), language, look);
  await mustAgree(invocation, seen, words.askYes, words);
  const story = await sayYes(owner, change, words);
  output.result(story, () =>
    [
      look.good(fit(words.accepted(whatOf(change, words)), look.width)),
      wrapped(afterYes(story, words), look.width),
    ].join("\n"),
  );
  return EXIT.success;
}

/**
 * The proposal of this artifact at this digest. A lesson that the store has staged but nobody has proposed yet is proposed by the
 * engine, as `python -m harness_evolve learned` does. A wrong digest finds nothing, and is refused.
 */
const CORRECTIONS_FLAG = "learning.corrections";

function learningOffWords(language: Language): string {
  return language === "el"
    ? `Η μάθηση είναι κλειστή, οπότε δεν προτείνεται τίποτα. Άνοιξέ τη με: ${BRAND.command} learn on`
    : `Learning is off, so nothing is proposed. Turn it on with: ${BRAND.command} learn on`;
}

async function proposalOf(
  { io, kernel }: Invocation,
  artifact_id: string,
  digest: string,
  words: Words,
): Promise<Proposal> {
  const owner = await kernel.owner();
  const found = await proposalIn(owner, artifact_id, digest);
  if (found !== null) return found;
  const made = await askPython({
    args: ["-m", "harness_evolve", "learned", "--app-home", kernel.appHome],
    io,
  });
  if (made.code !== 0) {
    const refusal = refusalIn("evolve", made.err);
    // Learning is switched on by `learn on`, and that is what the person must hear, in the language of the words.
    if (refusal?.words.includes(CORRECTIONS_FLAG) === true)
      throw new UsageError(learningOffWords(languageOf(io.env)));
    throw new UsageError(refusal?.words ?? words.noChange(`${artifact_id} ${digest}`));
  }
  const after = await proposalIn(owner, artifact_id, digest);
  if (after === null) throw new UsageError(words.noChange(`${artifact_id} ${digest}`));
  return after;
}

async function proposalIn(
  owner: KernelClient,
  artifact_id: string,
  digest: string,
): Promise<Proposal | null> {
  for await (const change of allChanges(owner)) {
    if (isDamaged(change)) continue;
    if (
      change.candidate.artifact_id === artifact_id &&
      change.candidate.candidate_sha256 === digest
    )
      return change;
  }
  return null;
}

/** The project of the run and the model that the command line has chosen. */
async function placeOf(
  appHome: string,
  run: {
    readonly contract: { readonly project: { readonly project_id: string; readonly root: string } };
  },
  trial: Trial,
): Promise<LearnPlace> {
  const model = chooseModel(await readModels(appHome), undefined);
  return {
    appHome,
    project: {
      project_id: run.contract.project.project_id,
      root: run.contract.project.root,
    },
    model: { model_id: model.info.id, provider_id: model.provider.id },
    trial,
  };
}
