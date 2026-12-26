/**
 * What the store has under the ID of a plugin, before anybody is asked about a new version of it (plan §12): nothing, a version that is in use,
 * or one that was put away. The version in use is read from the store and checked against its digest, never from the files that lie in the live
 * folder. One that does not read is said as such: taken for "there is none", a second version would be shown as a new plugin.
 */
import { join } from "node:path";
import type { OrganManifest } from "@harness/organ-sdk";
import { decode, type KernelClient, type MethodResults, parseStrict } from "@harness/protocol";
import { versionFiles } from "@harness/runtime";
import { whatReads } from "../history/changes.ts";
import { liveParts } from "../parts/in-use.ts";

type System = Pick<KernelClient, "call">;

export type Standing =
  | { readonly is: "new" }
  /** The store takes no version of it until it is back. What the owner has turned off comes back in another way than what went unused. */
  | { readonly is: "away"; readonly byOwner: boolean }
  | { readonly is: "damaged" }
  /** The name belongs to a part in use that is no plugin, for example a rule. */
  | { readonly is: "taken" }
  | { readonly is: "live"; readonly sha256: string; readonly manifest: OrganManifest };

const PAGE = 200;
/** A manifest is a small text: the kit reads no larger one either. */
const MOST_BYTES = 256 * 1024;

export async function standingOf(
  system: System,
  appHome: string,
  organ_id: string,
): Promise<Standing> {
  const away = await putAway(system, organ_id);
  if (away !== null) return { is: "away", ...away };
  const sha256 = (await liveParts(system)).get(organ_id);
  if (sha256 === undefined) return { is: "new" };
  const manifest = await whatReads(
    system.call("store.get_manifest", { artifact_id: organ_id, sha256 }),
  );
  if (manifest === null) return { is: "damaged" };
  if (!manifest.files.some(({ path }) => path === "organ.json")) return { is: "taken" };
  const files = await whatReads(versionFiles(join(appHome, "store", "artifacts"), manifest));
  const said = files?.get("organ.json");
  if (said === undefined) return { is: "damaged" };
  try {
    const value = parseStrict(said.toString("utf8"), MOST_BYTES);
    return { is: "live", sha256, manifest: decode("OrganManifest", value) };
  } catch {
    // intentionally ignored: the digest is right and the text is no manifest, so nobody knows what this version may do
    return { is: "damaged" };
  }
}

async function putAway(system: System, organ_id: string): Promise<{ byOwner: boolean } | null> {
  let cursor: string | null = null;
  do {
    const page: MethodResults["store.list_organs"] = await system.call("store.list_organs", {
      limit: PAGE,
      cursor,
    });
    if (page.items.includes(organ_id)) return { byOwner: page.disabled.includes(organ_id) };
    cursor = page.next_cursor;
  } while (cursor !== null);
  return null;
}

/** One right with one place that it is for. */
export interface Grant {
  readonly permission: string;
  readonly scope: string;
}

/** What is not the same in two versions of a plugin, as far as the gate asks for it. */
export interface Differs {
  readonly more: readonly Grant[];
  readonly gone: readonly Grant[];
  /** Its owner, its kind or its ring: then it is another plugin with the same name. */
  readonly others: readonly ("owner" | "kind" | "ring")[];
}

export function differs(old: OrganManifest, fresh: OrganManifest): Differs {
  const [had, has] = [grantsOf(old), grantsOf(fresh)];
  const without = (some: readonly Grant[], others: readonly Grant[]) =>
    some.filter(
      (one) => !others.some((o) => o.permission === one.permission && o.scope === one.scope),
    );
  return {
    more: without(has, had),
    gone: without(had, has),
    others: (["owner", "kind", "ring"] as const).filter((name) => old[name] !== fresh[name]),
  };
}

export const grantsOf = ({ permissions }: OrganManifest): readonly Grant[] =>
  permissions.flatMap(({ permission, scopes }) => scopes.map((scope) => ({ permission, scope })));
