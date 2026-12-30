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

/** Where a version came from that `plugin get` has brought. */
export interface From {
  readonly address: string;
  readonly commit: string;
}

/** A version that is in use. */
export interface Live {
  readonly is: "live";
  readonly sha256: string;
  readonly manifest: OrganManifest;
  /** The pin that the person has seen when they said yes to it. Null for a part that came in another way. */
  readonly pin: string | null;
  /** Null when it came from a folder, or in another way. */
  readonly from: From | null;
  /** The licence that was named then. */
  readonly license: string | null;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export type Standing =
  | { readonly is: "new" }
  /** The store takes no version of it until it is back. What the owner has turned off comes back in another way than what went unused. */
  | { readonly is: "away"; readonly byOwner: boolean }
  | { readonly is: "damaged" }
  /** The name belongs to a part in use that is no plugin, for example a rule. */
  | { readonly is: "taken" }
  | Live;

/** What is in the archive, and by whose word, and what is in use, each by its name. */
export interface InTheStore {
  readonly away: ReadonlyMap<string, { readonly byOwner: boolean }>;
  readonly live: ReadonlyMap<string, string>;
}

const PAGE = 200;
/** A manifest is a small text: the kit reads no larger one either. */
const MOST_BYTES = 256 * 1024;

/** What `plugin add` and `plugin get` write down about where a version comes from. An address has no blank in it (`fetch.ts`). */
export const referenceOf = (pin: string, from: From | null = null): string =>
  from === null
    ? `plugin add, pin ${pin}`
    : `plugin get ${from.address} at ${from.commit}, pin ${pin}`;
const SEEN =
  /^plugin (?:add|get (?<address>\S{1,300}) at (?<commit>[0-9a-f]{40,64})), pin (?<pin>[0-9a-f]{64})$/;

export const standingOf = async (
  system: System,
  appHome: string,
  organ_id: string,
): Promise<Standing> => standingIn(await inTheStore(system), system, appHome, organ_id);

export async function standingIn(
  store: InTheStore,
  system: System,
  appHome: string,
  organ_id: string,
): Promise<Standing> {
  const away = store.away.get(organ_id);
  if (away !== undefined) return { is: "away", ...away };
  const sha256 = store.live.get(organ_id);
  if (sha256 === undefined) return { is: "new" };
  const manifest = await whatReads(
    system.call("store.get_manifest", { artifact_id: organ_id, sha256 }),
  );
  if (manifest === null) return { is: "damaged" };
  if (!manifest.files.some(({ path }) => path === "organ.json")) return { is: "taken" };
  const files = await whatReads(versionFiles(join(appHome, "store", "artifacts"), manifest));
  const said = files?.get("organ.json");
  if (said === undefined || files == null) return { is: "damaged" };
  try {
    const written = parseStrict(said.toString("utf8"), MOST_BYTES) as object;
    // The list of the store counts, as the kit makes it new from the folder: a pack that was grown before 2026-12-30 says that it has no file.
    const value = { ...written, files: manifest.files.filter(({ path }) => path !== "organ.json") };
    const { kind, reference, license = null } = manifest.origin;
    const {
      pin = null,
      address,
      commit,
    } = (kind === "imported" && SEEN.exec(reference)?.groups) || {};
    const from = address === undefined || commit === undefined ? null : { address, commit };
    return {
      ...{ is: "live", sha256, manifest: decode("OrganManifest", value) },
      ...{ pin, from, license, files },
    };
  } catch {
    // intentionally ignored: the digest is right and the text is no manifest, so nobody knows what this version may do
    return { is: "damaged" };
  }
}

export async function inTheStore(system: System): Promise<InTheStore> {
  const away = new Map<string, { byOwner: boolean }>();
  let cursor: string | null = null;
  do {
    const page: MethodResults["store.list_organs"] = await system.call("store.list_organs", {
      limit: PAGE,
      cursor,
    });
    for (const id of page.items) away.set(id, { byOwner: page.disabled.includes(id) });
    cursor = page.next_cursor;
  } while (cursor !== null);
  return { away, live: await liveParts(system) };
}
