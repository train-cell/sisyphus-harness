/** A run that the kernel has taken, and on which nobody works yet. */

import { readModels } from "../../src/models/settings.ts";
import { begin, type Job } from "../../src/work/begin.ts";
import { checksFor } from "../../src/work/checks.ts";
import { projectAt } from "../../src/work/project.ts";
import { chooseForRun } from "../../src/work/route.ts";
import type { Workshop } from "./workshop.ts";

/** What `run --detach` hands to the program in the background. Whoever does not start that program has a run whose program was killed before its first step. */
export async function given(shop: Workshop, runId: string, goal = "Πες κάτι"): Promise<Job> {
  const { system, home } = shop.at;
  const caps = { max_turns: 5 };
  const chosen = await chooseForRun({
    ...{ system, appHome: home, file: await readModels(home), root: shop.root },
    ...{ goal, changes: false, places: [], caps, preference: "balanced" },
    ...{ localOnly: false, wordBytes: 0, note: () => undefined },
    signal: new AbortController().signal,
  });
  const grant = await begin(system, {
    ...{ chosen, project: await projectAt(shop.root, shop.env), runId },
    ...{ goal, mode: "plan", scope: ["."], caps, hasServers: false },
    checks: checksFor("plan", [], null),
  });
  return { grant, model: chosen.model.name, after: null, hasServers: false, patienceMs: 0 };
}
