/** What a run has changed, and content that the record keeps by its digest. The files of the project are read here inside it only. */
import { createHash } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { type FileHandle, open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isPrivateFile } from "@harness/importers";
import { canonicalSha256, type JsonValue } from "@harness/protocol";
import { ApiError, badRequest, notFound } from "../errors.ts";
import { read, runFor } from "../kernel.ts";
import { allows, type Session } from "../sessions.ts";
import type { BlobPart, DiffView, Run } from "../wire.ts";
import { systemOf } from "./sessions.ts";
import { type App, answer, type Request, route, type Server } from "./web.ts";

/** The most that the kernel gives at once. */
const PART_BYTES = 1 << 20;

/**
 * The git folder, in any letter case and at any depth: its remote addresses can hold a password. No path of the page names it, a link
 * that leads into it is refused, and a folder listing does not show it.
 */
const hiddenPart = (parts: readonly string[]): boolean =>
  parts.some((part) => part.toLowerCase() === ".git");

/**
 * A file whose name says that it holds secrets (`.env`, `*.pem`, `id_rsa`, `.netrc`, `credentials*` and the like) is listed as hidden, and
 * its text is never read. The rule is the importers' own, so there is no second list of such names here. A name that is no file, such as
 * a folder, is not refused by it: the names of the files in it are looked at one by one.
 */
const holdsSecrets = (path: string): boolean => isPrivateFile(path);

/** The most entries that a folder lists at once. */
const TREE_ENTRIES = 500;

/**
 * The most bytes of a text file that the page shows. The kernel takes a line of 4 MiB at most, and it gets the text as JSON, where a
 * control sign grows to six signs. 512 KiB of them is 3 MiB, so the text of every file under this size fits in one line.
 */
const TEXT_BYTES = 512 << 10;

/** The answer for a file that the page does not show: its size, and where the whole of it can be read. */
const tooLarge = (size: number): ApiError =>
  new ApiError(
    413,
    "ERR_FILE_TOO_LARGE",
    `the file has ${size} bytes, and the page shows up to ${TEXT_BYTES} bytes of text: open it at your computer`,
  );

/** The folder of the project of this server, for a session that may see the project. */
function rootOf(server: Server, session: Session): string {
  const { project, root } = server.ports;
  if (project === null || root === null)
    throw new ApiError(501, "ERR_UNAVAILABLE", "this server was not started in a project");
  if (!allows(session.grant, project.id)) throw notFound();
  return root;
}

interface Place {
  /** The file or folder as it is on the disk, after the links. Read here, and nowhere else. */
  readonly absolute: string;
  /** In the project, with `/`: the project itself is `.`. */
  readonly relative: string;
}

/**
 * A path of the project as the page writes it. A path that goes up, or that is absolute, is refused; so is a link that leads out of the
 * project. A path that is not there is null, and the caller says it is not found.
 */
async function placeIn(root: string, given: string): Promise<Place | null> {
  if (given.includes("\0"))
    throw new ApiError(400, "ERR_PATH_INVALID", "the path has a sign that no path has");
  if (isAbsolute(given) || given.split(/[\\/]+/).includes(".."))
    throw new ApiError(
      403,
      "ERR_PATH_OUTSIDE",
      "the path has to be inside the project, and not go up from it",
    );
  if (hiddenPart(given.split(/[\\/]+/)))
    throw new ApiError(403, "ERR_PATH_HIDDEN", "the git folder is not shown");
  const realRoot = await realpath(root);
  const named = resolve(realRoot, given);
  let absolute: string;
  try {
    absolute = await realpath(named);
  } catch {
    // intentionally ignored: a path that is not there is not found, and nothing else is said of it
    return null;
  }
  // A link that leads into the git folder is refused as the folder is: the resolved path is judged too.
  if (hiddenPart(relative(realRoot, absolute).split(sep)))
    throw new ApiError(403, "ERR_PATH_HIDDEN", "the git folder is not shown");
  if (absolute !== realRoot && !absolute.startsWith(realRoot + sep))
    throw new ApiError(403, "ERR_PATH_OUTSIDE", "that file is outside the project, through a link");
  return { absolute, relative: relative(realRoot, named).split(sep).join("/") || "." };
}

/** The reads of a file or a folder open it once, without following a link and without waiting for a pipe; what is read is checked on that handle. */
const HELD = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** The system code of a failed call (ELOOP, ENOENT), when it has one. */
const systemCodeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

const changed = () =>
  new ApiError(
    409,
    "ERR_PATH_CHANGED",
    "the file changed while the page read it: send the request again",
  );

