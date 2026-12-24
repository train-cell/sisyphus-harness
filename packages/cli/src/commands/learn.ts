/**
 * `learn [focus]` and `learn yes ARTIFACT DIGEST` (plan §9.2, H12): a lesson from the words of the person. The learner proposes
 * it, and only the yes of the person makes it count from the next run on. `/learn` in the terminal interface is this command.
 */
import { BRAND, type KernelClient } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { findRun } from "../runs.ts";
import { type LearnPlace, learnedLines, learnerFor, runsOf } from "../work/learn.ts";
import { chooseModel } from "../work/provider.ts";

export const learn: Command = {
  name: "learn",
  places: ["FOCUS..."],
  options: {},
  summary: "keep a lesson from your last correction, or the one that you name",
  help: `FOCUS is optional. Without it the newest correction of the conversation is taken. With it, FOCUS is the lesson itself
("use pnpm, not npm"), or the words that say what the lesson is about ("installs").
A lesson is only proposed. It counts from the next run on once you say yes: ${BRAND.command} learn yes ARTIFACT DIGEST`,
  run: learnCommand,
};

export const learnYes: Command = {
  name: "learn yes",
  places: ["ARTIFACT", "DIGEST"],
  options: {},
  summary: "say yes to a lesson that waits, so that it counts from the next run on",
  help: `ARTIFACT and DIGEST are the two words that the proposal of the lesson prints.
Nothing counts before this yes, and it is refused when the store has no promotion in this build.`,
  run: yesCommand,
};

async function learnCommand({ given, output, kernel, io }: Invocation): Promise<ExitCode> {
  if (!kernel.hasHome) throw new UsageError("there is no conversation yet");
  const system = await kernel.system();
  const run = await system.call("run.get", { run_id: await findRun(system, "last") });
  const place = await placeOf(kernel.appHome, run);
  const learner = await learnerFor(system, place);
  const learned = await learner.learn(
    { runs: await runsOf(system, run.session_id) },
    given.places.join(" "),
    io.interrupted,
  );
  output.result(learned, () => learnedLines(learned).join("\n"));
  return learned.code === "learning_failed" ? EXIT.failedCheck : EXIT.success;
}

async function yesCommand({ given, output, kernel, look }: Invocation): Promise<ExitCode> {
  const [artifact_id = "", sha256 = ""] = given.places;
  const owner = await kernel.owner();
  // The store refuses every promotion until the gate of M4.4 is in this build. Nothing here makes a lesson live on its own.
  await owner.call("store.approve_and_promote", { artifact_id, sha256 });
  if (!(await isLive(owner, artifact_id, sha256))) {
    throw new UsageError(`${artifact_id} is not at ${sha256}. Nothing counts yet`);
  }
  output.result({ artifact_id, sha256, live: true }, () =>
    look.good(`✓ ${artifact_id} counts from the next run on`),
  );
  return EXIT.success;
}

/** Whether the live pointer of the artifact is this version. Reads every page of the artifacts. */
async function isLive(owner: KernelClient, artifact_id: string, sha256: string): Promise<boolean> {
  let cursor: string | undefined;
  do {
    const page = await owner.call("store.list_artifacts", cursor === undefined ? {} : { cursor });
    const found = page.items.find((item) => item.artifact_id === artifact_id);
    if (found !== undefined) return found.current_sha256 === sha256;
    cursor = page.next_cursor ?? undefined;
  } while (cursor !== undefined);
  return false;
}

/** The project of the run and the model that the command line has chosen. */
async function placeOf(
  appHome: string,
  run: {
    readonly contract: { readonly project: { readonly project_id: string; readonly root: string } };
  },
): Promise<LearnPlace> {
  const model = chooseModel(await readModels(appHome), undefined);
  return {
    appHome,
    project: {
      project_id: run.contract.project.project_id,
      root: run.contract.project.root,
    },
    model: { model_id: model.info.id, provider_id: model.provider.id },
  };
}
