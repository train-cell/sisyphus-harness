/**
 * A home in which the harness has met its limits: one model was really measured by its exercises, three changes of it were refused one after
 * the other, a fourth one because the model has no level any more, and two lessons of the person are in use, one of them after the state that was kept as good.
 */
import { ruleId } from "../../../../packages/cli/src/parts/rules.ts";
import { Changes, RULE, ruleOf } from "../../../../packages/cli/test/support/changes.ts";
import { Exams } from "../../../../packages/cli/test/support/exams.ts";
import { weak } from "../../../../packages/cli/test/support/student.ts";
import type { Workshop } from "../../../../packages/cli/test/support/workshop.ts";
import { Stage, type Web } from "./stage.ts";

/** One whole measurement is some forty real runs in a real kernel. */
export const MEASURED_MS = 1_200_000;
const [PROVIDER, MODEL] = ["here", "weak:1b"];
export const GOOD = "Γράφε σύντομα.";
export const LATER = "Γράφε πιο σύντομα.";

export class Limits {
  readonly shop: Workshop;
  readonly changes: Changes;
  readonly web: Web;
  readonly #exams: Exams;
  readonly #stage: Stage;

  private constructor(exams: Exams, stage: Stage, changes: Changes, web: Web) {
    this.shop = exams.shop;
    this.changes = changes;
    this.web = web;
    this.#exams = exams;
    this.#stage = stage;
  }

  static async open(seed: string): Promise<Limits> {
    const exams = await Exams.open(seed, { keepsSecrets: true });
    await exams.play(weak, MODEL);
    const said = await exams.bench(["--json"]);
    if (said.exit !== 0) throw new Error(said.screen);
    const { receipt } = said.json() as {
      receipt: { model: { version: string; quantization: string | null } };
    };
    const { version, quantization } = receipt.model;
    const author = { provider_id: PROVIDER, model_id: MODEL, version, quantization };

    const { owner } = exams.shop.at;
    const changes = await Changes.in(exams.shop);
    await changes.taught("lesson-good", RULE, ruleOf(GOOD));
    const { live_sha256 } = await owner.call("store.last_good", {});
    await owner.call("store.keep_good", { live_sha256 });
    await changes.taught("lesson-later", RULE, ruleOf(GOOD, LATER));
    const written = (id: string, part: string) =>
      changes.propose(id, ruleId(part), ruleOf(`Ιδέα για ${part}`), undefined, undefined, [author]);
    // Proposed while the model still had its level, and judged after three others of it have failed.
    await written("ch-late", "late");
    for (const number of [1, 2, 3]) {
      await written(`ch-bad${number}`, `bad-${number}`);
      await changes.decide(`ch-bad${number}`, "reject");
    }
    await changes.decide("ch-late", "reject", "owner", [NOT_ALLOWED]);
    const stage = Stage.in(exams.shop);
    return new Limits(exams, stage, changes, await stage.web());
  }

  async status(id: string): Promise<string> {
    return (await this.changes.story(id)).status;
  }

  async close(): Promise<void> {
    await this.#exams.endOfTest();
    await this.#stage.close();
  }
}

/** As the gate writes it about a model that has lost its level since it wrote the change (`decide.py`). */
const NOT_ALLOWED: NonNullable<Parameters<Changes["decide"]>[3]>[number] = {
  ...{ check: "authors", state: "failed", code: "REJECT_ABILITY_LEVEL" },
  ...{ text: `${MODEL} has level 0 now`, value: 0, needed: 1 },
};
