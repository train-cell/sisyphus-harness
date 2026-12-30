/**
 * `learn`, `learn FOCUS...`, `learn on|off` and `learn yes ARTIFACT DIGEST` (plan §9.2, H12): a lesson from the words of the person.
 * The learner proposes it, and only the yes of the person makes it count from the next run on. `/learn` in the terminal interface is this
 * command.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { isDamaged, isLesson, standingOf } from "@harness/bff/wire";
import { BRAND, type ContractTypes, type KernelClient, type Proposal } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { roomIn } from "../daemon/words.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { afterYes, ENDED, shortChange, whatOf } from "../history/about.ts";
import { readable, sayYes } from "../history/approval.ts";
import { mustAgree } from "../history/ask.ts";
import { allChanges, changeText } from "../history/changes.ts";
import { languageOf } from "../history/language.ts";
import type { LearnWords } from "../history/learn-words.ts";
import { countedLines } from "../history/lines.ts";
import { setFlagsAll } from "../history/status.ts";
import { type Words, wordsIn } from "../history/words.ts";
import { SKILLS_FLAG } from "../parts/skill.ts";
import { findRun } from "../runs.ts";
import { fit, wrapped } from "../show/look.ts";
import { EVERY_MODEL, isOn, LEARNING_FLAGS, storedFlags } from "../work/flags.ts";
import {
  type HandedOver,
  handOver,
  handOverFirst,
  NoEngine,
  tryHandOver,
} from "../work/hand-over.ts";
import { type LearnPlace, runsOf, withLearner } from "../work/learn.ts";
import { learnedLines, NOT_TRIED, quietly } from "../work/learn-lines.ts";
import type { Trial } from "../work/room.ts";
import { modelOfRun } from "../work/route.ts";
import { isTaught, taughtLines, taughtYes, waitingTaught } from "./learn-taught.ts";

export const learn: Command = {
  name: "learn",
  places: ["FOCUS..."],
  options: {},
  summary: "say whether learning is on, or keep a lesson from your last correction",
  help: `Without FOCUS it says whether learning is on, and shows the lessons that wait for your yes: ${BRAND.command} learn on, or off with ${BRAND.command} learn off.
With FOCUS, the lesson is taken from the last correction of the conversation. FOCUS is the lesson itself
("use pnpm, not npm"), or the words that say what the lesson is about ("installs"). Each lesson is tried on what went wrong, so a rule
that nothing in the conversation went against is not taken. Write that one into AGENTS.md yourself.
A lesson is only proposed. It counts from the next run on once you say yes: ${BRAND.command} learn yes ARTIFACT DIGEST
A skill that a strong model has taught (docs/guides/DISTILLATION.md) waits here too, until it is in this project or you put it away.`,
  async run(invocation) {
    if (invocation.given.places.length === 0) {
      const system = await invocation.kernel.system();
      const { io, kernel } = invocation;
      return tellStatus(invocation, system, () => [], await tryHandOver(kernel.appHome, io));
    }
    return learnCommand(invocation);
  },
};

export const learnOn: Command = {
  name: "learn on",
  places: [],
  options: {},
  summary: "let the harness learn from your words; each lesson still waits for your yes",
  help: `It sets the two learning flags for every model, and lets the kernel change what is in use and take new parts: a lesson first looks
for a rule or a skill that it can change, and only then makes a new one.
Both switches of the kernel count for ${BRAND.command} evolve too, if that is on.`,
  async run(invocation) {
    const { kernel } = invocation;
    const owner = await kernel.owner();
    // The flags go on first, so a command that is cut off leaves nothing on that is only half switched.
    await setFlagsAll(owner, LEARNING_FLAGS, true);
    // Changing what is there comes before making something new (plan §9.2), so learning needs both.
    const wish = { command_id: randomUUID(), evolution_enabled: true, growth_enabled: true };
    await owner.call("guards.set_killswitch", wish);
    return tellStatus(invocation, owner, (words) => [words.alsoOpens]);
  },
};

export const learnOff: Command = {
  name: "learn off",
  places: [],
  options: {},
  summary: "stop learning from your words",
  help: `It clears the two learning flags and nothing else. What you have said yes to stays in use, and ${BRAND.command} undo takes it back.
The switches of the kernel, which count for ${BRAND.command} evolve too, stay as they are: ${BRAND.command} evolve off closes them.`,
  async run(invocation) {
    const { kernel } = invocation;
    const owner = await kernel.owner();
    await setFlagsAll(owner, LEARNING_FLAGS, false);
    return tellStatus(invocation, owner, (words, { new_parts, changes }) => [
      words.staysYours,
      ...(new_parts || changes ? [words.staysOpen, `  ${BRAND.command} evolve off`] : []),
    ]);
  },
};

export const learnYes: Command = {
  name: "learn yes",
  places: ["ARTIFACT", "DIGEST"],
  options: {},
  summary: "say yes to a lesson that waits, so that it counts from the next run on",
  help: `ARTIFACT and DIGEST are the two words that the proposal of the lesson prints. You see exactly what changes before you say yes, and
nothing counts before that. A skill has to be compared on other tasks first (docs/guides/PROMOTION.md), and this command hands it over.
One that a strong model has taught was tried already (docs/guides/DISTILLATION.md): with your yes it goes into .agents/skills of this
project, and ${BRAND.command} skills archive NAME takes it out again.`,
  run: yesCommand,
};

/**
 * Whether learning is on: both learning flags for every model, and the kill switch for new parts. When only the one for changes is closed,
 * no lesson can change what is in use, and that is said. One for a skill needs tasks that get their skills.
 */
