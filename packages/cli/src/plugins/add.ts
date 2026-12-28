/**
 * `plugin add FOLDER --license TEXT [--rights a,b]` (plan §12, addition): a plugin written by somebody else comes into the store as a candidate.
 * `plugin add PLACE NAME` takes it from a place with an index (hub.ts) and goes the same way: there is no second one into the store.
 * Its rights are what the owner allows, and no more: the version in the store holds only those (its organ.json is the runnable one), so its
 * digest is the yes to these rights. What the gate would refuse anyway is said before anybody is asked, the kit checks the version that would be
 * stored, and a person at a terminal says yes, with the pin the look saw. Then it is proposed to the gate (add-gate.ts). The command says that it
 * is NOT in use: the gate and the owner decide that.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  admitStranger,
  approveRights,
  loadSource,
  OrganError,
  type OrganManifest,
  type PermissionName,
  type Plugin,
  runnable,
} from "@harness/organ-sdk";
import {
  compared,
  concernsOf,
  type Differs,
  differs,
  INDEX_FILE,
  newsOf,
  openPlace,
} from "@harness/organ-sdk/hub";
import type { KernelClient } from "@harness/protocol";
import { askYes } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded, Refused } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { shortChange } from "../history/about.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { wrapped } from "../show/look.ts";
import { everySignInALine } from "../show/signs.ts";
import { candidateOf, openChange, proposeAddition } from "./add-gate.ts";
import { type AddWords, addWords, grantText, shownText } from "./add-words.ts";
import { changedText } from "./changed-text.ts";
import { getWords } from "./get-words.ts";
import { chosenIn, namesLike, whyNoPlace } from "./hub.ts";
import { concernText, hubWords, numberLines } from "./hub-words.ts";
import { withoutOrders } from "./repeat.ts";
import {
  type From,
  inTheStore,
  type Live,
  referenceOf,
  type Standing,
  standingIn,
} from "./standing.ts";
import { takeText, textIn } from "./texts.ts";
import {
  checkWithKit,
  isKeptName,
  rightsAsked,
  type StoredVersion,
  storedVersion,
} from "./version.ts";
import { whatChanged } from "./what-changed.ts";

/** As the manifest of the store takes it: an SPDX expression (`ArtifactOrigin`). */
const LICENSE = /^[A-Za-z0-9.+() -]{1,128}$/;

/** What is to be added, and from where. */
export interface Wish {
  /** As the person has written it. */
  readonly typed: string;
  readonly folder: string;
  /** Which plugin of a place with an index. */
  readonly name: string | undefined;
  /** Null: from a folder of the person. */
  readonly from: From | null;
  /** The folder is there also afterwards, so the person can try the plugin out of it. */
  readonly isKept: boolean;
  /** `plugin update NAME`: only this plugin, with the rights that it has, and with what is different above the question. */
  readonly update?: { readonly id: string; readonly live: Live };
}

export async function addFolder(invocation: Invocation): Promise<ExitCode> {
  const { given, io } = invocation;
  const [typed = "", said] = given.places;
  const folder = resolve(io.cwd, typed);
  const name = said?.normalize("NFC");
  return addFrom(invocation, { typed, folder, name, from: null, isKept: true });
}

