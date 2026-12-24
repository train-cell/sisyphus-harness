/**
 * `learn`, `learn FOCUS...`, `learn on|off` and `learn yes ARTIFACT DIGEST` (plan §9.2, H12): a lesson from the words of the person.
 * The learner proposes it, and only the yes of the person makes it count from the next run on. `/learn` in the terminal interface is this
 * command.
 */
import { randomUUID } from "node:crypto";
import { BRAND, type KernelClient } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { setFlagsAll } from "../history/status.ts";
import { readModels } from "../models/settings.ts";
import { findRun } from "../runs.ts";
import { EVERY_MODEL, isOn, LEARNING_FLAGS, storedFlags } from "../work/flags.ts";
import { type LearnPlace, learnedLines, learnerFor, NOT_TRIED, runsOf } from "../work/learn.ts";
import { chooseModel } from "../work/provider.ts";
import type { Trial } from "../work/room.ts";

export const learn: Command = {
  name: "learn",
  places: ["FOCUS..."],
  options: {},
  summary: "say whether learning is on, or keep a lesson from your last correction",
  help: `Without FOCUS it says whether learning is on: ${BRAND.command} learn on, or off with ${BRAND.command} learn off.
With FOCUS, the lesson is taken from the last correction of the conversation. FOCUS is the lesson itself
("use pnpm, not npm"), or the words that say what the lesson is about ("installs").
A lesson is only proposed. It counts from the next run on once you say yes: ${BRAND.command} learn yes ARTIFACT DIGEST`,
  async run(invocation) {
    if (invocation.given.places.length === 0) return statusCommand(invocation);
    return learnCommand(invocation);
  },
};

export const learnOn: Command = {
  name: "learn on",
  places: [],
  options: {},
  summary: "let the harness learn from your words; each lesson still waits for your yes",
  help: `It sets the two learning flags for every model, and lets the harness make new parts (the kill switch of new parts).
Lessons still wait for your yes. Changes of parts that are in use are not switched by this: ${BRAND.command} evolve on does that.`,
  async run(invocation) {
    return switchCommand(invocation, true);
  },
};

export const learnOff: Command = {
  name: "learn off",
  places: [],
  options: {},
  summary: "stop learning from your words",
  help: `It clears the two learning flags and takes the new parts off. What you have said yes to stays, and undo takes it back.
The other kill switch, for changes of parts that are in use, is left as it is.`,
  async run(invocation) {
    return switchCommand(invocation, false);
  },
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

/** Whether learning is on: both learning flags for every model, and the kill switch for new parts. */
async function statusOf(system: KernelClient) {
  const [rows, switches] = await Promise.all([
    storedFlags(system),
    system.call("guards.killswitch_status", {}),
  ]);
  const flags = LEARNING_FLAGS.map(({ flag_id }) => ({
    flag_id,
    on: isOn(flag_id, EVERY_MODEL, rows),
  }));
  const new_parts = switches.growth_enabled;
  return { on: new_parts && flags.every(({ on }) => on), new_parts, flags };
}

async function statusCommand({ output, kernel, look }: Invocation): Promise<ExitCode> {
  const status = await statusOf(await kernel.system());
  output.result(status, () => statusLines(status, look).join("\n"));
  return EXIT.success;
}

async function switchCommand({ output, kernel, look }: Invocation, on: boolean): Promise<ExitCode> {
  const owner = await kernel.owner();
  // Both flags go on before the kill switch, and the kill switch goes off before them: a cut-off command leaves nothing half on.
  if (on) await setFlagsAll(owner, LEARNING_FLAGS, true);
  await owner.call("guards.set_killswitch", { command_id: randomUUID(), growth_enabled: on });
  if (!on) await setFlagsAll(owner, LEARNING_FLAGS, false);
  const status = await statusOf(owner);
  output.result(status, () => statusLines(status, look).join("\n"));
  return EXIT.success;
}

function statusLines(
  { on, new_parts, flags }: Awaited<ReturnType<typeof statusOf>>,
  look: Invocation["look"],
): string[] {
  const word = (isOn: boolean) => (isOn ? "on " : "off");
  return [
    on
      ? look.good("learning is on")
      : `learning is off. Turn it on with: ${BRAND.command} learn on`,
    ...flags.map(({ flag_id, on: isOn }) => `  ${word(isOn)}  ${flag_id}`),
    `  ${word(new_parts)}  new parts (the kill switch of the kernel)`,
  ];
}

async function learnCommand({ given, output, kernel, io, look }: Invocation): Promise<ExitCode> {
  if (!kernel.hasHome) throw new UsageError("there is no conversation yet");
  const system = await kernel.system();
  const run = await system.call("run.get", { run_id: await findRun(system, "last") });
  const trial = { env: io.env, look, note: (text: string) => output.note(look.quiet(`· ${text}`)) };
  const place = await placeOf(kernel.appHome, run, trial);
  const learner = await learnerFor(system, place);
  const learned = await learner.learn(
    { runs: await runsOf(system, run.session_id) },
    given.places.join(" "),
    io.interrupted,
  );
  output.result(learned, () => learnedLines(learned).join("\n"));
  return NOT_TRIED.has(learned.code) ? EXIT.failedCheck : EXIT.success;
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
  trial: Trial,
): Promise<LearnPlace> {
  const model = chooseModel(await readModels(appHome), undefined);
  return {
    appHome,
    project: {
      project_id: run.contract.project.project_id,
      root: run.contract.project.root,
    },
    model: { model_id: model.info.id, provider_id: model.provider.id },
    trial,
  };
}