async function statusOf(system: KernelClient) {
  const [rows, switches] = await Promise.all([
    storedFlags(system),
    system.call("guards.killswitch_status", {}),
  ]);
  const flags = LEARNING_FLAGS.map(({ flag_id }) => ({
    flag_id,
    on: isOn(flag_id, EVERY_MODEL, rows),
  }));
  const { growth_enabled: new_parts, evolution_enabled: changes } = switches;
  const skills = isOn(SKILLS_FLAG.flag_id, EVERY_MODEL, rows);
  return { on: new_parts && flags.every(({ on }) => on), new_parts, changes, skills, flags };
}

type Status = Awaited<ReturnType<typeof statusOf>>;

async function tellStatus(
  invocation: Invocation,
  system: KernelClient,
  more: (words: LearnWords, status: Status) => readonly string[] = () => [],
  asked: readonly HandedOver[] = [],
): Promise<ExitCode> {
  const { io, output, look } = invocation;
  const status = await statusOf(system);
  const taught = await waitingTaught(invocation);
  const all = wordsIn(languageOf(io.env));
  const { learn: words, on, off } = all;
  const waiting = await waitingLessons(system);
  // `code` stands only where there is no proposal. An older text of a lesson that is there already is no news.
  const held = asked.filter(
    ({ artifact_id, code }) =>
      code !== undefined && !waiting.some(({ candidate }) => candidate.artifact_id === artifact_id),
  );
  const told = {
    ...status,
    waiting: waiting.map(({ candidate, contract }) => ({
      artifact_id: candidate.artifact_id,
      digest: candidate.candidate_sha256,
      change: contract.change,
    })),
    not_proposed: held,
    taught: taught.map(({ taught: { artifact_id, sha256, name }, taken }) => ({
      ...{ artifact_id, digest: sha256, name, taken },
    })),
  };
  const width = Math.max(on.length, off.length) + 2;
  const line = (isOn: boolean, what: string) => `  ${(isOn ? on : off).padEnd(width)}${what}`;
  const [corrections, experience] = status.flags;
  output.result(told, () =>
    [
      status.on ? look.good(words.on) : words.off,
      line(corrections?.on === true, `${words.corrections} (${corrections?.flag_id})`),
      line(experience?.on === true, `${words.experience} (${experience?.flag_id})`),
      line(status.skills, `${words.skills} (${SKILLS_FLAG.flag_id})`),
      line(status.new_parts, words.newParts),
      line(status.changes, words.changes),
      ...more(words, status),
      ...(status.on && !status.changes ? [words.toChange, `  ${BRAND.command} learn on`] : []),
      ...(status.on && !status.skills
        ? [words.forSkills, `  ${BRAND.command} flags set ${SKILLS_FLAG.flag_id} on`]
        : []),
      ...waitingLines(waiting, held, all, look),
      ...taughtLines(taught, invocation),
    ].join("\n"),
  );
  return EXIT.success;
}

/** The lessons that wait for the yes of the person, the newest first. */
async function waitingLessons(system: KernelClient): Promise<Proposal[]> {
  const found: Proposal[] = [];
  for await (const one of allChanges(system))
    if (!isDamaged(one) && isLesson(one) && standingOf(one) === "awaiting_approval")
      found.push(one);
  return found;
}

/** Each lesson with the command that decides about it, and why the engine has made no change of another one. */
const waitingLines = (
  waiting: readonly Proposal[],
  held: readonly HandedOver[],
  words: Words,
  look: Invocation["look"],
): string[] => [
  ...(waiting.length > 0 ? ["", words.learn.waiting(waiting.length)] : []),
  ...waiting.flatMap((one) => [
    fit(`  ${whatOf(one, words)}`, look.width),
    `    ${BRAND.command} learn yes ${one.candidate.artifact_id} ${one.candidate.candidate_sha256}`,
  ]),
  ...(held.length > 0 ? ["", words.learn.notProposed] : []),
  ...held.map((one) =>
    wrapped(`  ${one.artifact_id}: ${whyNot(one, words.learn) ?? one.code}`, look.width),
  ),
];

