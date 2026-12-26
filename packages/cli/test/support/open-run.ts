/** A run that the owner began, once its first tool call has started: the run is open, and a call of it is in flight. */
import type { Workshop } from "./workshop.ts";

export async function startedRunId(shop: Workshop): Promise<string> {
  let seen = "no run";
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    if (run !== undefined) {
      const { events } = await shop.at.system.call("run.events", {
        run_id: run.run_id,
        after_seq: 0,
        limit: 500,
      });
      const types = events.map(({ event_type }: { event_type: string }) => event_type);
      seen = `run ${run.run_id}: ${types.join(", ")}`;
      if (types.includes("tool_start")) return run.run_id;
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(`the first tool call of the run did not start (${seen})`);
}
