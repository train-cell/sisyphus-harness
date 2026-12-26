/**
 * `plugin try FOLDER GOAL` (plan §12, point 6): the kit checks a folder; the folder goes into the store as a candidate, and nobody proposes
 * it; and a conversation of origin `test` has its tools. That conversation counts nothing as use, and passes no gate. No model is asked when
 * the conversation would have nothing of the plugin: it costs the person money, and it would say nothing about the plugin.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  admitStranger,
  approveRights,
  loadSource,
  OrganError,
  type Plugin,
  runnable,
} from "@harness/organ-sdk";
import type { KernelClient } from "@harness/protocol";
import type { Invocation } from "../command.ts";
import { runTested } from "../commands/run.ts";
import { NotAvailable } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { TOOLPACKS_FLAG } from "../parts/toolpacks.ts";
import { everySignInALine } from "../show/signs.ts";
import { storedFlags } from "../work/flags.ts";
import { addWords, rightLines } from "./add-words.ts";
import { tryWords } from "./try-words.ts";
import {
  checkWithKit,
  isFolder,
  isKeptName,
  removeIfEmpty,
  rightsAsked,
  stage,
  storedVersion,
  writeTree,
} from "./version.ts";

const GOAL = "Try what this plugin does.";

export async function tryFolder(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = tryWords(languageOf(io.env));
  const [typed = "", ...rest] = given.places;
  const folder = resolve(io.cwd, typed);
  const goal = rest.join(" ").trim() || GOAL;

  if (!isFolder(folder)) {
    output.result({ refused: "ERR_NO_FOLDER", folder }, () =>
      look.warn(words.noFolder(everySignInALine(folder))),
    );
    return EXIT.invalidRequest;
  }

  let [plugin, tells]: [Plugin | null, string[]] = [null, []];
  const adding = addWords(languageOf(io.env));
  try {
    const { pin, manifest } = loadSource(folder);
    if (isKeptName(manifest.organ_id)) {
      const text = adding.ours(manifest.organ_id);
      output.result({ refused: "ERR_PART_NAME", folder }, () => look.warn(text));
      return EXIT.invalidRequest;
    }
    const allowed = rightsAsked(given.options.rights, manifest);
    // As `plugin add` would store it: the kit checks, and the conversation has, only what the owner allows.
    plugin = runnable(approveRights(admitStranger(folder, { pin, origin: "human" }), allowed));
    tells = rightLines(adding, manifest, allowed);
  } catch (error) {
    if (!(error instanceof OrganError)) throw error;
    const { code, message } = error;
    output.result({ refused: code }, () => look.warn(`${code}: ${everySignInALine(message)}`));
    return EXIT.invalidRequest;
  }
  const { organ_id: artifact_id, kind } = plugin.manifest;
  const hasTools = kind === "toolpack";
  if (hasTools && !(await areGiven(await kernel.system()))) throw new NotAvailable(words.toolsOff);

  const conformance = await checkWithKit(invocation, plugin);
  if (!conformance.passed) {
    const failing = conformance.checks.filter((check) => !check.ok);
    output.result({ passed: false, organ_id: artifact_id, failing }, () =>
      [
        look.warn(words.refused(artifact_id)),
        ...failing.map((check) => words.failing(check.id, everySignInALine(check.detail))),
      ].join("\n"),
    );
    return EXIT.failedCheck;
  }

  if (!hasTools) {
    output.result({ passed: true, organ_id: artifact_id, tried: false }, () =>
      words.noTools(artifact_id),
    );
    return EXIT.success;
  }

  // The same bytes as `plugin add` gives the store, and the store keeps the first word about where a version comes from: a folder.
  const version = storedVersion(plugin, { kind: "imported", reference: "plugin try" });
  await stage(await kernel.system(), kernel.appHome, version);
  output.note(look.quiet(`· ${words.staged(artifact_id)}\n${words.rights}\n${tells.join("\n")}`));

  // The run sees the folder's parts only, in the same layout as a trial: the version of the candidate, and nothing else of the store.
  const tries = join(kernel.appHome, "try");
  const parts = join(tries, randomUUID());
  writeTree(join(parts, artifact_id), version.files);
  try {
    return await runTested(invocation, parts, goal);
  } finally {
    rmSync(parts, { recursive: true, force: true });
    removeIfEmpty(tries);
  }
}

/** Whether the tools of plugins are switched on, for every model or for one. */
const areGiven = async (system: KernelClient): Promise<boolean> =>
  (await storedFlags(system)).some(
    ({ flag_id, value }) =>
      flag_id === TOOLPACKS_FLAG.flag_id && value.kind === "switch" && value.value,
  );