export async function addFrom(
  invocation: Invocation,
  { typed, folder: place, name, from, isKept, update }: Wish,
): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const [words, hub] = [addWords(languageOf(io.env)), hubWords(languageOf(io.env))];
  const got = getWords(languageOf(io.env));
  let folder = place;
  const refuse = (code: string, text: string): ExitCode => {
    // A folder of a fetch is gone when somebody reads this.
    const where = from === null ? { folder } : from;
    output.result({ refused: code, ...where }, () => look.warn(text));
    return EXIT.invalidRequest;
  };
  const no = await whyNoPlace(hub, words, typed, place, kernel.appHome);
  if (no !== null) return refuse(no.code, no.text);
  // As in `plugin look`: with an index it is a place, also when an organ.json lies beside it. The look has not shown that one.
  if (name === undefined && existsSync(join(place, INDEX_FILE)))
    return refuse("ERR_NO_NAME", hub.needsName);
  let license = typeof given.options.license === "string" ? given.options.license.trim() : "";
  // An update of a place without an index stays with the licence that the person has named for it.
  if (license === "" && update !== undefined && name === undefined)
    license = update.live.license ?? "";
  // An index names one, and the person sees it above the question. Without an index only the person can.
  if (!LICENSE.test(license) && !(license === "" && name !== undefined))
    return refuse("ERR_LICENSE", words.licence);

  /** The version as the store would take it. The pin is what the look sees: a folder that is another one by then is refused. */
  const admit = (pin: string, rights: readonly PermissionName[]) => {
    const said = approveRights(admitStranger(folder, { pin, origin: "imported", license }), rights);
    const reference = referenceOf(pin, from);
    const version = runnable(said);
    return { version, stored: storedVersion(version, { kind: "imported", reference, license }) };
  };
  const system = await kernel.system();
  try {
    const store = await inTheStore(system);
    if (name !== undefined) {
      // A skill or a profile of a model is no plugin. It never comes into the store, and has its own way (texts.ts).
      const known = namesLike([], store);
      const text = await textIn(openPlace(place), name, known, kernel.appHome);
      if (text !== null) return await takeText(invocation, place, text, known);
    }
    const chosen = name === undefined ? null : chosenIn(hub, place, name, store);
    folder = chosen?.folder ?? place;
    license ||= chosen?.listed.license ?? "";
    // What the look has read. If the folder is another one by now, the pin says so.
    const plugin = chosen?.plugin ?? loadSource(folder);
    const { manifest, pin } = plugin;
    if (isKeptName(manifest.organ_id))
      return refuse("ERR_PART_NAME", words.ours(manifest.organ_id));
    if (update !== undefined && manifest.organ_id !== update.id)
      return refuse("ERR_OTHER_PLUGIN", got.otherName(manifest.organ_id, update.id));
    const allowed =
      update !== undefined && given.options.rights === undefined
        ? rightsKept(update.live.manifest, manifest)
        : rightsAsked(given.options.rights, manifest);
    const { version, stored } = admit(pin, allowed);
    const standing = await standingIn(store, system, kernel.appHome, manifest.organ_id);
    const changed =
      update === undefined ? null : whatChanged(update.live, { manifest, files: filesOf(plugin) });
    const refusal = whyNot(words, standing, stored, version);
    if (refusal !== null) {
      if (changed !== null && refusal.code !== "ERR_SAME_VERSION")
        output.note(changedText(got, words, changed, [], look.width));
      return refuse(refusal.code, refusal.text);
    }
    const open = await openChange(system, manifest.organ_id);
    // A command that was killed is gone on with. A change that is on its way already has nothing left that this command does.
    if (open !== null && (open.candidate_id !== candidateOf(stored) || !open.isBeforeTheGate))
      return refuse(
        "ERR_CANDIDATE_OPEN",
        words.open(manifest.organ_id, shortChange(open.candidate_id)),
      );
    const live = standing.is === "live" ? standing : null;
    await mustBeOn(system, words, live === null);

    const known = namesLike([{ id: manifest.organ_id }], store);
    const concerns = concernsOf(plugin, { known, license });
    const conformance = await checkWithKit(invocation, version);
    const numbers = numberLines(hub, compared(chosen?.listed.evidence ?? null, conformance));
    if (!conformance.passed) {
      const failing = conformance.checks.filter((check) => !check.ok);
      const facts = { refused: "ERR_KIT", organ_id: manifest.organ_id, failing };
      output.result(withoutOrders(facts), () =>
        [
          look.warn(words.refused("ERR_KIT", `${manifest.organ_id} does not pass the kit`)),
          ...failing.map((check) => words.failing(check.id, everySignInALine(check.detail))),
          ...(chosen === null ? [] : numbers),
        ].join("\n"),
      );
      return EXIT.failedCheck;
    }

    const step = live === null ? null : newsOf(live, { manifest, pin }).step;
    const asksMore = [...new Set(manifest.permissions.map(({ permission }) => permission))].filter(
      (one) => !allowed.includes(one),
    );
    output.note(
      [
        ...(changed === null ? [] : [changedText(got, words, changed, asksMore, look.width), ""]),
        shownText(words, {
          ...{ manifest, pin, license, allowed, from },
          ...{ live: live?.manifest ?? null, width: look.width },
        }),
        // A newer version is what everybody expects here. Any other one is told, because the person decides about that too.
        ...(live === null || step === null || step === "newer"
          ? []
          : [look.warn(`! ${hub.news(step, live.manifest.version)}`)]),
        ...numbers,
        ...concernText(hub, concerns, look.width),
        ...(update === undefined ? [] : [wrapped(got.wayBack(manifest.organ_id), look.width)]),
      ].join("\n"),
    );
    if (!hasPerson(io)) throw new PersonNeeded(words.nobody);
    const question = live === null ? words.question : words.newVersion;
    if (!(await askYes(io, question, words.unchanged))) throw new PersonNeeded(words.unchanged);

    const { organ_id } = manifest;
    const proposed = await proposeAddition(system, kernel.appHome, {
      // The yes is for the folder as it was looked at: if it has changed since, nothing is stored.
      ...{ version: admit(pin, allowed).stored, live: live?.sha256 ?? null },
      ...{ pin, license, rights: allowed, from },
    });
    if (!proposed.passed) {
      const { code, reasons } = proposed;
      // The kernel begins no trial while the computer is busy. The gate has not looked at the plugin, so nothing is wrong with it.
      if (code === "ERR_PAUSED") throw new Refused(code, words.later);
      output.result({ refused: code ?? "ERR_GATE", organ_id, reasons }, () =>
        [
          look.warn(words.rejected(organ_id)),
          ...reasons.map((reason) => `· ${everySignInALine(reason)}`),
          ...(code === "ERR_MORE_RIGHTS" ? [words.wayOut(organ_id)] : []),
        ].join("\n"),
      );
      return EXIT.failedCheck;
    }
    const { candidate_id } = proposed;
    const told = { added: true, organ_id, candidate: candidate_id, in_use: false, concerns };
    const more = { ...(from === null ? {} : { from }), ...(changed === null ? {} : { changed }) };
    output.result(from === null ? told : { ...told, ...withoutOrders(more) }, () =>
      words.stored(organ_id, shortChange(candidate_id), given.options.rights, isKept ? null : from),
    );
    return EXIT.success;
  } catch (error) {
    if (!(error instanceof OrganError)) throw error;
    return refuse(error.code, words.refused(error.code, everySignInALine(error.message)));
  }
}

