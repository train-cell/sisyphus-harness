/**
 * The trial of a tool pack that a person brings (plan §12, addition, §10.3): whether one can show that it helps, what it may use at most, and the way
 * of the pack to the gate with all of that set aside. The engine says it and does it (`python/harness_evolve/grow/brought.py`), so nothing about a
 * trial is worked out here. The proof itself is for the night, or for `evolve prove`.
 */
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import type { Invocation } from "../command.ts";
import { namesIn } from "../daemon/night-hands.ts";
import { NIGHT_DOLLARS, nightDollars } from "../daemon/night-settings.ts";
import { Interrupted, NotAvailable, Refused } from "../errors.ts";
import type { Language } from "../history/language.ts";
import { setFlagsAll } from "../history/status.ts";
import { isLoopback, readModels } from "../models/settings.ts";
import { TOOLPACKS_FLAG } from "../parts/toolpacks.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import {
  EVERY_MODEL,
  type FeatureFlag,
  isOn,
  KNOWN_FLAGS,
  type KnownFlag,
  storedFlags,
} from "../work/flags.ts";
import { chooseModel } from "../work/provider.ts";
import type { Proposed } from "./add-gate.ts";
import type { FixedCase } from "./fixed.ts";
import { removeIfEmpty, type StoredVersion, writeTree } from "./version.ts";

/** What the engine says before anybody is asked. */
export interface TrialLook {
  /** Its own accepted cases that can be a task, and how many a trial needs. */
  readonly examples: number;
  readonly needed: number;
  readonly can_be_tried: boolean;
  /** The most that the whole trial may take. */
  readonly attempts: number;
  readonly tokens: number;
  readonly usd: number;
  readonly days: number;
}

/** Whom a trial asks: the model that the person works with. */
export interface Asked {
  readonly name: string;
  readonly model_id: string;
  readonly provider_id: string;
  /** The most that a million of its tokens cost. Null: nobody has said it, so nothing begins. */
  readonly usd_per_mtok: number | null;
  /** What the night may spend on such a model. A free one needs none of it. */
  readonly night_dollars: number;
}

export interface Brought {
  readonly version: StoredVersion;
  readonly asked: Asked | null;
  readonly case_id: string;
  readonly language: Language;
  readonly weakness: string;
  readonly change: string;
  /** The version in use in whose place it comes, with what it puts right. */
  readonly live?: string;
  readonly fixed?: readonly FixedCase[];
}

/** What has to be on before a conversation has the tools of a plugin: the tools of packs, and the shelf on which the model finds them. */
const NEEDED: ReadonlySet<string> = new Set([TOOLPACKS_FLAG.flag_id, "tools.deferral"]);

/** Those of them that are off for the model that is asked. The attempts of a trial work with the switches of the person. */
export function offFor(asked: Asked | null, rows: readonly FeatureFlag[]): readonly KnownFlag[] {
  const model = asked?.model_id ?? EVERY_MODEL;
  return KNOWN_FLAGS.filter(({ flag_id }) => NEEDED.has(flag_id) && !isOn(flag_id, model, rows));
}

/** Switches them on for every model, as the person has just allowed. A model whose own row says off gets that row changed too. */
export async function switchOn(
  owner: KernelClient,
  asked: Asked | null,
  flags: readonly KnownFlag[],
): Promise<void> {
  await setFlagsAll(owner, flags, true);
  if (asked === null) return;
  const still = offFor(asked, await storedFlags(owner));
  if (still.length > 0) await setFlagsAll(owner, still, true, asked.model_id);
}

/** The model that a trial asks: the one that the person works with, as the night has it. Null: none is set up. */
export async function askedIn(
  appHome: string,
  rows: readonly FeatureFlag[],
): Promise<Asked | null> {
  const file = await readModels(appHome);
  const [name] = namesIn(file);
  if (name === undefined) return null;
  const { provider, info } = chooseModel(file, name);
  const price = provider.models.find(({ id }) => id === info.id)?.price ?? null;
  const isHere = isLoopback(new URL(provider.base_url));
  const most =
    price === null
      ? null
      : Math.max(price.input_per_mtok, price.cached_input_per_mtok, price.output_per_mtok);
  const row = rows.find(
    ({ flag_id, model_id }) => flag_id === NIGHT_DOLLARS.flag_id && model_id === EVERY_MODEL,
  );
  return {
    ...{ name, model_id: info.id, provider_id: provider.id },
    usd_per_mtok: most ?? (isHere ? 0 : null),
    night_dollars: nightDollars(row?.value),
  };
}

type Around = Pick<Invocation, "io" | "kernel">;

export const lookAtTrial = (around: Around, brought: Brought): Promise<TrialLook> =>
  engineSays<TrialLook>(around, brought, "--look");

/** Into the store, before the gate and through the kit, with the money of its whole trial. The same call after a stop goes on where it was. */
export async function bring(around: Around, brought: Brought): Promise<Proposed> {
  type Said = Omit<Proposed, "candidate_id"> & { readonly candidate_id: string | null };
  const said = await engineSays<Said>(around, brought);
  // Without a proposal nobody has looked at the plugin yet, so nothing is wrong with it.
  return { ...said, candidate_id: said.candidate_id ?? "", later: said.candidate_id === null };
}

async function engineSays<T>(
  { io, kernel }: Around,
  { version, asked, ...said }: Brought,
  ...words: string[]
): Promise<T> {
  await kernel.system();
  const candidates = join(kernel.appHome, "candidates");
  const candidate = `plugin-${randomUUID()}`;
  const [folder, what] = [join(candidates, candidate), join(candidates, `${candidate}.json`)];
  try {
    writeTree(folder, version.files);
    const told = {
      ...{ candidate, manifest: version.manifest, ...said },
      ...{ provider_id: asked?.provider_id ?? null, usd_per_mtok: asked?.usd_per_mtok ?? 0 },
    };
    writeFileSync(what, JSON.stringify(told), { mode: 0o600 });
    const args = ["-m", "harness_evolve.grow", "add", "--app-home", kernel.appHome, "--what", what];
    const { code, out, err } = await askPython({ args: [...args, ...words], io });
    if (io.interrupted.aborted) throw new Interrupted("stopped");
    if (code === 0) return JSON.parse(out) as T;
    const refused = refusalIn("grow", err);
    if (refused !== null) throw new Refused(refused.code, refused.words);
    throw new NotAvailable(`the engine broke off: ${err.trim().split("\n").at(-1) ?? code}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    rmSync(what, { force: true });
    removeIfEmpty(candidates);
  }
}
