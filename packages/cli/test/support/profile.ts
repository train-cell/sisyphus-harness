/** The owner's own profile of the played model. Without one it counts as a model that nobody has measured, and gets the careful settings. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CAREFUL } from "@harness/router";
import type { Workshop } from "./workshop.ts";

type Settings = typeof CAREFUL;

/** Says that the model of the last run was measured and works well with these settings, too. One at another address is another model. */
export async function measured(shop: Workshop, settings: Partial<Settings>): Promise<void> {
  const [last] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  if (last === undefined) throw new Error("no run has named its model yet");
  const { events } = await shop.at.system.call("run.events", { run_id: last.run_id, limit: 1 });
  const { model_version } = (events[0]?.payload ?? {}) as { model_version?: string };
  if (model_version === undefined) throw new Error("the run has not begun with a model");
  const profile = {
    ...{ profile_id: "mine", model_id: "replay-model", model_version },
    ...{ settings: { ...CAREFUL, ...settings }, status: "verified" },
    updated_at: "2026-12-23T10:00:00Z",
  };
  const folder = join(shop.at.home, "profiles");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "a.json"), JSON.stringify(profile));
}
