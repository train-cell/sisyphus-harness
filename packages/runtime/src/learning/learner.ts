/**
 * Learning from corrections (plan §9.2). One path for a correction, for `/learn` and for a hard task: recognize, guard,
 * test, find the place, replay without and with the text, and hand over a candidate. Whatever stops on the way leaves
 * nothing behind but a note in the record.
 */
import { type ContractTypes, canonicalJson, type KernelClient } from "@harness/protocol";
import { codeOf, RuntimeError } from "../errors.ts";
import { closedFor, stage, sweep } from "./candidate.ts";
import { type Draft, draftOf, guidanceKey, type SkillText } from "./draft.ts";
import {
  claimOfExperience,
  type Experience,
  expectationsOf,
  experienceIn,
  lineOf,
  skillOf,
} from "./experience.ts";
import { learningIsOn } from "./flags.ts";
import { neutral, type Redact, refusalOf } from "./guard.ts";
import type { Round, Source } from "./history.ts";
import type { KeptLesson } from "./kept.ts";
import {
  explain,
  type Learned,
  type LearnedCode,
  note,
  type Proposal,
  type Way,
} from "./learned.ts";
import type { Expectation, Language, Lesson } from "./lesson.ts";
import { lessonLock, locked, STORE_LOCK } from "./lock.ts";
import { Lineage, type OriginOf } from "./origin.ts";
import { type Decision, placeFor } from "./place.ts";
import { read } from "./reading.ts";
import { type Finding, recognize } from "./recognize.ts";
import { recordedInKernel, roundsOf } from "./record.ts";
import { type Claim, claimOf, ruleOf } from "./rule.ts";
import { type OwnFile, StoreShelf } from "./shelf.ts";
import type { SkillDesk } from "./skill-desk.ts";
import { type LessonTest, type Replayer, testOf, tryLesson } from "./trial.ts";
import { changesOf, type DigestNow, digestsBelow, undoneIn } from "./undone.ts";
import { isGreek, plain } from "./words.ts";

export interface LearnerDeps {
  /** A connection with the rights of the system. No model gets it. */
  readonly system: KernelClient;
  readonly appHome: string;
  readonly project: { readonly project_id: string; readonly root: string };
  readonly model: { readonly model_id: string; readonly provider_id: string };
  /** Says where a run comes from. A run that nobody knows is not learned from. */
  readonly originOf: OriginOf;
  /** Takes secrets out of a text. */
  readonly redact: Redact;
  /** Runs the example of a test in a copy of the project (trial.ts, `replayIn`). */
  readonly replay: Replayer;
  /** Called once before the first try: two tries take minutes and tokens, and the person hears of them before they begin. */
  readonly beforeTries?: (lesson: LessonToTry) => Promise<void>;
  /** Null when the memory program is not there. Then no skill of the harness gets the line of a correction. */
  readonly skills: SkillDesk | null;
  /** False when no run of this model reads a skill of the harness. Then nothing is learned into one: a try could not show anything. */
  readonly readsSkills?: boolean;
  /** The files in which the person keeps rules for the AI, such as `AGENTS.md`. They are only read. */
  readonly ownFiles?: () => Promise<readonly OwnFile[]>;
  readonly flags?: readonly ContractTypes["FeatureFlag"][];
  readonly digestNow?: DigestNow;
}

export interface LessonToTry {
  readonly line: string;
  /** The language of the person. */
  readonly language: Language;
  /** The run that went wrong. */
  readonly about: string;
  /** From a hard task that worked in the end, and not from a word of the person. */
  readonly isFromWork: boolean;
}

/** The runs of one conversation, oldest first. The last one has the newest message. */
export interface Conversation {
  readonly runs: readonly string[];
  /** Files whose change the person took back, when the caller saw it before the newest run began (`undoneBefore`). */
  readonly undone?: readonly string[];
}

/** How many runs back a correction can reach, and how many `/learn` looks through. */
const RECENT_RUNS = 6;
const RUNS_FOR_LEARN = 20;
const MAX_SOURCE = 512;
interface Lead {
  readonly way: Way;
  readonly reason: string | null;
  /** The round with the words that taught it. */
  readonly taught: Source;
  /** The round that went wrong, and the request that began the work. */
  readonly about: Round;
  readonly request: string;
  readonly expects: readonly Expectation[];
  readonly claim: Claim;
  readonly line: string;
  readonly language: Language;
  readonly skill: ((example: string) => SkillText) | null;
}

