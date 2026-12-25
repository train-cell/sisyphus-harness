/**
 * `plugin add FOLDER --license TEXT [--rights a,b]` (plan §12, addition): a plugin written by somebody else comes into the store as a candidate.
 * It is checked with the kit first. Its rights are what the owner allows, and no more: the version in the store holds only those (its organ.json
 * is the runnable one), so its digest is the yes to these rights. A person at a terminal says yes, with the pin the look saw. Then the version is
 * staged and proposed to the gate (add-gate.ts). The command says it is NOT in use: the gate and the owner decide that.
 */
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  type Admission,
  admitStranger,
  approveRights,
  checkPlugin,
  kernelKindOf,
  loadSource,
  OrganError,
  type PermissionName,
  type Plugin,
  runnable,
} from "@harness/organ-sdk";
import { canonicalSha256 } from "@harness/protocol";
import { askYes } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { NotAvailable, PersonNeeded } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { kernelBinary } from "../kernel.ts";
import { liveParts } from "../parts/in-use.ts";
import { projectAt } from "../work/project.ts";
import { proposeAddition } from "./add-gate.ts";
import { addWords } from "./add-words.ts";
import { isFolder, removeIfEmpty, type StoredFile, writeTree } from "./try.ts";

export async function addFolder(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = addWords(languageOf(io.env));
  const folder = resolve(io.cwd, given.places[0] ?? "");
  const refuse = (code: string, text: string): ExitCode => {
    output.result({ refused: code, folder }, () => look.warn(text));
    return EXIT.invalidRequest;
  };
  const kitRefusal = (error: unknown): ExitCode => {
    if (!(error instanceof OrganError)) throw error;
    return refuse(error.code, words.refused(error.code, error.message));
  };
  if (!isFolder(folder)) return refuse("ERR_NO_FOLDER", words.noFolder(folder));
  if (lstatSync(folder).isSymbolicLink()) return refuse("ERR_LINK", words.link(folder));
  if (isInside(folder, kernel.appHome)) return refuse("ERR_IN_HOME", words.inHome(folder));
  const license = typeof given.options.license === "string" ? given.options.license.trim() : "";
  if (license === "") return refuse("ERR_LICENSE", words.licence);

  let plugin: Plugin;
  try {
    plugin = loadSource(folder);
  } catch (error) {
    return kitRefusal(error);
  }
  // The pin is what the look sees. The yes is given to this digest, and a folder that changes after it is refused.
  const pin = plugin.pin;
  const organ_id = plugin.manifest.organ_id;
  const declared = plugin.manifest.permissions.map(({ permission }) => permission);
  const asked = rightsAsked(given.options.rights, declared);
  let chosen: Admission;
  try {
    chosen = approveRights(admitStranger(folder, { pin, origin: "imported", license }), asked);
  } catch (error) {
    return kitRefusal(error);
  }
  // The kit checks the version that would be stored: its organ.json holds only the rights that are allowed.
  const version = runnable(chosen);
  // The kit gets the kernel that this command finds, not the one that the process environment names.
  const binary = kernelBinary(io.env);
  if (binary === null) {
    throw new NotAvailable(
      "the kernel is not there. In a checkout build it with: cargo build -p harness-kernel",
    );
  }
  const conformance = await checkWith(version, binary);
  if (!conformance.passed) {
    const failing = conformance.checks.filter((check) => !check.ok);
    output.result({ refused: "ERR_KIT", organ_id, failing }, () =>
      [
        look.warn(words.refused("ERR_KIT", `${organ_id} does not pass the kit`)),
        ...failing.map((check) => words.failing(check.id, check.detail)),
      ].join("\n"),
    );
    return EXIT.failedCheck;
  }

  const system = await kernel.system();
  const live = (await liveParts(system)).get(organ_id) ?? null;
  const before = livingRights(kernel.appHome, organ_id);
  const more = before !== null && asked.some((right) => !before.has(right));
  const found = await projectAt(io.cwd, io.env);
  output.note(words.shown({ manifest: plugin.manifest, pin, license, declared, asked, before }));
  if (more) output.note(words.moreRights(organ_id));
  if (!hasPerson(io)) throw new PersonNeeded(words.nobody);
  const yes = await askYes(
    io,
    before === null ? words.question : words.newVersion,
    words.unchanged,
  );
  if (!yes) {
    output.result({ added: false, organ_id }, () => look.quiet(words.notAdded));
    return EXIT.success;
  }

  // The yes is for the folder as it was looked at: if it has changed since, nothing is stored.
  let said: Admission;
  try {
    said = approveRights(admitStranger(folder, { pin, origin: "imported", license }), asked);
  } catch (error) {
    return kitRefusal(error);
  }
  const stored = storedVersion(runnable(said));
  const candidates = join(kernel.appHome, "candidates");
  const staged = join(candidates, organ_id);
  writeTree(staged, stored.files);
  try {
    await system.call("store.stage_candidate", { candidate: organ_id, manifest: stored.manifest });
  } finally {
    rmSync(staged, { recursive: true, force: true });
    removeIfEmpty(candidates);
  }

  const proposed = await proposeAddition(system, {
    artifact_id: organ_id,
    sha256: stored.manifest.sha256,
    live,
    pin,
    license,
    rights: asked,
    project: found.ref,
  });
  if (!proposed.passed) {
    output.result({ refused: "ERR_GATE", organ_id, reasons: proposed.reasons }, () =>
      [
        look.warn(words.rejected(organ_id)),
        ...proposed.reasons.map((reason) => `· ${reason}`),
      ].join("\n"),
    );
    return EXIT.failedCheck;
  }
  output.result({ added: true, organ_id, candidate: proposed.candidate_id, in_use: false }, () =>
    words.stored(organ_id),
  );
  return EXIT.success;
}