/** An update gives no right that the version in use does not have. The names come in the order of the new one. */
const rightsKept = (was: OrganManifest, is: OrganManifest): PermissionName[] => {
  const had = new Set(was.permissions.map(({ permission }) => permission));
  return rightsAsked(undefined, is).filter((name) => had.has(name));
};

const filesOf = ({ files }: Plugin): ReadonlyMap<string, Uint8Array> =>
  new Map(files.map(({ path, bytes }) => [path, bytes]));

/** What the store and the gate would refuse after a yes. A question whose yes changes nothing is none, so it is said before. */
function whyNot(
  words: AddWords,
  standing: Standing,
  { manifest: { artifact_id, sha256 } }: StoredVersion,
  version: Plugin,
): { readonly code: string; readonly text: string } | null {
  switch (standing.is) {
    case "new":
      return null;
    case "away":
      return { code: "ERR_ARCHIVED", text: words.away(artifact_id, standing.byOwner) };
    case "damaged":
      return { code: "ERR_ARTIFACT_CORRUPT", text: words.damaged(artifact_id) };
    case "taken":
      return { code: "ERR_OTHER_PLUGIN", text: words.taken(artifact_id) };
    case "live": {
      if (standing.sha256 === sha256)
        return { code: "ERR_SAME_VERSION", text: words.same(artifact_id) };
      const fresh = version.manifest;
      const found = differs(standing.manifest, fresh);
      const isOther = found.others.length > 0;
      const others = otherFiles(standing.files, filesOf(version));
      if (!isOther && found.more.length === 0 && found.gone.length === 0)
        return others.length === 0
          ? null
          : { code: "ERR_MORE_RIGHTS", text: words.otherFiles(artifact_id, others.join(", ")) };
      return {
        code: isOther ? "ERR_OTHER_PLUGIN" : "ERR_MORE_RIGHTS",
        text: otherText(words, standing.manifest, fresh, found),
      };
    }
  }
}

/** The gate takes a new version only with the same tools and the same cases for its tests (`rights.rs` in the store of the kernel). */
const SAME_FILES = ["tools.json", "cases.json"];
const otherFiles = (
  was: ReadonlyMap<string, Uint8Array>,
  is: ReadonlyMap<string, Uint8Array>,
): string[] =>
  SAME_FILES.filter(
    (path) => !Buffer.from(was.get(path) ?? []).equals(is.get(path) ?? new Uint8Array()),
  );

function otherText(
  words: AddWords,
  old: OrganManifest,
  fresh: OrganManifest,
  { more, gone, others }: Differs,
): string {
  // Fewer rights are enough only when nothing else is in the way.
  const kept = [...new Set(old.permissions.map(({ permission }) => permission))];
  const canBeFewer =
    others.length === 0 &&
    gone.length === 0 &&
    more.every(({ permission }) => !kept.includes(permission as PermissionName));
  return [
    words.otherRights(old.organ_id),
    ...others.map((what) => `  ${words.other(what, old[what], fresh[what])}`),
    ...more.map((one) => `  ${words.more(grantText(words, one))}`),
    ...gone.map((one) => `  ${words.gone(grantText(words, one))}`),
    words.wayOut(old.organ_id),
    ...(canBeFewer ? [words.fewer(kept.join(","))] : []),
  ].join("\n");
}

/** The kernel lets no trial begin while the owner has this kind of change switched off. */
async function mustBeOn(
  system: Pick<KernelClient, "call">,
  words: AddWords,
  isNew: boolean,
): Promise<void> {
  const { growth_enabled, evolution_enabled } = await system.call("guards.killswitch_status", {});
  if (isNew ? growth_enabled : evolution_enabled) return;
  throw new Refused(isNew ? "ERR_GROWTH_OFF" : "ERR_EVOLUTION_OFF", words.switchedOff(isNew));
}
