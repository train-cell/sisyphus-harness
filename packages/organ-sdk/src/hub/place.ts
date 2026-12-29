/**
 * A place with plugins of somebody else: a folder or a git repository on this computer, with an index (`hub.json`), or the folder of one plugin.
 * It is only read. Nothing in it is started, also not git, because a repository can name programs that git starts. No connection is opened: whoever
 * wants plugins from the net fetches the repository by hand.
 */
import { lstatSync, readdirSync, type Stats } from "node:fs";
import { join, posix } from "node:path";
import { canonicalJson } from "../cases.ts";
import { OrganError, type OrganErrorCode } from "../errors.ts";
import { MANIFEST_FILE, MOST_BYTES, MOST_FILES, readOwn } from "../files.ts";
import { loadSource, type Plugin } from "../plugin.ts";
import { refuseFindings } from "../scan.ts";
import { refuseOurWord, unseenIn } from "../strangers.ts";
import { type Concern, concernsOf, inText } from "./concerns.ts";
import { type HubIndex, INDEX_FILE, type Listed, readIndex, type Withdrawn } from "./index-file.ts";
import { withdrawalOf } from "./newer.ts";

/** Most files and bytes that one look gives an answer about. A single plugin has its own limits (`files.ts`). */
export const MOST_PLACE_FILES = 512;
export const MOST_PLACE_BYTES = 8 << 20;

export interface Place {
  readonly folder: string;
  /** Null: the folder is one plugin, and nobody has claimed anything about it. */
  readonly index: HubIndex | null;
  /** What a person should know about the index itself. */
  readonly concerns: readonly Concern[];
}

/** Where the way of a plugin ends, in the order of the steps. After them come the kit, the yes of the person and the gate. */
export type LookStep = "room" | "read" | "scan" | "manifest" | "checksum" | "index" | "withdrawn";

export interface Stopped {
  readonly step: LookStep;
  readonly code: OrganErrorCode;
  /** Names of files, lines and members. It can hold a name that a stranger has written. */
  readonly detail: string;
}

export interface Seen {
  /** The folder of the plugin on the disk. */
  readonly folder: string;
  readonly listed: Listed | null;
  /** Null when it could not be read. */
  readonly plugin: Plugin | null;
  readonly stopped: Stopped | null;
  readonly concerns: readonly Concern[];
  readonly withdrawn: Withdrawn | null;
}

/**
 * An address of the net, as people and git write it. `host:path` has no slash before its colon, and `ext::` lets git start a program. One letter
 * before a colon is a disk of Windows, which is no folder here either.
 */
export const isAddress = (text: string): boolean =>
  /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/|[^/\s:]+:)/u.test(text);

export function openPlace(folder: string): Place {
  if (isAddress(folder))
    throw new OrganError(
      "ERR_ADDRESS",
      "this is an address, and a place is a folder on this computer. Nothing is fetched here: get it yourself with `git clone ADDRESS FOLDER`, and give the folder",
    );
  mustBeFolder(folder, "the place");
  const text = readOwn(folder, INDEX_FILE);
  if (text !== null) return { folder, index: readIndex(text), concerns: inText(INDEX_FILE, text) };
  if (kindOf(join(folder, MANIFEST_FILE)) !== null) return { folder, index: null, concerns: [] };
  const isStoreOfGit =
    kindOf(join(folder, "HEAD"))?.isFile() === true &&
    kindOf(join(folder, "objects"))?.isDirectory() === true;
  throw new OrganError(
    "ERR_NO_INDEX",
    isStoreOfGit
      ? "this is a repository without its files: `git clone FOLDER OTHER` gives you a folder with them"
      : `there is no ${INDEX_FILE} and no ${MANIFEST_FILE} in it, so it is neither a place with plugins nor a plugin`,
  );
}

/** Looks at one plugin of the index, by its name. */
export function lookAt(place: Place, id: string, known: readonly string[]): Seen {
  if (place.index === null)
    throw new OrganError(
      "ERR_NO_INDEX",
      `there is no ${INDEX_FILE} in it, so no plugin there has a name to choose it by`,
    );
  const listed = place.index.plugins.find((one) => one.id === id);
  if (listed === undefined)
    throw new OrganError("ERR_NOT_LISTED", `the index of this place has no plugin ${id}`);
  return seen(place, listed, known);
}

/** A file as the room counts it. */
interface Weight {
  readonly bytes: { readonly length: number };
}

/** What one look may still read. Whoever has no room left is not half read, and says so. */
export class Room {
  #files = MOST_PLACE_FILES;
  #bytes = MOST_PLACE_BYTES;
  isFull = false;

  /** Whether these files have room. Once some have none, nothing after them is read either. */
  takes(files: readonly Weight[]): boolean {
    this.#files -= files.length;
    this.#bytes -= files.reduce((sum, { bytes }) => sum + bytes.length, 0);
    this.isFull ||= this.#files < 0 || this.#bytes < 0;
    return !this.isFull;
  }

  stop(): Stopped {
    const detail = `one look reads ${MOST_PLACE_FILES} files and ${MOST_PLACE_BYTES >> 20} MiB, and this one had no room left. Name it to look at it alone`;
    return { step: "room", code: "ERR_TOO_LARGE", detail };
  }
}