/** The rights that the owner asks for: the list given, or all that the plugin declares. */
function rightsAsked(given: unknown, declared: readonly PermissionName[]): PermissionName[] {
  if (typeof given !== "string") return [...declared];
  return given
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "") as PermissionName[];
}

/** The rights of the living version of this plugin, read from its organ.json in the store, or null when it has none. */
function livingRights(appHome: string, organ_id: string): Set<string> | null {
  try {
    const organ = JSON.parse(
      readFileSync(join(appHome, "store", "artifacts", organ_id, "live", "organ.json"), "utf8"),
    ) as {
      permissions?: { permission: string }[];
    };
    return new Set((organ.permissions ?? []).map(({ permission }) => permission));
  } catch {
    // intentionally ignored: a part with no living version, or one whose organ.json does not read, has no rights to compare
    return null;
  }
}

/** The files of the version as the store takes them: the content of the plugin, and its organ.json as it is now (the runnable one). */
function storedVersion(version: Plugin): { files: StoredFile[]; manifest: StoredManifest } {
  const organ = Buffer.from(`${JSON.stringify(version.manifest, null, 2)}\n`);
  const listed = [
    ...version.files.map(({ path, bytes }) => ({ path, bytes: Buffer.from(bytes) })),
    { path: "organ.json", bytes: organ },
  ];
  // Sorted by path, as the kernel sorts the list that its digest is taken over.
  const files = listed
    .map(({ path, bytes }) => ({
      path,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const entries = files.map(({ path, sha256, bytes }) => ({
    path,
    sha256,
    bytes: bytes.length,
    executable: false,
  }));
  const manifest: StoredManifest = {
    artifact_id: version.manifest.organ_id,
    kind: kernelKindOf(version),
    ring: version.manifest.ring,
    version: version.manifest.version,
    sha256: canonicalSha256(entries),
    origin: { kind: "imported", reference: "plugin add" },
    files: entries,
  };
  return { files, manifest };
}

interface StoredManifest {
  readonly artifact_id: string;
  readonly kind: ReturnType<typeof kernelKindOf>;
  readonly ring: Plugin["manifest"]["ring"];
  readonly version: Plugin["manifest"]["version"];
  readonly sha256: string;
  readonly origin: { readonly kind: "imported"; readonly reference: string };
  readonly files: { path: string; sha256: string; bytes: number; executable: boolean }[];
}

/** The kit's check of the version, in a scratch folder that is gone when it returns. */
async function checkWith(version: Plugin, binary: string) {
  // Short on purpose: the kit's kernel socket lives in this folder, and the system allows about 100 bytes for the whole path.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "add-")));
  return checkPlugin(version, { scratch, kernelBinary: binary }).finally(() =>
    rmSync(scratch, { recursive: true, force: true }),
  );
}

/** Whether the folder is the home of the program or lies inside it: a plugin of somebody else is added from outside. */
function isInside(folder: string, home: string): boolean {
  const place = relative(resolve(home), folder);
  return place === "" || (!place.startsWith("..") && !isAbsolute(place));
}
