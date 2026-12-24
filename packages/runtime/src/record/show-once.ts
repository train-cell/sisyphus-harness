/**
 * "Show me once" (plan §9.2): a person shows a workflow, sees and edits the list of its steps, and says yes to exactly these
 * words. Then the skill goes on probation and the events are removed. Until then nothing is stored but the events, and they
 * have no protected field and no typed text in them.
 */
import { randomUUID } from "node:crypto";
import { canonicalSha256 } from "@harness/protocol";
import { type Clock, systemClock } from "../clock.ts";
import { codeOf, RuntimeError } from "../errors.ts";
import { type Draft, draftOf, type Studied, studied } from "./draft.ts";
import { type Gap, gapsOf } from "./edit.ts";
import type { RecordingHeader } from "./events.ts";
import type { SkillFinder, SkillRules } from "./memory.ts";
import { PHRASES } from "./phrases.ts";
import { artifactIdOf, type Candidate, type Probation } from "./probation.ts";
import { type BlockList, Sieve, sieved } from "./protect.ts";
import type { Recorder, RecordingOrder } from "./recorder.ts";
import type { Recordings } from "./recordings.ts";
import { skillText } from "./skill-text.ts";

export interface ShowOnceDeps {
  readonly recordings: Recordings;
  readonly probation: Probation;
  readonly rules: SkillRules;
  /** Null when nobody can look for skills that are there already. The answers then say so. */
  readonly finder: SkillFinder | null;
  /** What the person never wants recorded, beside what never is. */
  readonly block?: BlockList;
  readonly clock?: Clock;
}

export interface Recorded {
  readonly recording_id: string;
  readonly ended: "by_person" | "cut";
  /** The code of what cut it off, when somebody knows. */
  readonly why: string | null;
}

/** A draft as the person sees it. */
export interface Look {
  readonly draft: Draft;
  /** What is missing. As long as something is, there is no text and nothing to say yes to. */
  readonly gaps: readonly (Gap | "like")[];
  readonly text: string | null;
  /** Names the draft and its text with every word in them. A yes gives it back. */
  readonly sha256: string | null;
  readonly faults: readonly string[];
  /** The kinds of private things, with the step in which each of them is. Null: not in a step. */
  readonly private: readonly { readonly step: string | null; readonly kinds: readonly string[] }[];
  /** Skills for something like this, by their ID. Null when nobody has looked. */
  readonly like: readonly string[] | null;
}

export type Review =
  | ({ readonly kind: "draft" } & Look)
  /** Nothing connects these groups of steps. The person says which ones belong together. */
  | {
      readonly kind: "mixed";
      readonly question: string;
      readonly parts: readonly {
        readonly number: number;
        readonly apps: readonly string[];
        readonly steps: readonly string[];
      }[];
    };

export interface Approval {
  readonly draft: Draft;
  /** The `sha256` of the look that the person said yes to. */
  readonly seen: string;
}

export class ShowOnce {
  readonly #deps: ShowOnceDeps;
  readonly #clock: Clock;
  #deciding: Promise<unknown> = Promise.resolve();

  constructor(deps: ShowOnceDeps) {
    this.#deps = deps;
    this.#clock = deps.clock ?? systemClock;
  }

