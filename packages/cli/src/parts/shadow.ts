/**
 * What a new version would have chosen in a run that works with the old one (plan §10.1 step 8). It is worked out beside the run from what is
 * known anyway: no model is asked a second time, and nothing that the run does depends on it. Only codes and numbers are written down.
 */
import type { Room } from "@harness/context";
import type { ContractTypes, KernelClient, ServedVersion, ShadowChoice } from "@harness/protocol";
import type { Files } from "@harness/runtime";
import type { PartShelf } from "./in-use.ts";
import {
  type Count,
  choose,
  type Learned,
  linesOf,
  type Policy,
  policyId,
  policyIn,
  ruleId,
} from "./rules.ts";
import { setOf, switchesId, switchesIn, withSwitches } from "./switches.ts";

type FeatureFlag = ContractTypes["FeatureFlag"];

/** What the kernel understands as "this version could not choose". */
const NO_CHOICE = "error";

interface Watched {
  readonly version: ServedVersion;
  /** Null when its files cannot be read. */
  readonly files: Files | null;
  readonly choices: ShadowChoice[];
}

export interface ShadowsGiven {
  readonly system: Pick<KernelClient, "call">;
  readonly runId: string;
  readonly projectId: string;
  readonly modelId: string;
  /** The switches as they are stored, and as they count in this run. */
  readonly flags: {
    readonly stored: readonly FeatureFlag[];
    readonly now: readonly FeatureFlag[];
  };
}

/** The changes that are only watched and have something to choose in this run. */
export class Shadows {
  readonly #given: ShadowsGiven;
  readonly #watched: readonly Watched[];
  #shortening: { readonly of: Watched; readonly policy: Policy; decided: boolean } | null = null;

  static async open(shelf: PartShelf, given: ShadowsGiven): Promise<Shadows> {
    const watched: Watched[] = [];
    for (const version of shelf.watched) {
      // intentionally ignored: that it cannot be read is what the note says about it
      const files = await shelf.readWatched(version).catch(() => null);
      watched.push({ version, files, choices: [] });
    }
    return new Shadows(given, watched);
  }

  private constructor(given: ShadowsGiven, watched: readonly Watched[]) {
    this.#given = given;
    this.#watched = watched;
  }

  /** Which lines would stand in the prompt, which switches would be on, and when the conversation would be shortened. `policy` is the one of the run. */
  async see(learned: Learned, policy: Policy, count: Count): Promise<void> {
    const { modelId, projectId, flags } = this.#given;
    for (const one of this.#watched) {
      const { artifact_id } = one.version;
      if (artifact_id === switchesId(modelId))
        await this.#try(one, "flags", async (files) => {
          const then = withSwitches(flags.stored, modelId, switchesIn(files));
          return [setOf(flags.now, modelId), setOf(then, modelId)];
        });
      const isPolicy = artifact_id === policyId(modelId);
      if (!isPolicy && artifact_id !== ruleId(modelId) && !artifact_id.startsWith("rule.learned-"))
        continue;
      await this.#try(one, isPolicy ? "context.rules" : "prompt.rules", async (files) => {
        const own = isPolicy ? policyIn(files) : policy;
        if (isPolicy) this.#shortening = { of: one, policy: own, decided: false };
        const others = learned.rules.filter(({ id }) => id !== artifact_id);
        const lines = isPolicy ? [] : linesOf(artifact_id, files, projectId);
        const rules = isPolicy
          ? learned.rules
          : [...others, { id: artifact_id, lines }].sort(byPlace);
        const [now, then] = [
          await choose(learned.rules, policy.procedural_allowance_tokens, count),
          await choose(rules, own.procedural_allowance_tokens, count),
        ];
        return [linesText(now.rules), linesText(then.rules)];
      });
    }
  }

  /** Before each request. The first moment at which one of the two would shorten the conversation decides: afterwards it is another one. */
  look(room: Room, policy: Policy): void {
    const shortening = this.#shortening;
    if (shortening === null || shortening.decided) return;
    const [old, own] = [room.shouldCompact(policy), room.shouldCompact(shortening.policy)];
    if (!old && !own) return;
    shortening.decided = true;
    shortening.of.choices.push({
      what: "context.shorten",
      old_choice: old ? "now" : "later",
      new_choice: own ? "now" : "later",
    });
  }

  /** Which skill the new version of a skill would have brought. `choose` asks with that version in the place of the one in use. */
  async seeSkills(
    chosen: string | null,
    chooseWith: (versions: Readonly<Record<string, string>>) => Promise<string | null>,
  ): Promise<void> {
    for (const one of this.#watched) {
      const { artifact_id, sha256 } = one.version;
      if (!artifact_id.startsWith("skill.")) continue;
      await this.#try(one, "skill", async () => [
        chosen ?? "none",
        (await chooseWith({ [artifact_id]: sha256 ?? "" })) ?? "none",
      ]);
    }
  }

  /** Writes down what was seen. A change that nobody watches any more needs no note. */
  async close(): Promise<void> {
    const shortening = this.#shortening;
    if (shortening !== null && !shortening.decided)
      shortening.of.choices.push({ what: "context.shorten", old_choice: "not", new_choice: "not" });
    for (const { version, choices } of this.#watched) {
      if (choices.length === 0) continue;
      const { candidate_id } = version;
      const note = { candidate_id, run_id: this.#given.runId, choices };
      // intentionally ignored: the change may have gone on or have been taken back meanwhile, and the work of the run is done either way
      await this.#given.system.call("promotion.note_shadow", note).catch(() => undefined);
    }
  }

  async #try(
    one: Watched,
    what: string,
    choices: (files: Files) => Promise<[string, string]>,
  ): Promise<void> {
    try {
      if (one.files === null) throw new Error("its files cannot be read");
      const [old_choice, new_choice] = await choices(one.files);
      one.choices.push({ what, old_choice, new_choice });
    } catch {
      // The kernel counts it as an error of the new version.
      one.choices.push({ what, old_choice: "none", new_choice: NO_CHOICE });
    }
  }
}

/** Lessons before the lines for a model, as `learnedFor` reads them. */
const byPlace = (a: { id: string }, b: { id: string }): number =>
  placeOf(a.id) < placeOf(b.id) ? -1 : 1;
const placeOf = (id: string): string => `${id.startsWith("rule.learned-") ? 0 : 1} ${id}`;

const linesText = (rules: readonly { readonly lines: readonly string[] }[]): string =>
  `lines.${rules.reduce((sum, { lines }) => sum + lines.length, 0)}`;
