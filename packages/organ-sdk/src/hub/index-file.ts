/**
 * `hub.json`, the index of a place with plugins. A stranger has written it, so it is data and nothing else: what it says about a plugin is a
 * claim, and its checksum says only that the files are the ones it means, never that they are good. A member that is missing, unknown or wrong is
 * refused, because one that is passed over in silence would be a claim that nobody has checked.
 */
import { type ContractTypes, decode, parseStrict } from "@harness/protocol";
import { OrganError } from "../errors.ts";
import type { OrganManifest } from "../plugin.ts";
import { hiddenIn, refuseFindings, scanBytes } from "../scan.ts";
import { EVIDENCE, type Evidence } from "./evidence.ts";
import { folded, skeleton } from "./folding.ts";

export const INDEX_FILE = "hub.json";
export const INDEX_FORMAT = "plugin_hub/1";
/** Most plugins of one index, most notes about withdrawn ones, and most bytes of the whole text. */
export const MOST_LISTED = 512;
const MOST_INDEX_BYTES = 2 << 20;
const LONGEST_FOLDER = 512;
const LONGEST_WHY = 512;
/** An SPDX expression, as the store keeps it. */
const LICENSE = /^[A-Za-z0-9.+() -]{1,128}$/;

/** What an index says of one plugin. All of it is claimed. */
export interface Listed {
  /** Below the folder of the index. */
  readonly folder: string;
  readonly id: string;
  readonly version: string;
  readonly owner: string;
  readonly kind: OrganManifest["kind"];
  readonly rights: OrganManifest["permissions"];
  readonly license: string;
  readonly pin: string;
  /** Numbers of the kit that somebody has measured elsewhere, or null when nobody claims any. */
  readonly evidence: Evidence | null;
}

/** A version that the hub has taken back, or a skill or a profile. It marks and deletes nothing. */
export interface Withdrawn {
  readonly id: string;
  /** Null: every version. A skill and a profile have none. */
  readonly version: string | null;
  /** Of a skill and a profile: the digest that the index names. */
  readonly pin: string | null;
  readonly why: string;
}

/** A skill that is only text. Its name is the one that a person calls it by, after `skill.`. */
export interface ListedSkill {
  readonly id: string;
  readonly folder: string;
  readonly license: string;
  /** The digest over the list of its files. */
  readonly sha256: string;
}

/** How to work with one version of one model (plan §16.5). */
export interface ListedProfile {
  readonly id: string;
  readonly file: string;
  readonly model_id: string;
  readonly model_version: string;
  /** The digest of the file. */
  readonly sha256: string;
}

export interface HubIndex {
  readonly plugins: readonly Listed[];
  readonly skills: readonly ListedSkill[];
  readonly profiles: readonly ListedProfile[];
  readonly withdrawn: readonly Withdrawn[];
}

const refuse = (why: string): OrganError => new OrganError("ERR_INDEX", `${INDEX_FILE}: ${why}`);

export function readIndex(text: string): HubIndex {
  if (text.length > MOST_INDEX_BYTES)
    throw refuse(`it has more than ${MOST_INDEX_BYTES >> 20} MiB`);
  refuseFindings(scanBytes(INDEX_FILE, new TextEncoder().encode(text)));
  let value: unknown;
  try {
    value = parseStrict(text, MOST_INDEX_BYTES);
  } catch (error) {
    throw refuse(`it is not strict JSON (${error instanceof Error ? error.message : "no reason"})`);
  }
  const top = members(value, ["format", "plugins", "skills", "profiles", "withdrawn"], "the index");
  if (top.format !== INDEX_FORMAT) throw refuse(`its format is not ${INDEX_FORMAT}`);
  const plugins = listOf(top.plugins, "plugins").map(listed);
  const skills = listOf(top.skills, "skills").map(aSkill);
  const profiles = listOf(top.profiles, "profiles").map(aProfile);
  const withdrawn = listOf(top.withdrawn, "withdrawn").map(takenBack);
  const texts = new Set([...skills, ...profiles].map(({ id }) => id));
  // It would fit nothing, and whoever reads the list would believe that the text is taken back.
  const wrong = withdrawn.findIndex(({ id, version }) => version !== null && texts.has(id));
  if (wrong !== -1)
    throw refuse(`withdrawn ${wrong + 1}: a skill and a profile have no version, only a pin`);
  mustDiffer([
    ...plugins.map(({ id, folder }, at) => ({ id, place: folder, what: `plugin ${at + 1}` })),
    ...skills.map(({ id, folder }, at) => ({ id, place: folder, what: `skill ${at + 1}` })),
    ...profiles.map(({ id, file }, at) => ({ id, place: file, what: `profile ${at + 1}` })),
  ]);
  return { plugins, skills, profiles, withdrawn };
}

