/** `rollback ARTIFACT`: brings an earlier version of something the harness has learned back (plan H12). A change by hand is never lost. */
import { randomUUID } from "node:crypto";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { fit } from "../show/look.ts";

type Manifest = ContractTypes["ArtifactManifest"];

const UNCHANGED = "nothing was changed";
const SHORTEST = 6;
/** More steps back than anybody looks through. The chain of a store that was changed by hand could have a ring. */
const MOST_STEPS = 1_000;
/** What the store says of a version whose description it cannot give any more. */
const LOST = new Set(["ERR_ARTIFACT_CORRUPT", "ERR_NOT_FOUND"]);

export const rollback: Command = {
  name: "rollback",
  places: ["ARTIFACT"],
  options: { to: { type: "string" }, yes: { type: "boolean", short: "y" } },
  summary: "bring back an earlier version of a skill, a hook or a rule",
  help: `ARTIFACT is its ID.
  --to VERSION    the beginning of the digest of that version (the one before the live one)
  -y, --yes       do not ask again. Needed where there is no terminal
What somebody has changed by hand is not written over.`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const owner = await kernel.owner();
  const artifact_id = given.places[0] ?? "";
  const live = await liveVersion(owner, artifact_id);
  const target = await versionOf(owner, live, textOf(given, "to"));
  const line = `${artifact_id} (${live.kind.replaceAll("_", " ")}): ${nameOf(live)} → ${nameOf(target)}`;
  output.note(fit(line, look.width));
  if (given.options.yes !== true) {
    if (!hasPerson(io))
      throw new PersonNeeded("nobody can be asked here. Look at the line above and add --yes");
    if (!(await askYes(io, "Bring this version back?", UNCHANGED)))
      throw new PersonNeeded(UNCHANGED);
  }
  const receipt = await owner.call("store.rollback", {
    artifact_id,
    sha256: target.sha256,
    command_id: randomUUID(),
  });
  const isBack = receipt.outcome === "rolled_back";
  output.result(receipt, () =>
    isBack
      ? look.good(`✓ ${artifact_id} is at ${nameOf(target)} again`)
      : look.bad(
          `✗ somebody has changed ${artifact_id} by hand. Nothing was written over. Look at the change first`,
        ),
  );
  return isBack ? EXIT.success : EXIT.reconcile;
}

const nameOf = ({ version, sha256 }: Manifest): string => `${version} (${sha256.slice(0, 12)})`;

async function liveVersion(owner: KernelClient, artifact_id: string): Promise<Manifest> {
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listed>> = await listed(owner, cursor);
    const found = page.items.find((item) => item.artifact_id === artifact_id);
    if (found !== undefined) {
      if (found.current_sha256 === null)
        throw new UsageError(`${artifact_id} was never live, so there is nothing to go back from`);
      return owner.call("store.get_manifest", { artifact_id, sha256: found.current_sha256 });
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  throw new UsageError(`there is no artifact "${artifact_id}"`);
}

const listed = (owner: KernelClient, cursor: string | null) =>
  owner.call("store.list_artifacts", cursor === null ? {} : { cursor });

/** The version before the live one, or the one that the person names, along the chain of versions. */
async function versionOf(
  owner: KernelClient,
  live: Manifest,
  wanted: string | undefined,
): Promise<Manifest> {
  if (wanted !== undefined && !/^[0-9a-f]{6,64}$/.test(wanted))
    throw new UsageError(`--to takes at least ${SHORTEST} signs of a digest (0-9, a-f)`);
  const { artifact_id } = live;
  let at = live;
  let found: Manifest | undefined;
  for (let step = 0; step < MOST_STEPS; step += 1) {
    const { previous_sha256: sha256 } = at;
    if (sha256 === undefined || sha256 === null) break;
    const isMeant = wanted === undefined || sha256.startsWith(wanted);
    // The same version can stand in the chain twice. Another one that begins alike is a second meaning.
    if (isMeant && found !== undefined && found.sha256 !== sha256)
      throw new UsageError(
        `"${wanted}" is the beginning of two versions of ${artifact_id}. Type more of it`,
      );
    try {
      at = await owner.call("store.get_manifest", { artifact_id, sha256 });
    } catch (error) {
      // Nobody can look behind an older version that is damaged or gone. The one that was found is whole.
      if (found !== undefined && LOST.has(codeOf(error))) return found;
      throw error;
    }
    if (wanted === undefined || sha256 === wanted) return at;
    if (isMeant) found = at;
  }
  if (found !== undefined) return found;
  throw new UsageError(
    wanted === undefined
      ? `${artifact_id} has no version before ${nameOf(live)}`
      : `${artifact_id} has no earlier version ${wanted}`,
  );
}