/** The bytes of a file of the project, or null when there is none. A folder, a pipe, or a file too large is refused. */
async function bytesOf(absolute: string): Promise<Buffer | null> {
  // intentionally ignored: a file that cannot be looked at is not found, and no reason of the disk is said
  const seen = await stat(absolute).catch(() => null);
  if (seen === null) return null;
  if (!seen.isFile()) throw new ApiError(400, "ERR_PATH_KIND", "the path is not a file");
  let handle: FileHandle;
  try {
    handle = await open(absolute, HELD);
  } catch (error) {
    // A link put in the place after the look: the open refuses it, and the page says the path is outside the project.
    if (systemCodeOf(error) === "ELOOP")
      throw new ApiError(
        403,
        "ERR_PATH_OUTSIDE",
        "that file is outside the project, through a link",
      );
    if (systemCodeOf(error) === "ENOENT") return null;
    throw changed();
  }
  try {
    const held = await handle.stat();
    if (!held.isFile()) throw new ApiError(400, "ERR_PATH_KIND", "the path is not a file");
    if (held.dev !== seen.dev || held.ino !== seen.ino) throw changed();
    if (held.size > TEXT_BYTES) throw tooLarge(held.size);
    // Read from this handle only, and never more than the limit: a file that grew since the look is refused, not read whole.
    const parts: Buffer[] = [];
    let total = 0;
    for (;;) {
      const chunk = Buffer.alloc(64 * 1024);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > TEXT_BYTES) throw tooLarge(total);
      parts.push(chunk.subarray(0, bytesRead));
    }
    // The name still points at the file that was read.
    // intentionally ignored: a name that is gone now is refused below as changed, which is the same answer
    const after = await stat(absolute).catch(() => null);
    if (after === null || after.dev !== held.dev || after.ino !== held.ino) throw changed();
    return Buffer.concat(parts);
  } finally {
    await handle.close();
  }
}

/**
 * The entries of a folder. The folder is held open while its names are read, and the name is checked again after the read: a folder that
 * was swapped for another during the read is refused. (The names are read by the path, so a swap is refused after it, not prevented.)
 */
async function listedIn(absolute: string): Promise<Dirent[]> {
  let handle: FileHandle;
  try {
    handle = await open(absolute, HELD | constants.O_DIRECTORY);
  } catch (error) {
    if (systemCodeOf(error) === "ELOOP")
      throw new ApiError(
        403,
        "ERR_PATH_OUTSIDE",
        "that folder is outside the project, through a link",
      );
    throw new ApiError(400, "ERR_PATH_KIND", "the path is not a folder");
  }
  try {
    const held = await handle.stat();
    const listed = await readdir(absolute, { withFileTypes: true }).catch(() => {
      throw new ApiError(400, "ERR_PATH_KIND", "the path is not a folder");
    });
    // intentionally ignored: a name that is gone now is refused below as changed, which is the same answer
    const after = await stat(absolute).catch(() => null);
    if (after === null || after.dev !== held.dev || after.ino !== held.ino) throw changed();
    return listed;
  } finally {
    await handle.close();
  }
}