type Members = Readonly<Record<string, unknown>>;

function members(value: unknown, names: readonly string[], what: string): Members {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw refuse(`${what} is not an object`);
  const other = Object.keys(value).find((name) => !names.includes(name));
  // The name of an unknown member is a word of the stranger, so it is shown as a text of JSON.
  if (other !== undefined)
    throw refuse(`${what} has the unknown member ${JSON.stringify(other.slice(0, 64))}`);
  const missing = names.find((name) => (value as Members)[name] === undefined);
  if (missing !== undefined) throw refuse(`${what} has no ${missing}`);
  return value as Members;
}

function listOf(value: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(value)) throw refuse(`${what} is not a list`);
  if (value.length > MOST_LISTED) throw refuse(`${what} has more than ${MOST_LISTED} entries`);
  return value;
}

function listed(value: unknown, at: number): Listed {
  const what = `plugin ${at + 1}`;
  const said = members(
    value,
    ["folder", "id", "version", "owner", "kind", "rights", "license", "pin", "evidence"],
    what,
  );
  return {
    folder: placeIn(said, "folder", what),
    id: typed("Id", said, "id", what),
    version: typed("SemVer", said, "version", what),
    owner: typed("Id", said, "owner", what),
    kind: typed("OrganKind", said, "kind", what),
    rights: rightsOf(said.rights, what),
    license: licenseIn(said, what),
    pin: typed("Sha256", said, "pin", what),
    evidence: said.evidence === null ? null : evidenceOf(said.evidence, what),
  };
}

function aSkill(value: unknown, at: number): ListedSkill {
  const what = `skill ${at + 1}`;
  const said = members(value, ["id", "folder", "license", "sha256"], what);
  return {
    id: textIdIn(said, SKILL_ID, what),
    folder: placeIn(said, "folder", what),
    license: licenseIn(said, what),
    sha256: typed("Sha256", said, "sha256", what),
  };
}

function aProfile(value: unknown, at: number): ListedProfile {
  const what = `profile ${at + 1}`;
  const said = members(value, ["id", "file", "model_id", "model_version", "sha256"], what);
  const { model_version } = said;
  const file = placeIn(said, "file", what);
  if (!file.endsWith(".json")) throw refuse(`${what}: file is not the name of a JSON file`);
  if (typeof model_version !== "string" || !/^[!-~]{1,128}$/u.test(model_version))
    throw refuse(`${what}: model_version is not the version of a model`);
  return {
    ...{ id: textIdIn(said, PROFILE_ID, what), file, model_version },
    model_id: typed("ModelId", said, "model_id", what),
    sha256: typed("Sha256", said, "sha256", what),
  };
}

/** A name becomes the name of a folder or of a file among the person's own. A skill can have a Greek one. */
const SKILL_ID = /^skill\.[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]{0,62}[\p{L}\p{N}_])?$/u;
const PROFILE_ID = /^profile\.[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9_])?$/u;

