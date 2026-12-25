/**
 * `plugin try FOLDER GOAL` (plan §12, point 6): the kit checks a folder; the folder goes into the store as a candidate, and nobody proposes
 * it; and a conversation of origin `test` has its tools. That conversation counts nothing as use, and passes no gate.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPlugin, kernelKindOf, loadSource, OrganError } from "@harness/organ-sdk";
import { canonicalSha256 } from "@harness/protocol";
import type { Invocation } from "../command.ts";
import { runTested } from "../commands/run.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { pluginWords } from "./words.ts";

const GOAL = "Try what this plugin does.";
/** The files of a version of a plugin, as the store takes them: each with its digest and its size, none of them executable. */
interface StoredFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export async function tryFolder(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = pluginWords(languageOf(io.env));
  const [typed = "", ...rest] = given.places;
  const folder = resolve(io.cwd, typed);
  const goal = rest.join(" ").trim() || GOAL;

  let plugin: ReturnType<typeof loadSource>;
  try {
    plugin = loadSource(folder);
  } catch (error) {
    if (!(error instanceof OrganError)) throw error;
    output.result({ refused: error.code }, () => look.warn(`${error.code}: ${error.message}`));
    return EXIT.invalidRequest;
  }
  const artifact_id = plugin.manifest.organ_id;

  // The kit checks the folder on its own kernel, in a scratch folder that is gone when it returns.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "try-")));
  const conformance = await checkPlugin(plugin, { scratch }).finally(() =>
    rmSync(scratch, { recursive: true, force: true }),
  );
  if (!conformance.passed) {
    const failing = conformance.checks.filter((check) => !check.ok);
    output.result({ passed: false, organ_id: artifact_id, failing }, () =>
      [
        look.warn(words.refused(artifact_id)),
        ...failing.map((check) => words.failing(check.id, check.detail)),
      ].join("\n"),
    );
    return EXIT.failedCheck;
  }

  // The version as the store takes it: the files of the plugin and its manifest, whose digest is the one that the run is given.
  const files = storedFilesOf(folder, plugin.files);
  const manifest = {
    artifact_id,
    kind: kernelKindOf(plugin),
    ring: plugin.manifest.ring,
    version: plugin.manifest.version,
    sha256: canonicalSha256(
      files.map(({ path, bytes, sha256 }) => ({
        path,
        sha256,
        bytes: bytes.length,
        executable: false,
      })),
    ),
    origin: { kind: "human" as const, reference: "plugin try" },
    files: files.map(({ path, bytes, sha256 }) => ({
      path,
      sha256,
      bytes: bytes.length,
      executable: false,
    })),
  };
  const system = await kernel.system();
  const staged = join(kernel.appHome, "candidates", artifact_id);
  writeTree(staged, files);
  try {
    await system.call("store.stage_candidate", { candidate: artifact_id, manifest });
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
  output.note(look.quiet(`· ${words.staged(artifact_id)}`));

  // The run sees the folder's parts only, in the same layout as a trial: the version of the candidate, and nothing else of the store.
  const parts = join(kernel.appHome, "try", randomUUID());
  writeTree(join(parts, artifact_id), files);
  try {
    return await runTested(invocation, parts, goal);
  } finally {
    rmSync(parts, { recursive: true, force: true });
  }
}

/** The files of the folder, as the version of the store has them: the plugin's content, and its manifest, which the kernel reads too. */
function storedFilesOf(
  folder: string,
  content: ReadonlyArray<{ path: string; bytes: Uint8Array }>,
): StoredFile[] {
  const listed = [
    ...content.map(({ path, bytes }) => ({ path, bytes })),
    { path: "organ.json", bytes: readFileSync(join(folder, "organ.json")) },
  ];
  return listed
    .map(({ path, bytes }) => ({
      path,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

function writeTree(root: string, files: readonly StoredFile[]): void {
  rmSync(root, { recursive: true, force: true });
  for (const { path, bytes } of files) {
    const target = join(root, path);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, bytes, { mode: 0o644 });
  }
}