type Stop = Extract<Decision, { kind: "stop" }>;
type Plan =
  | { readonly decision: Stop; readonly draft: null }
  | { readonly decision: Exclude<Decision, Stop>; readonly draft: Draft };

/** What was said and done in the last runs of a conversation. */
type Heard = {
  readonly rounds: readonly Round[];
  /** False when the conversation is longer than anybody can look through. */
  readonly isWhole: boolean;
};

/** What came of a lesson, before it is told and noted. */
type Came = readonly [code: LearnedCode, more: Partial<Learned>];

export class Learner {
  readonly #deps: LearnerDeps;
  /** One after the other, because two lessons may change the same text. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(deps: LearnerDeps) {
    this.#deps = deps;
  }

  /** Looks at the newest message, after its run has ended. It does nothing unless a flag is on. */
  watch(conversation: Conversation, signal: AbortSignal): Promise<Learned> {
    const { flags = [], model, readsSkills = true } = this.#deps;
    const corrections = learningIsOn("corrections", model.model_id, flags);
    const experience = readsSkills && learningIsOn("experience", model.model_id, flags);
    return this.#inOrder(async () => {
      if (!corrections && !experience) return this.#told("learning_is_off", "correction", "en");
      const heard = await this.#heard(conversation.runs.slice(-RECENT_RUNS));
      if (heard === null) return this.#told("not_of_a_person", "correction", "en");
      const { rounds, isWhole } = heard;
      const last = rounds.at(-1);
      if (last === undefined) return this.#told("no_correction", "correction", "en");
      const before = rounds.slice(0, -1);
      if (corrections) {
        const undone = conversation.undone ?? (await this.#undone(conversation.runs, before));
        const finding = recognize({ said: last.said, before, undone });
        if (finding.verdict !== "none") {
          if (!isWhole) return this.#tooLong(last, "correction");
          return this.#follow(finding, last, "correction", signal);
        }
      }
      const hard = experience ? experienceIn(last) : null;
      if (hard === null) return this.#told("no_correction", "correction", languageOf(last.said));
      if (!isWhole) return this.#tooLong(last, "experience");
      return this.#fromExperience(hard, rounds, last, "experience", signal);
    });
  }

  /**
   * `/learn [focus]`. The person asks, so no flag is needed and a weak sign is enough. The focus is a lesson of its own
   * (`/learn use pnpm, not npm`), or it names what the lesson is about.
   */
  learn(conversation: Conversation, focus: string, signal: AbortSignal): Promise<Learned> {
    return this.#inOrder(async () => {
      const heard = await this.#heard(conversation.runs.slice(-RUNS_FOR_LEARN));
      if (heard === null) return this.#told("not_of_a_person", "learn", languageOf(focus));
      const { rounds, isWhole } = heard;
      const newest = rounds.at(-1);
      if (newest !== undefined && !isWhole)
        return this.#tooLong(newest, "learn", focus || newest.said);
      const found = leadOf(rounds, focus);
      if (found !== null) return this.#follow(found.finding, found.round, "learn", signal);
      for (const [at, round] of [...rounds.entries()].reverse()) {
        const hard = experienceIn(round);
        if (hard !== null && speaksOf(focus, [round.said, ...hard.steps])) {
          return this.#fromExperience(hard, rounds.slice(0, at + 1), round, "learn", signal);
        }
      }
      const last = rounds.at(-1);
      const told = { way: "learn", taught: last?.source ?? null } as const;
      // Whoever has said the rule itself hears why it was not taken, and what they can do.
      if (read(focus).wishes.length > 0)
        return this.#ended("nothing_against_it", { ...told, language: languageOf(focus) });
      const language = languageOf(`${focus} ${last?.said ?? ""}`);
      return this.#ended("nothing_to_learn", { ...told, language });
    });
  }

  /** The files that the person has changed back since this run. Ask before the next run begins. */
  async undoneBefore(runId: string): Promise<string[]> {
    const { system, project, digestNow = digestsBelow(project.root) } = this.#deps;
    const rounds = await roundsOf(await recordedInKernel(system, runId));
    const acts = rounds.flatMap((round) => round.acts);
    return undoneIn(await changesOf(system, runId), acts, digestNow);
  }

  #inOrder(work: () => Promise<Learned>): Promise<Learned> {
    const mine = this.#last.then(work);
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  /** The rounds of these runs, or null when one of them is no work of a person. */
  async #heard(runs: readonly string[]): Promise<Heard | null> {
    const { system, originOf, project } = this.#deps;
    const rounds: Round[] = [];
    const lineage = new Lineage(system, originOf);
    let isWhole = true;
    for (const runId of runs) {
      const recorded = await recordedInKernel(system, runId);
      const whose = await lineage.whose(recorded.run);
      if (whose === "other") return null;
      if (whose === "unseen") isWhole = false;
      // A lesson of one project is never made of the work in another one.
      if (recorded.run.contract.project.project_id !== project.project_id) return null;
      // What a helper did belongs to its task. Its goal is not in the words of the person.
      if (!(await lineage.hasOwnGoal(recorded.run))) continue;
      const before = await lineage.goalBefore(recorded.run);
      rounds.push(...(await roundsOf(recorded, before)));
    }
    return { rounds, isWhole };
  }

  #tooLong(round: Round, way: Way, words = round.said): Promise<Learned> {
    const of = { way, language: languageOf(words), taught: round.source };
    return this.#ended("conversation_too_long", of);
  }

  /** Later changes count too, so a file that the newest run has written again is not taken for one that was undone. */
  async #undone(runs: readonly string[], before: readonly Round[]): Promise<string[]> {
    const { system, project, digestNow = digestsBelow(project.root) } = this.#deps;
    const last = before.at(-1);
    if (last === undefined) return [];
    const later = runs.slice(runs.lastIndexOf(last.run_id));
    const changes = [];
    for (const runId of later) changes.push(...(await changesOf(system, runId)));
    return undoneIn(changes, last.acts, digestNow);
  }

  async #follow(finding: Finding, round: Round, way: Way, signal: AbortSignal): Promise<Learned> {
    const { reason, lesson, about, request } = finding;
    const language = languageOf(round.said);
    const taught = round.source;
    const end = (code: LearnedCode) => this.#ended(code, { way, reason, language, taught });
    if (finding.verdict === "unclear") return end("unclear_correction");
    if (lesson === null || about === null || request === null) return end("nothing_to_learn");
    // A wish for one kind of request names it, unless the person named the case.
    const scope = finding.span === "request" && lesson.when === null ? request.said.trim() : null;
    const refusal = refusalOf(
      { lesson, said: round.said, span: finding.span, request: scope },
      this.#deps.redact,
    );
    if (refusal !== null) return end(`not_reusable_${refusal}`);
    return this.#teach(
      {
        way,
        reason,
        taught,
        about,
        request: request.said,
        expects: lesson.expects,
        claim: scopedClaim(lesson, scope),
        line: ruleOf(lesson, scope),
        language: lesson.language,
        skill: null,
      },
      signal,
    );
  }

  async #fromExperience(
    hard: Experience,
    rounds: readonly Round[],
    round: Round,
    way: Way,
    signal: AbortSignal,
  ): Promise<Learned> {
    const expects = expectationsOf(hard);
    const lesson: Lesson = { language: hard.language, expects, when: null };
    const commands = [...hard.steps, ...hard.failed, ...(hard.goal === null ? [] : [hard.goal])];
    const named: Lesson = {
      ...lesson,
      expects: commands.map((term) => ({ kind: "uses", term, places: ["command"] })),
    };
    const taught = round.source;
    if (this.#deps.readsSkills === false) {
      const { language } = hard;
      return this.#ended("skills_are_off", { way, reason: "hard_task", language, taught });
    }
    const refusal = refusalOf(
      { lesson: named, said: round.said, span: "always", request: null },
      this.#deps.redact,
    );
    if (refusal !== null) {
      const language = hard.language;
      return this.#ended(`not_reusable_${refusal}`, { way, reason: "hard_task", language, taught });
    }
    const { project_id } = this.#deps.project;
    return this.#teach(
      {
        way,
        reason: "hard_task",
        taught,
        about: round,
        request: requestOf(rounds, round),
        expects,
        claim: claimOfExperience(hard),
        line: lineOf(hard),
        language: hard.language,
        skill: (example) => skillOf(hard, project_id, example),
      },
      signal,
    );
  }

  /** From a lesson to a candidate. An error is an answer too, and it is in the record. */
  async #teach(lead: Lead, signal: AbortSignal): Promise<Learned> {
    const { project } = this.#deps;
    const example = neutral(lead.request, this.#deps.redact);
    if (example === null) return this.#ended("no_clean_example", lead);
    let came: Came;
    try {
      const name = lessonLock(project.project_id);
      came = await locked(this.#deps.system, name, signal, () =>
        this.#propose(lead, example, signal),
      );
    } catch (error) {
      if (signal.aborted) throw error;
      came = [failureCode(codeOf(error)), { error: codeOf(error) }];
    }
    return this.#ended(came[0], lead, came[1]);
  }

  async #propose(lead: Lead, example: string, signal: AbortSignal): Promise<Came> {
    const { system, appHome, replay } = this.#deps;
    const { line } = lead;
    const test = testOf(example, lead.expects, lead.about);
    const planned = await this.#plan(lead, example, test);
    if (planned.draft === null) {
      const { reason, where, digest = null } = planned.decision;
      return [reason, { where, digest }];
    }
    const { decision, draft } = planned;
    const ofWhatIsInUse = decision.kind === "update" && decision.target.live !== null;
    const closed = () => closedFor(system, { ofLiveVersion: draft.live !== null, ofWhatIsInUse });
    // Two replays cost time, so the switches are asked first, and again after them.
    const isClosed = await closed();
    if (isClosed !== null) return [isClosed, {}];
    const about = lead.about.run_id;
    const isFromWork = lead.reason === "hard_task";
    await this.#deps.beforeTries?.({ line, language: lead.language, about, isFromWork });
    const { outcome, not_run } = await tryLesson(
      test,
      { ...draft.guidance, about },
      replay,
      signal,
    );
    if (outcome === "passes_without") return ["works_without_it", {}];
    if (outcome === "does_not_help") return ["does_not_help", {}];
    // Learners of other projects may have changed the same skill during the replays, so it is read again, by one at a time.
    const stored = await locked(system, STORE_LOCK, signal, async () => {
      const now = await this.#plan(lead, example, test);
      const { project_id } = this.#deps.project;
      const isTried =
        canonicalJson(guidanceKey(now.draft?.guidance, project_id)) ===
        canonicalJson(guidanceKey(draft.guidance, project_id));
      if (now.draft === null || !isTried) {
        throw new RuntimeError("ERR_LEARN_CHANGED", "the text has changed since it was tried");
      }
      const isClosedNow = await closed();
      if (isClosedNow !== null) return isClosedNow;
      await sweep(appHome);
      const sha256 = await stage(system, appHome, now.draft, linkOf(lead.taught), signal);
      return { ...now.draft, sha256 };
    });
    if (typeof stored === "string") return [stored, {}];
    const proposal: Proposal = {
      artifact_id: stored.artifact_id,
      version: stored.version,
      sha256: stored.sha256,
      kind: stored.kind,
      is_new: decision.kind === "create",
      reason: decision.reason,
      line,
      instead_of: decision.kind === "update" ? decision.replaces.map((old) => old.line) : [],
      test,
      not_run,
      beside: decision.beside ?? null,
    };
    return ["proposed", { proposal }];
  }

  /** Where the lesson belongs now, and the text that it would give there. */
  async #plan(lead: Lead, example: string, test: LessonTest): Promise<Plan> {
    const { system, appHome, project, skills, readsSkills = true } = this.#deps;
    const { claim, line, language, request } = lead;
    const { project_id } = project;
    const ownFiles = (await this.#deps.ownFiles?.()) ?? [];
    const shelf = new StoreShelf(system, appHome, project.root, readsSkills ? skills : null);
    const decision = await placeFor({ claim, project_id, request, ownFiles }, shelf);
    if (decision.kind === "stop") return { decision, draft: null };
    const source = linkOf(lead.taught);
    const lesson: KeptLesson = { project_id, line, claim, test, source, why: decision.reason };
    const skill = lead.skill?.(example) ?? null;
    const taken = await shelf.names();
    return { decision, draft: draftOf({ lesson, decision, language, skill, taken }) };
  }

  #told(code: LearnedCode, way: Way, language: Language, more: Partial<Learned> = {}): Learned {
    const explanation = explain(code, language, more.proposal?.reason ?? null);
    const nowhere = { where: null, digest: null, proposal: null };
    const nothing = { reason: null, source: null, ...nowhere, error: null };
    return { code, way, language, explanation, ...nothing, ...more };
  }

  /** Says what came of it, and notes it. */
  async #ended(
    code: LearnedCode,
    of: { way: Way; language: Language; taught: Source | null; reason?: string | null },
    more: Partial<Learned> = {},
  ): Promise<Learned> {
    const { system, project, model } = this.#deps;
    const source = of.taught === null ? null : linkOf(of.taught);
    const learned = this.#told(code, of.way, of.language, {
      reason: of.reason ?? null,
      source,
      ...more,
    });
    try {
      await note(system, learned, {
        session_id: of.taught?.session ?? "",
        project_id: project.project_id,
        ...model,
      });
    } catch (error) {
      if (learned.proposal === null) throw error;
      // The candidate is in the store and waits for a yes. Nobody could give it who does not hear of it.
      return { ...learned, error: codeOf(error) };
    }
    return learned;
  }
}