/** Looks at every plugin of the place, as long as there is room. What was not looked at says so. */
export function lookThrough(place: Place, known: readonly string[], room = new Room()): Seen[] {
  if (place.index === null) return [seen(place, null, known)];
  return place.index.plugins.map((listed) => {
    const one = room.isFull ? null : seen(place, listed, known);
    if (one !== null && one.plugin === null) {
      room.takes(readIn(place.folder, listed.folder));
      return one;
    }
    // The manifest is a file too, and its text is in no list.
    const manifest = { bytes: { length: 0 } };
    if (one !== null && room.takes([manifest, ...(one.plugin?.files ?? [])])) return one;
    return {
      folder: join(place.folder, listed.folder),
      ...{ listed, plugin: null, concerns: [], withdrawn: null },
      stopped: room.stop(),
    };
  });
}

const MOST_NAMES = 4 * MOST_FILES;

/**
 * What was read of a folder, or of one file, that ended at a step. Nobody has a list of it, and without this folders inside of each other would let
 * one look read the same files hundreds of times. The names and the sizes are enough, and never more than a plugin can have.
 */
export function readIn(place: string, path: string): Weight[] {
  try {
    mustHaveNoLink(place, posix.dirname(path));
  } catch {
    // intentionally ignored: with a link on the way nothing of it was read, and its reason was said already
    return [];
  }
  const found: Weight[] = [];
  // Folders without a file have no end of their own.
  let names = 0;
  const add = (way: string): void => {
    if (found.length > MOST_FILES || ++names > MOST_NAMES) return;
    const kind = kindOf(way);
    if (kind?.isDirectory()) for (const name of namesIn(way)) add(join(way, name));
    else if (kind !== null)
      found.push({ bytes: { length: kind.size > MOST_BYTES ? 0 : kind.size } });
  };
  add(join(place, path));
  return found;
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    // intentionally ignored: what cannot be read has taken no room
    return [];
  }
}

function seen(place: Place, listed: Listed | null, known: readonly string[]): Seen {
  const folder = listed === null ? place.folder : join(place.folder, listed.folder);
  let plugin: Plugin;
  try {
    if (listed !== null) mustHaveNoLink(place.folder, listed.folder);
    plugin = loadSource(folder);
    refuseFindings(unseenIn(plugin));
    refuseOurWord(plugin);
  } catch (error) {
    const stopped = stopAt(error);
    return { folder, listed, plugin: null, stopped, concerns: [], withdrawn: null };
  }
  const withdrawn = withdrawalOf(place.index?.withdrawn ?? [], plugin);
  const concerns = concernsOf(plugin, { known, license: listed?.license ?? null });
  const stopped = listed === null ? null : stopOf(listed, plugin, withdrawn);
  return { folder, listed, plugin, stopped, concerns, withdrawn };
}

/** What the index says is only compared: the pin, the rights and the name of the plugin are read from its folder. */
function stopOf(listed: Listed, plugin: Plugin, withdrawn: Withdrawn | null): Stopped | null {
  if (listed.pin !== plugin.pin)
    return {
      ...{ step: "checksum", code: "ERR_DIGEST" },
      detail: "the files are not the ones that the index means: their checksum is another one",
    };
  const { organ_id, version, owner, kind, permissions } = plugin.manifest;
  const is = { id: organ_id, version, owner, kind, rights: permissions };
  const others = (Object.keys(is) as (keyof typeof is)[]).filter(
    (name) => canonicalJson(is[name]) !== canonicalJson(listed[name]),
  );
  if (others.length > 0)
    return {
      ...{ step: "index", code: "ERR_INDEX" },
      detail: `the index says something else than the plugin itself about: ${others.join(", ")}`,
    };
  if (withdrawn !== null)
    return {
      ...{ step: "withdrawn", code: "ERR_WITHDRAWN" },
      detail: "the hub has withdrawn this version",
    };
  return null;
}

const SCAN: ReadonlySet<OrganErrorCode> = new Set([
  "ERR_SECRET",
  "ERR_HIDDEN_CHARACTER",
  "ERR_PERSONAL_DATA",
  "ERR_ONLY_OURS",
]);
const READ: ReadonlySet<OrganErrorCode> = new Set([
  ...(["ERR_LINK", "ERR_NOT_A_FILE", "ERR_NOT_A_FOLDER", "ERR_EMPTY_FOLDER"] as const),
  ...(["ERR_FILE_NAME", "ERR_FILE_UNREADABLE", "ERR_TOO_LARGE", "ERR_ENCODING"] as const),
]);
/** The step at which a refusal of the SDK ends the way. Any other error is one of this program, and goes on. */
export function stopAt(error: unknown): Stopped {
  if (!(error instanceof OrganError)) throw error;
  const { code, message: detail } = error;
  const step =
    code === "ERR_DIGEST"
      ? "checksum"
      : SCAN.has(code)
        ? "scan"
        : READ.has(code)
          ? "read"
          : "manifest";
  return { step, code, detail };
}

/** No folder on the way from the place to the plugin is a link: it could lead anywhere. */
export function mustHaveNoLink(place: string, folder: string): void {
  let way = place;
  for (const name of folder === "." ? [] : folder.split("/")) {
    way = join(way, name);
    mustBeFolder(way, "a folder on the way to the plugin");
  }
}

function mustBeFolder(path: string, what: string): void {
  const kind = kindOf(path);
  if (kind?.isSymbolicLink())
    throw new OrganError("ERR_LINK", `${what} is a link, and links are refused`);
  if (!kind?.isDirectory()) throw new OrganError("ERR_NOT_A_FOLDER", `${what} is not a folder`);
}

function kindOf(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    // intentionally ignored: what cannot be looked at is not there for whoever asks, and that is said by the caller
    return null;
  }
}