export function fileRoutes(app: App, server: Server): void {
  // The folders and the text of the project. A link is listed as a link and never followed: what it points to is not the project's.
  route(app, server, "GET", "/api/v1/files/tree", async (c, session) => {
    const root = rootOf(server, session);
    const place = await placeIn(root, c.req.query("path") ?? ".");
    if (place === null) throw notFound();
    const listed = await listedIn(place.absolute);
    const entries = listed
      .filter((entry) => !hiddenPart([entry.name]))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const items = entries.slice(0, TREE_ENTRIES).map((entry) => {
      const path = place.relative === "." ? entry.name : `${place.relative}/${entry.name}`;
      return {
        path,
        kind: entry.isDirectory()
          ? "dir"
          : entry.isFile()
            ? "file"
            : entry.isSymbolicLink()
              ? "link"
              : "other",
        hidden: !entry.isDirectory() && holdsSecrets(path),
      };
    });
    return answer(c, { path: place.relative, items, truncated: entries.length > TREE_ENTRIES });
  });

  route(app, server, "GET", "/api/v1/files/content", async (c, session) => {
    const root = rootOf(server, session);
    const given = c.req.query("path") ?? "";
    const place = await placeIn(root, given);
    if (place === null) throw notFound();
    // Refused by the name the page asked for and by the real name, so a link called safe.txt to .env is refused too, before any read.
    if (holdsSecrets(given.split(/[\\/]+/).join("/")) || holdsSecrets(place.relative))
      throw new ApiError(
        403,
        "ERR_PATH_HIDDEN",
        "the file holds secrets by its name, so the page does not show it",
      );
    const bytes = await bytesOf(place.absolute);
    if (bytes === null) throw notFound();
    // A file with a NUL in its first part is binary, and so is one that is not UTF-8: the page shows text only.
    const binary = bytes.subarray(0, 8192).includes(0);
    let text = "";
    if (!binary) {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        // intentionally ignored: a file that is not UTF-8 is refused below as binary
        return refuseBinary();
      }
    } else return refuseBinary();
    // Every text that leaves the server has the stored secret values replaced by the kernel's redactor, as the other rows do. The digest
    // stays the one of the real bytes, so the page can check the file it has.
    const clean = await read(systemOf(server), (kernel) => kernel.call("trust.redact", { text }));
    return answer(c, {
      path: place.relative,
      text: clean.text,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      line_end: text.includes("\r\n") ? "\r\n" : text.includes("\n") ? "\n" : null,
      redacted: clean.text !== text,
    });
  });

  /**
   * Looks at the files that are going on now, by session and run. Two windows of one browser that ask at the same time share one look. Two
   * sessions do not: a look goes over the connection of its session and ends with it.
   */
  const looks = new Map<string, Promise<DiffView>>();

  route(app, server, "GET", "/api/v1/files/diff", async (c, session) => {
    const run = await runFor(session, only(c, ["run"]).get("run") ?? "");
    const key = `${session.id}/${run.run_id}/${run.last_seq}`;
    const look =
      looks.get(key) ??
      diffOf(session, run, async () => {
        const { effects } = await read(session.kernel, (kernel) =>
          kernel.call("run.review", { run_id: run.run_id }),
        );
        return effects
          .filter(({ kind, state }) => kind === "file_write" && state !== "prepared")
          .map(({ target }) => target)
          .filter(isInside);
      }).finally(() => looks.delete(key));
    looks.set(key, look);
    return answer(c, await look);
  });

  async function diffOf(
    session: Session,
    run: Run,
    writtenBy: () => Promise<string[]>,
  ): Promise<DiffView> {
    const written = await writtenBy();
    const byRun = new Set(written);
    const files = (await server.ports.changes(run, written, session.ended)).map((file) => ({
      ...file,
      by_run: byRun.has(file.path),
    }));
    const base_revision = run.contract.base_revision;
    const revision = canonicalSha256({ base_revision, files } as unknown as JsonValue);
    return { run_id: run.run_id, base_revision, files, revision, seq: run.last_seq };
  }

  route(app, server, "GET", "/api/v1/blobs/:sha256", async (c, session) => {
    const sha256 = c.req.param("sha256") ?? "";
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw notFound();
    const words = only(c, ["run", "offset"]);
    const typed = words.get("offset") ?? "0";
    if (!/^\d{1,12}$/.test(typed)) throw badRequest("offset has to be a whole number");
    const run = await runFor(session, words.get("run") ?? "");
    // Content belongs to a project. The kernel gives it to no other one, whoever asks.
    const { project_id } = run;
    if (project_id === undefined) throw notFound();
    const part = await read(session.kernel, (kernel) =>
      kernel.call("store.get_blob", {
        project_id,
        sha256,
        offset: Number(typed),
        length: PART_BYTES,
      }),
    );
    const bytes = Buffer.from(part.data_hex, "hex");
    const end = part.offset + bytes.length;
    const blob: BlobPart = {
      sha256,
      offset: part.offset,
      total: part.total,
      next_offset: end < part.total ? end : null,
      // Never as a type that a browser would show by itself.
      data_base64: bytes.toString("base64"),
    };
    return answer(c, blob);
  });
}

/** Only files of the project are looked at, whatever a record says. */
const isInside = (path: string): boolean =>
  !isAbsolute(path) && !path.split(/[\\/]/).includes("..");

/** The words behind the question mark, each at most once and none that nobody knows. */
function only(c: Request, names: readonly string[]): ReadonlyMap<string, string> {
  const words = [...new URL(c.req.url).searchParams];
  const found = new Map(words);
  if (found.size !== words.length || words.some(([name]) => !names.includes(name)))
    throw badRequest("the address has a word that is not known here");
  return found;
}

function refuseBinary(): never {
  throw new ApiError(400, "ERR_FILE_BINARY", "the file is not text, so the page does not show it");
}