/** The place of a turn, as the search over old conversations writes it (M3.2). */
export function linkOf({ session, turn, entry }: Source): string {
  return `session://${session}/${turn}${entry === null ? "" : `/${entry}`}`.slice(0, MAX_SOURCE);
}

const languageOf = (text: string): Language => (isGreek(text) ? "el" : "en");

/** The codes of a failed trial that have a sentence of their own. Any other failure is `learning_failed`. */
const FAILED_AS: Readonly<Record<string, LearnedCode>> = {
  ERR_LEARN_ROOM: "no_room",
  ERR_LEARN_COPY: "no_copy",
  ERR_LEARN_MODEL: "model_is_gone",
  ERR_PAUSED: "computer_busy",
  ERR_BUDGET_EXHAUSTED: "budget_is_out",
};

const failureCode = (code: string): LearnedCode => FAILED_AS[code] ?? "learning_failed";

/** Rules for two kinds of requests stand side by side, so the request is a part of what the rule says. */
function scopedClaim(lesson: Lesson, scope: string | null): Claim {
  const claim = claimOf(lesson);
  return scope === null ? claim : { ...claim, when: plain(scope) };
}

/** The request that began the work of a round. */
function requestOf(rounds: readonly Round[], round: Round): string {
  const before = rounds.slice(0, rounds.indexOf(round));
  const { verdict, request } = recognize({ said: round.said, before, undone: [] });
  return verdict === "correction" && request !== null ? request.said : round.said;
}

/** The newest lesson that fits the focus. */
function leadOf(
  rounds: readonly Round[],
  focus: string,
): { finding: Finding; round: Round } | null {
  const isLesson = read(focus).wishes.length > 0;
  for (let at = rounds.length - (isLesson ? 0 : 1); at > 0; at -= 1) {
    const round = rounds[at] as Round;
    const said = isLesson ? focus : round.said;
    const before = rounds.slice(0, at);
    const finding = recognize({ said, before, undone: [], isAsked: true });
    const { lesson, about } = finding;
    if (lesson === null || about === null) continue;
    // The words of the focus stand in no turn, so the turn that went wrong is the source.
    if (isLesson) return { finding, round: { ...about, said: focus } };
    if (speaksOf(focus, [round.said, finding.request?.said ?? ""])) return { finding, round };
  }
  return null;
}

/** An empty focus is about everything. */
function speaksOf(focus: string, texts: readonly string[]): boolean {
  const words = plain(focus).match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  if (words.length === 0) return true;
  const all = plain(texts.join("\n"));
  return words.some((word) => all.includes(word.slice(0, Math.max(4, word.length - 2))));
}
