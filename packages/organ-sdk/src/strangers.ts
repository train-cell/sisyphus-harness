/**
 * A plugin written by someone else. It is pinned by its version digest, it is scanned when it loads like any plugin, and it starts
 * with no rights at all. Only the owner approves rights, and only rights that the plugin declares. A clean scan approves nothing. A new
 * version that asks for other rights is never taken over by itself: the owner approves it again.
 */
import { OrganError } from "./errors.ts";
import type { PermissionName } from "./kinds.ts";
import { loadSource, type OrganManifest, type Plugin } from "./plugin.ts";

export type Origin = "human" | "harness" | "imported" | "upstream";

export interface Admission {
  readonly plugin: Plugin;
  /** The version digest that the owner pinned. A file that changes after the pin is refused. */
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

/** Loads a stranger's folder and checks it against the pin. The result approves nothing: no right is granted. */
export function admitStranger(folder: string, options: AdmitOptions): Admission {
  // The scan and the content checks run inside loadSource, before the pin is compared.
  const plugin = loadSource(folder);
  const license = options.license?.trim() ?? "";
  if (options.origin === "imported" && license === "")
    throw new OrganError(
      "ERR_LICENSE",
      "an imported plugin needs its license before it is admitted",
    );
  if (plugin.digest !== options.pin)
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
 * as undeclared, so the least rights are enforced by the same check as for every plugin.
 */
export function runnable(admission: Admission): Plugin {
  const permissions = admission.plugin.manifest.permissions.filter((grant) =>
    admission.granted.includes(grant.permission),
  );
  const manifest: OrganManifest = { ...admission.plugin.manifest, permissions };
  return { ...admission.plugin, manifest };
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
  if (rightsOf(previous.plugin.manifest) !== rightsOf(next.plugin.manifest))
    throw new OrganError(
      "ERR_RIGHT_CHANGED",
      "the new version asks for other rights, so the owner must approve it again",
    );
  return { ...next, granted: previous.granted };
}

/** The declared rights with their scopes, in a fixed order, so that two manifests can be compared. */
function rightsOf(manifest: OrganManifest): string {
  return manifest.permissions
    .map((grant) => `${grant.permission}:${[...grant.scopes].sort().join(",")}`)
    .sort()
    .join("|");
}