  /** Records until the person stops it. What was recorded before something broke is kept. */
  async record(order: RecordingOrder, from: Recorder, signal: AbortSignal): Promise<Recorded> {
    const { recordings, block } = this.#deps;
    const { title, inputs } = order;
    const header: RecordingHeader = {
      record: 1,
      recording_id: `rec-${randomUUID()}`,
      started_at: new Date(this.#clock.now()).toISOString(),
      title,
      language: order.language ?? (/\p{Script=Greek}/u.test(title ?? "") ? "el" : "en"),
      inputs,
    };
    const { recording_id } = header;
    const sieve = new Sieve(inputs, block);
    const file = await recordings.begin(header);
    let count = 0;
    let hasEnd = false;
    let why: string | null = null;
    try {
      for await (const event of from.record(order, signal)) {
        for (const kept of sieve.take(event)) {
          await file.add(kept);
          count++;
        }
        hasEnd = event.type === "end";
        if (hasEnd) break;
      }
    } catch (error) {
      if (count === 0) {
        await file.close();
        await recordings.remove(recording_id);
        throw error;
      }
      why = signal.aborted ? "ERR_RECORD_STOPPED" : codeOf(error, "ERR_RECORDER_FAILED");
    }
    await file.close();
    return { recording_id, ended: hasEnd ? "by_person" : "cut", why };
  }

  /**
   * The draft of a recording. `parts` are the groups of steps that belong together, when there is more than one. A recording
   * that teaches nothing is removed at once, and nothing is written.
   */
  async review(recordingId: string, parts?: readonly number[]): Promise<Review> {
    const from = await this.#study(recordingId);
    if (from.isEmpty) await this.#deps.recordings.remove(recordingId);
    if (from.parts.length < 2 || parts !== undefined) {
      return { kind: "draft", ...(await this.look(draftOf(from, parts ?? "all"))) };
    }
    const { ask } = PHRASES[from.recording.header.language];
    return {
      kind: "mixed",
      question: ask.mixed(from.parts.length),
      parts: from.parts.map(({ number, apps }) => ({
        number,
        apps,
        steps: draftOf(from, [number]).steps.map((step) => step.text),
      })),
    };
  }

  /** The draft after an edit: its text, what is missing in it and what is wrong with it. */
  async look(draft: Draft): Promise<Look> {
    const { rules } = this.#deps;
    const like = await this.#like(draft);
    const missing = gapsOf(draft);
    const { steps, questions } = draft;
    const text =
      missing.length === 0 ? await this.#deps.probation.whole(draft, skillText(draft)) : null;
    const others = [draft.title, draft.result, draft.check, ...questions.map((one) => one.text)];
    const pieces = [...steps.map((step) => step.text), ...others.map((one) => one ?? "")];
    const looked = text === null ? { faults: [], private: [] } : await rules.look(text, pieces);
    const isOpen = like !== null && like.length > 0;
    return {
      draft,
      gaps: isOpen ? [...missing, "like"] : missing,
      text,
      sha256: text === null || isOpen ? null : digestOf(draft, text),
      faults: looked.faults,
      private: looked.private.flatMap((kinds, index) =>
        kinds.length === 0 ? [] : [{ step: steps[index]?.id ?? null, kinds }],
      ),
      like,
    };
  }

  /**
   * The yes of the person to one draft, or to several of a recording with several workflows. Every one of them is looked at
   * before the first one is stored. The events are removed when all of them are.
   */
  accept(recordingId: string, approvals: readonly Approval[]): Promise<Candidate[]> {
    return this.#inTurn(async () => {
      const drafts = approvals.map((approval) => approval.draft);
      if (drafts.length === 0 || drafts.some((draft) => draft.recording_id !== recordingId)) {
        throw new RuntimeError("ERR_RECORD_OTHER", "this is no draft of this recording");
      }
      const ready: { draft: Draft; text: string }[] = [];
      for (const { draft, seen } of approvals) {
        const { gaps, faults, text, private: found } = await this.look(draft);
        if (text === null || gaps.length > 0) {
          throw new RuntimeError("ERR_RECORD_UNFINISHED", `still open: ${gaps.join(", ")}`);
        }
        if (seen !== digestOf(draft, text)) {
          throw new RuntimeError("ERR_RECORD_NOT_SEEN", "the person has seen another text");
        }
        const wrong = [
          ...faults,
          ...(found.length === 0 ? [] : ["it has something private in it"]),
        ];
        if (wrong.length > 0) throw new RuntimeError("ERR_RECORD_FAULTY", wrong.join("; "));
        ready.push({ draft, text });
      }
      if (new Set(drafts.map(artifactIdOf)).size < drafts.length) {
        throw new RuntimeError("ERR_RECORD_SAME_NAME", "two of the skills have the same title");
      }
      const stored: Candidate[] = [];
      for (const { draft, text } of ready) {
        stored.push(await this.#deps.probation.stage(draft, text, skillText(draft)));
      }
      await this.#deps.recordings.remove(recordingId);
      return stored;
    });
  }

  /** The no of the person. Nothing of the recording is left. */
  refuse(recordingId: string): Promise<void> {
    return this.#inTurn(() => this.#deps.recordings.remove(recordingId));
  }

  async #study(recordingId: string): Promise<Studied> {
    const { header, events, isWhole } = await this.#deps.recordings.read(recordingId);
    // The file is not believed: somebody else may have written it, or an older program with a shorter list.
    return studied({ header, events: sieved(events, header.inputs, this.#deps.block), isWhole });
  }

  /** Skills that answer to the same words and about which the person has not decided. */
  async #like(draft: Draft): Promise<string[] | null> {
    const { finder } = this.#deps;
    if (finder === null) return null;
    if (draft.title === null) return [];
    const known = new Set([artifactIdOf(draft), ...draft.beside]);
    const found = new Set<string>();
    for (const phrase of new Set([draft.title, ...draft.triggers])) {
      for (const skill of await finder.find(phrase)) if (!known.has(skill)) found.add(skill);
    }
    return [...found];
  }

  /** One decision after the other, so that two callers never write the same candidate at once. */
  #inTurn<T>(act: () => Promise<T>): Promise<T> {
    const turn = this.#deciding.then(act, act);
    this.#deciding = turn.catch(() => undefined); // intentionally ignored: the caller of this turn has the error
    return turn;
  }
}

const digestOf = (draft: Draft, text: string): string => canonicalSha256({ draft, text });
