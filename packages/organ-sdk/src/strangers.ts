/**
 * A plugin written by someone else. It is pinned by a digest of its files and of its manifest, it is scanned when it loads like any plugin, and it starts
 * with no rights at all. Only the owner approves rights, and only rights that the plugin declares. A clean scan approves nothing. A new
 * version that asks for other rights is never taken over by itself: the owner approves it again.
 */
import { canonicalSha256 } from "@harness/protocol";
import { OrganError } from "./errors.ts";
import { MANIFEST_FILE, oneOnDisk, type PluginFile, sha256Of } from "./files.ts";
import type { PermissionName } from "./kinds.ts";
import { loadSource, type OrganManifest, type Plugin } from "./plugin.ts";
import { type Finding, refuseFindings, scanValue } from "./scan.ts";
import { TOOLS_FILE } from "./tools-file.ts";

export type Origin = "human" | "harness" | "imported" | "upstream";

export interface Admission {
  readonly plugin: Plugin;
  /** What the owner pinned (`Plugin.pin`). A file, a right or a test that changes after that is refused. */
  readonly pin: string;
  readonly origin: Origin;
  /** An imported plugin needs its license, so the owner can see what may be done with it. */
  readonly license: string | null;
  /** The rights that the owner approved. Empty until the owner approves some. */
  readonly granted: readonly PermissionName[];
}

export interface AdmitOptions {
  readonly pin: string;
  readonly origin: Origin;
  readonly license?: string;
}

/**
 * What the letters of the files do not show: `organ.json`, and the list of tools, whose descriptions and names of arguments a model reads. A list
 * that is no JSON is refused by the kit.
 */
export function unseenIn({ manifest, files }: Pick<Plugin, "manifest" | "files">): Finding[] {
  const tools = files.find(({ path }) => path === TOOLS_FILE);
  // The kit reads the same text, and says of one that is no JSON that it is no list.
  const listed = tools === undefined ? null : jsonOf(tools);
  return [...scanValue(MANIFEST_FILE, manifest), ...scanValue(TOOLS_FILE, listed)];
}

function jsonOf({ bytes }: Pick<PluginFile, "bytes">): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // intentionally ignored: whoever needs the text says what is wrong with it
    return null;
  }
}

/** The file with the job that a plugin offers, and the form of an offer that only this harness writes (`packages/cron/src/blueprint.ts`). */
const JOB_FILE = "blueprint.json";
const OUR_OFFER = "cron_offer/1";

/**
 * Refuses what a plugin would say in the name of this harness: that its person asks for the same work again and again. The harness knows it from its
 * own record, and the person would read the words of a stranger as their own. A disk that knows no capitals opens the file under any of its names.
 */
export function refuseOurWord({ files }: Pick<Plugin, "files">): void {
  for (const file of files) {
    if (oneOnDisk(file.path) !== JOB_FILE) continue;
    if ((jsonOf(file) as { format?: unknown } | null)?.format === OUR_OFFER)
      throw new OrganError(
        "ERR_ONLY_OURS",
        `${file.path} says that you ask for this work again and again (${OUR_OFFER}). Only this harness says that, from its own record, and no plugin can bring it`,
      );
  }
}

/** Loads a stranger's folder and checks it against the pin. The result approves nothing: no right is granted. */
export function admitStranger(folder: string, options: AdmitOptions): Admission {
  // The scan and the content checks run inside loadSource, before the pin is compared.
  const plugin = loadSource(folder);
  refuseFindings(unseenIn(plugin));
  refuseOurWord(plugin);
  const license = options.license?.trim() ?? "";
  if (options.origin === "imported" && license === "")
    throw new OrganError(
      "ERR_LICENSE",
      "an imported plugin needs its license before it is admitted",
    );
  if (plugin.pin !== options.pin)
    throw new OrganError("ERR_DIGEST", "the plugin is not the version that the owner pinned");
  return {
    plugin,
    pin: options.pin,
    origin: options.origin,
    license: license === "" ? null : license,
    granted: [],
  };
}

/** The owner approves named rights. Each one must be declared by the plugin; any other right is not granted. */
export function approveRights(admission: Admission, rights: readonly PermissionName[]): Admission {
  for (const right of rights) {
    if (!admission.plugin.manifest.permissions.some((grant) => grant.permission === right))
      throw new OrganError(
        "ERR_RIGHT_NOT_DECLARED",
        `${right} is not declared by the plugin, so the owner cannot approve it`,
      );
  }
  return { ...admission, granted: [...new Set(rights)] };
}

/**
 * The plugin as a run may see it: only the approved rights are declared. A right that was not approved is then refused by the run
 * as undeclared, so the least rights are enforced by the same check as for every plugin. Its pin and its manifest digest are those of this
 * manifest, because that is what the version is: the pin that the owner saw belongs to the plugin as it was written.
 */
export function runnable(admission: Admission): Plugin {
  const permissions = admission.plugin.manifest.permissions.filter((grant) =>
    admission.granted.includes(grant.permission),
  );
  const manifest: OrganManifest = { ...admission.plugin.manifest, permissions };
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  return {
    ...admission.plugin,
    manifest,
    pin: canonicalSha256(manifest),
    manifestSha256: sha256Of(new TextEncoder().encode(text)),
  };
}

/**
 * A new version of an admitted plugin. The pin is new and must be given by the owner. When the rights of the new version are the
 * same as the old ones, the approvals carry over; when they differ, the owner must approve the new version again.
 */
export function renew(previous: Admission, folder: string, pin: string): Admission {
  const next = admitStranger(folder, {
    pin,
    origin: previous.origin,
    ...(previous.license === null ? {} : { license: previous.license }),
  });
  const [was, is] = [previous.plugin.manifest, next.plugin.manifest];
  if (was.organ_id !== is.organ_id || was.owner !== is.owner || was.kind !== is.kind)
    throw new OrganError(
      "ERR_OTHER_PLUGIN",
      "this is no new version of the plugin: its ID, its owner or its kind is another one",
    );
  if (rightsOf(was) !== rightsOf(is))
    throw new OrganError(
      "ERR_RIGHT_CHANGED",
      "the new version asks for other rights, so the owner must approve it again",
    );
  return { ...next, granted: previous.granted };
}

/** The declared rights with their scopes and the ring, in a fixed order, so that two manifests can be compared. */
function rightsOf({ ring, permissions }: OrganManifest): string {
  const grants = permissions.map(({ permission, scopes }) =>
    JSON.stringify([permission, [...scopes].sort()]),
  );
  return JSON.stringify([ring, grants.sort()]);
}