function textIdIn({ id }: Members, shape: RegExp, what: string): string {
  if (typeof id !== "string" || !shape.test(id) || id.normalize("NFC") !== id)
    throw refuse(`${what}: id is not what it has to be`);
  return id;
}

function placeIn(said: Members, name: "folder" | "file", what: string): string {
  const place = said[name];
  if (typeof place !== "string" || !isFolderName(place))
    throw refuse(`${what}: ${name} is not the name of a ${name} below the index`);
  return place;
}

function licenseIn({ license }: Members, what: string): string {
  if (typeof license !== "string" || !LICENSE.test(license))
    throw refuse(`${what}: license is not the name of a licence`);
  return license;
}

function typed<K extends "Id" | "SemVer" | "OrganKind" | "Sha256" | "PermissionGrant" | "ModelId">(
  type: K,
  said: Members,
  name: string,
  what: string,
): ContractTypes[K] {
  try {
    return decode(type, said[name]);
  } catch {
    // intentionally ignored: the error is replaced by a refusal that names the plugin and the member
    throw refuse(`${what}: ${name} is not what it has to be`);
  }
}

function rightsOf(value: unknown, what: string): OrganManifest["permissions"] {
  if (!Array.isArray(value) || value.length > 32) throw refuse(`${what}: rights is not a list`);
  return value.map((right) => typed("PermissionGrant", { rights: right }, "rights", what));
}

function evidenceOf(value: unknown, what: string): Evidence {
  const said = members(value, EVIDENCE, `${what}: evidence`);
  for (const name of EVIDENCE) {
    const number = said[name];
    if (typeof number !== "number" || !Number.isInteger(number) || number < 0 || number > 1e6)
      throw refuse(`${what}: evidence: ${name} is not a count`);
  }
  return said as unknown as Evidence;
}

function takenBack(value: unknown, at: number): Withdrawn {
  const what = `withdrawn ${at + 1}`;
  const said = members(value, ["id", "version", "pin", "why"], what);
  const { id, why } = said;
  if (typeof why !== "string" || why.trim() === "" || why.length > LONGEST_WHY)
    throw refuse(`${what}: why is not a text of at most ${LONGEST_WHY} letters`);
  // A sign that is written as a number, or a key behind an escaped quote, is not in the letters of the file. It is in this text.
  refuseFindings(scanBytes(`${INDEX_FILE}: ${what}: why`, new TextEncoder().encode(why)));
  return {
    // A skill can have a Greek name, and a plugin can not.
    id:
      typeof id === "string" && SKILL_ID.test(id)
        ? textIdIn(said, SKILL_ID, what)
        : typed("Id", said, "id", what),
    version: said.version === null ? null : typed("SemVer", said, "version", what),
    pin: said.pin === null ? null : typed("Sha256", said, "pin", what),
    why,
  };
}

/** Names of folders, one below the other. No way up, no hidden folder like `.git`, and nothing that a terminal or a shell reads as an order. */
const isFolderName = (folder: string): boolean =>
  Buffer.byteLength(folder) <= LONGEST_FOLDER &&
  !hiddenIn(folder) &&
  folder
    .split("/")
    .every((name) => /^[\p{L}\p{N}_][\p{L}\p{M}\p{N} _.@+-]*$/u.test(name) && !/[. ]$/u.test(name));

interface Named {
  readonly id: string;
  /** Its folder or its file. */
  readonly place: string;
  readonly what: string;
}

/** Two entries that a reader takes for one: the one is looked at, and the other one is added. */
function mustDiffer(all: readonly Named[]): void {
  const [places, looks] = [new Set<string>(), new Map<string, string>()];
  for (const { id, place, what } of all) {
    const where = folded(place);
    if (places.has(where)) throw refuse(`${what}: another one has the same folder already`);
    places.add(where);
    const own = skeleton(id);
    const other = looks.get(own);
    if (other !== undefined)
      throw refuse(`${what}: ${id} looks like ${other}, which stands above it`);
    looks.set(own, id);
  }
}
