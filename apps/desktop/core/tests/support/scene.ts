/**
 * A home in which something happens (`core/tests/heard.rs`): a real kernel, a project and a recorded model. The first line on stdout names
 * the home and the project. Each word on stdin makes one thing happen, and it is said again when it has happened. The end of stdin is the
 * end of everything here, also when the test was killed.
 */
import { createInterface } from "node:readline";
import { bash, Workshop } from "../../../../../packages/cli/test/support/workshop.ts";
import { contractOf } from "../../../../../packages/runtime/test/support/contract.ts";
import { closeReplays } from "../../../../../packages/runtime/test/support/replay.ts";

const say = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

const shop = await Workshop.open();
try {
  await shop.scene([bash("touch 'μυστικό σχέδιο'")]);
  say({ home: shop.at.home, project: shop.root });
  let jobs = 0;
  for await (const word of createInterface({ input: process.stdin })) {
    if (word === "question") {
      const said = await shop.cli(["run", "--detach", "--json", "φτιάξε το μυστικό σχέδιο"]);
      if (said.exit !== 0) throw new Error(said.screen);
      await shop.questionCode();
    } else if (word === "job") await jobEnds(`job-${++jobs}`);
    else throw new Error(`nobody knows ${word}`);
    say({ done: word });
  }
} finally {
  await closeReplays();
  await shop.close();
}

/** A run that a scheduled job has begun, as the kernel keeps it, and its end. */
async function jobEnds(run_id: string): Promise<void> {
  const { system, owner } = shop.at;
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "tui", mode: "accept_edits", model_profile: "replay", project_id: "demo" },
  });
  const contract = contractOf({ run_id, session_id, goal: "στείλε το μυστικό σχέδιο" });
  await system.call("run.submit", { contract, origin_id: "cron_run" });
  await owner.call("run.cancel", { run_id, reason: "user_cancelled" });
}