async function learnCommand({ given, output, kernel, io, look }: Invocation): Promise<ExitCode> {
  if (!kernel.hasHome) throw new UsageError("there is no conversation yet");
  const system = await kernel.system();
  const run = await system.call("run.get", { run_id: await findRun(system, "last") });
  const trial = { env: io.env, look, note: quietly(output, look) };
  const place = await placeOf(system, kernel.appHome, run, trial);
  const learned = await withLearner(system, place, async (learner) =>
    learner.learn(
      { runs: await runsOf(system, run.session_id) },
      given.places.join(" "),
      io.interrupted,
    ),
  );
  await handOverFirst(system, kernel.appHome, learned, io);
  // Whoever asks for a lesson gets it without the flag, and would hear only at the yes that this one needs it.
  const isOff = !isOn("learning.corrections", place.model.model_id, await storedFlags(system));
  const words = wordsIn(learned.language).learn;
  const first =
    learned.proposal === null || !isOff ? [] : [words.firstOn, `  ${BRAND.command} learn on`];
  output.result(learned, () => [...learnedLines(learned, look), ...first].join("\n"));
  return NOT_TRIED.has(learned.code) ? EXIT.failedCheck : EXIT.success;
}

async function yesCommand(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const [artifact_id = "", digest = ""] = given.places;
  if (isTaught(artifact_id)) return taughtYes(invocation);
  const language = languageOf(io.env);
  const words = wordsIn(language);
  const owner = await kernel.owner();
  const proposal = await proposalOf(invocation, artifact_id, digest);
  if (!isLesson(proposal)) {
    // No yes of a person puts a skill in use before the gate has compared it.
    output.result(proposal, () => handedOver(proposal, words.learn).join("\n"));
    return EXIT.success;
  }
  // Nobody can say yes to a text that does not read any more. The yes is for the text that is shown here, and no other (plan §10.1).
  const shown = await readable(owner, kernel.appHome, proposal.candidate.candidate_id, words);
  const change = shown.proposal;
  const { candidate_id } = change.candidate;
  // All of it, and at last the lines that count: a small terminal shows only the end of a long text.
  const whole = await changeText(shown, language, look, true);
  const lines = await countedLines(shown.files, words.learn, look);
  const seen = [whole, "", ...lines].join("\n");
  const refuse = `${BRAND.command} evolve reject ${shortChange(candidate_id)}`;
  await mustAgree(invocation, seen, words.askYes, {
    ...words,
    addYes: words.learn.atTerminal,
    unchanged: `${words.unchanged}. ${words.learn.stillWaits} ${refuse}`,
  });
  const story = await sayYes(owner, change, words);
  output.result(story, () =>
    [
      look.good(fit(words.accepted(whatOf(change, words)), look.width)),
      wrapped(afterYes(story, words), look.width),
    ].join("\n"),
  );
  return EXIT.success;
}

export const handedOver = ({ candidate }: Proposal, words: LearnWords): string[] => [
  words.handedOver,
  words.notAlone,
  words.seeIt,
  `  ${BRAND.command} evolve show ${candidate.candidate_id}`,
];

/** So long another window that says yes to the same lesson has to end its own question to the engine. */
const BUSY_MS = 15_000;
const LOOK_MS = 500;
/**
 * So long a yes to a skill waits for a quieter computer. The kernel lets no comparison begin while it is busy, hot or low on power, and a
 * person who has just worked with a model on it would hear a no for that alone. A rule waits for nothing but the yes.
 */
const ROOM_MS = 120_000;
const ROOM_LOOK_MS = 1_000;

/**
 * The proposal of this artifact at this digest. A lesson that the store has staged but nobody has proposed yet is proposed by the
 * engine now. A wrong digest finds nothing, and is refused.
 */
export async function proposalOf(
  { io, kernel, output }: Pick<Invocation, "io" | "kernel" | "output">,
  artifact_id: string,
  digest: string,
  roomMs = ROOM_MS,
): Promise<Proposal> {
  const language = languageOf(io.env);
  const words = wordsIn(language);
  const owner = await kernel.owner();
  const isAsked = ({ candidate }: Proposal) => candidate.candidate_sha256 === digest;
  // No clock on the wall: somebody can set that one back while this waits.
  let busyEnd = performance.now() + BUSY_MS;
  let roomEnd: number | undefined;
  let isAskedInQuiet = false;
  for (; ; await pause(LOOK_MS, null, { signal: io.interrupted })) {
    // The engine looks first, also when there is a change of it: what the person has said after that takes its place.
    const isThere = (await changesOf(owner, artifact_id)).some(isAsked);
    const answers = isThere
      ? await tryHandOver(kernel.appHome, io)
      : await asked(kernel.appHome, io, words);
    const why = answers.find((one) => one.artifact_id === artifact_id);
    const after = await changesOf(owner, artifact_id);
    const waiting = after.find((one) => isLesson(one) && standingOf(one) === "awaiting_approval");
    const made = after.find(isAsked);
    if (made !== undefined && (waiting === undefined || !ENDED.includes(standingOf(made)))) {
      if (isLesson(made) && !isOn("learning.corrections", EVERY_MODEL, await storedFlags(owner)))
        throw new UsageError(`${words.learn.offNow} ${BRAND.command} learn on`);
      await mustBeOpen(owner, artifact_id, words.learn);
      return made;
    }
    if (why?.code === "busy" && performance.now() < busyEnd) continue;
    if (why?.code === "rests") {
      const reasons = await reasonsToWait(owner);
      if (reasons.length > 0) {
        if (roomEnd === undefined) output.note(words.learn.waitsForRoom(roomIn(reasons, language)));
        roomEnd ??= performance.now() + roomMs;
        // The engine is a program of its own, so it is started again only when the kernel says that there is room.
        while (performance.now() < roomEnd && (await reasonsToWait(owner)).length > 0)
          await pause(ROOM_LOOK_MS, null, { signal: io.interrupted });
        if (performance.now() >= roomEnd)
          throw new NotAvailable(words.learn.noRoom(roomIn(reasons, language)));
        busyEnd = performance.now() + BUSY_MS;
        isAskedInQuiet = false;
        continue;
      }
      // The room may have come between the two looks, so the engine is asked once more. When it still says no on a quiet computer, the part had
      // its trial today. That is no matter of a minute, and the engine says it.
      if (roomEnd !== undefined && !isAskedInQuiet) {
        isAskedInQuiet = true;
        continue;
      }
    }
    if (why?.code === "off") await mustBeOpen(owner, artifact_id, words.learn);
    throw new UsageError(
      waiting === undefined
        ? (whyNot(why, words.learn) ?? words.noChange(`${artifact_id} ${digest}`))
        : `${words.learn.first} ${BRAND.command} learn yes ${artifact_id} ${waiting.candidate.candidate_sha256}`,
    );
  }
}

/**
 * The kernel takes a new part only while one switch is on, and a change of a part in use while the other one is. It overwrites no text that
 * somebody has changed by hand. The person hears that before they read a text and say yes to it for nothing.
 */
async function mustBeOpen(
  system: KernelClient,
  artifact_id: string,
  words: LearnWords,
): Promise<void> {
  const { promoted, drifted } = await system.call("store.check_drift", { artifact_id });
  if (drifted) throw new UsageError(words.byHand);
  const switches = await system.call("guards.killswitch_status", {});
  if (promoted === null ? switches.growth_enabled : switches.evolution_enabled) return;
  throw new UsageError(`${words.kernelOff} ${BRAND.command} learn on`);
}

/** What the kernel says that new things wait for. */
const reasonsToWait = async (system: KernelClient): Promise<readonly string[]> =>
  (await system.call("kernel.resource_status", {})).machine.background_waits_for;

async function asked(appHome: string, io: Invocation["io"], words: Words): Promise<HandedOver[]> {
  try {
    return await handOver(appHome, io);
  } catch (error) {
    if (!(error instanceof NoEngine)) throw error;
    throw new UsageError(`${words.learn.noProposal} ${words.learn.forReport(error.code)}`);
  }
}

/** Why the engine has proposed nothing: by its code where a command helps, and else in its own sentence. */
function whyNot(why: HandedOver | undefined, words: LearnWords): string | null {
  if (why?.code === "learning_off") return `${words.offNow} ${BRAND.command} learn on`;
  if (why?.code === "held") return words.byHand;
  if (why?.code === "level") return `${words.notShown} ${BRAND.command} bench model PROVIDER/MODEL`;
  if (why?.code === "proposals_off")
    return `${words.proposalsOff} ${BRAND.command} flags set evolve.propose on`;
  return why?.reason ?? null;
}

/** The changes of this part that read, the newest first. */
async function changesOf(owner: KernelClient, artifact_id: string): Promise<Proposal[]> {
  const found: Proposal[] = [];
  for await (const change of allChanges(owner))
    if (!isDamaged(change) && change.candidate.artifact_id === artifact_id) found.push(change);
  return found;
}

/** The project of the run and the model that worked in it, by its record: the one of now can be another one. */
async function placeOf(
  system: KernelClient,
  appHome: string,
  { run_id, contract }: ContractTypes["Run"],
  trial: Trial,
): Promise<LearnPlace> {
  const { project_id, root } = contract.project;
  const [provider_id = "", ...rest] = ((await modelOfRun(system, run_id)) ?? "").split("/");
  const model = { model_id: rest.join("/"), provider_id };
  return { appHome, project: { project_id, root }, model, trial };
}
