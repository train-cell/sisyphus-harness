/** What a run has changed, and content that the record keeps by its digest. The files of the project are read here inside it only. */
import type { Dirent } from "node:fs";
import { opendir, realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isPrivateFile } from "@harness/importers";
import { canonicalSha256, type JsonValue } from "@harness/protocol";
import {
  type HeldFolder,
  holdInside,
  isInside,
  madeFiles,
  type Place,
  placeOf,
  readFileBytes,
  readTextFile,
  type TextFile,
  ToolError,
} from "@harness/tools";
import { ApiError, badRequest, notFound } from "../errors.ts";
import { read, runFor } from "../kernel.ts";
import { allows, type Session } from "../sessions.ts";
import { NEEDS } from "../table.ts";
import type { BlobPart, DiffView, FileText, FileTree, MadeView, Run } from "../wire.ts";
import { type App, answer, route, type Server } from "./web.ts";

/** The most that the kernel gives at once. */
const PART_BYTES = 1 << 20;
const DIGEST = /^[0-9a-f]{64}$/;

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
    throw new ApiError(
      400,
      "ERR_NO_PROJECT",
      "this server was not started in a project, so the address has to name a run",
    );
  if (!allows(session.grant, project.id)) throw notFound();
  return root;
}

/**
 * The folder whose files are read. A run can work in a copy of the project, so whoever names a run reads the files where that run works.
 * The record of the run says where, and the page never does.
 */
async function folderFor(
  server: Server,
  session: Session,
  run: string | undefined,
): Promise<string> {
  if (run === undefined) return rootOf(server, session);
  const { root } = (await runFor(session, run)).contract.project;
  // intentionally ignored: a folder that is not there has no real path, and the next line says so
  if ((await realpath(root).catch(() => null)) === null)
    throw new ApiError(409, "ERR_FOLDER_GONE", "the folder in which this run has worked is gone");
  return root;
}

/** The git folder, refused by the words of the path before any disk is looked at. */
const hidden = () => new ApiError(403, "ERR_PATH_HIDDEN", "the git folder is not shown");

/** A path the page writes: a path that goes up, or that is absolute, is refused by its words. */
function refuseWords(given: string): void {
  if (isAbsolute(given) || given.split(/[\\/]+/).includes(".."))
    throw new ApiError(
      403,
      "ERR_PATH_OUTSIDE",
      "the path has to be inside the project, and not go up from it",
    );
  if (hiddenPart(given.split(/[\\/]+/))) throw hidden();
}

/**
 * The place of a path of the project, judged by the tools' rules: the real place is looked at, and a link that leads out of the project is
 * refused. A path that is not there has a place too; the read after it says that nothing is there.
 */
async function placeIn(root: string, given: string): Promise<Place> {
  refuseWords(given);
  const place = await reading(() => placeOf(root, given));
  if (hiddenPart(place.relative.split("/"))) throw hidden();
  return place;
}

/** Runs a read of the tools, and gives its failures the answers of this page. */
async function reading<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    switch (error.code) {
      case "ERR_PATH_INVALID":
      case "ERR_PATH_KIND":
        throw new ApiError(400, error.code, error.message);
      case "ERR_PATH_OUTSIDE":
        throw new ApiError(403, error.code, error.message);
      case "ERR_PATH_CHANGED":
        throw changed();
      case "ERR_FILE_BINARY":
        return refuseBinary();
      case "ERR_FILE_TOO_LARGE":
        throw new ApiError(
          413,
          error.code,
          "the file is larger than the page shows: open it at your computer",
        );
      default:
        throw new ApiError(500, error.code, error.message);
    }
  }
}

/** The system code of a failed call (ELOOP, ENOENT), when it has one. */
const systemCodeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

const changed = () =>
  new ApiError(
    409,
    "ERR_PATH_CHANGED",
    "the file changed while the page read it: send the request again",
  );

/** The text of a file of the project with its digest, or null when there is no file there. A file too large for the page is refused by its size. */
async function textOf(place: Place): Promise<TextFile | null> {
  // intentionally ignored: a file that cannot be looked at is judged by the read below, which says why
  const size = await stat(place.absolute).then(
    (seen) => seen.size,
    () => null,
  );
  if (size !== null && size > TEXT_BYTES) throw tooLarge(size);
  const file = await reading(() => readTextFile(place));
  if (file === null) return null;
  // The mark of the byte order is not shown, but it is in the bytes that the size counts.
  const bytes = Buffer.byteLength(file.text) + (file.hasMark ? 3 : 0);
  if (bytes > TEXT_BYTES) throw tooLarge(bytes);
  return file;
}

/**
 * The first entries of a folder that the page shows, in the order the disk gives them, and whether there are more. The names are read from
 * the folder that is held open and not from its path, so a folder that a command exchanges for a link meanwhile shows nothing of the other
 * place. A path that is not its own real path any more after the read is refused. Only as many names as are shown are read.
 */
async function listedIn(
  place: Place,
): Promise<{ readonly shown: Dirent[]; readonly truncated: boolean }> {
  const folder = await reading(() => heldFolder(place));
  try {
    const shown: Dirent[] = [];
    let truncated = false;
    const entries = await opendir(folder.pathOf(".")).catch((error: unknown) => {
      // The folder was a link at this moment, and no link is followed.
      throw systemCodeOf(error) === "ELOOP" ? changed() : error;
    });
    // Leaving the loop early closes the folder again.
    for await (const entry of entries) {
      if (hiddenPart([entry.name])) continue;
      if (shown.length === TREE_ENTRIES) {
        truncated = true;
        break;
      }
      shown.push(entry);
    }
    // intentionally ignored: a path that cannot be followed any more is refused as changed, which is the same answer
    if ((await realpath(place.absolute).catch(() => null)) !== place.absolute) throw changed();
    return { shown, truncated };
  } finally {
    await folder.close();
  }
}

/** A file that the page may show, before anything of it is read. */
async function fileFor(
  server: Server,
  session: Session,
  run: string | undefined,
  given: string,
): Promise<Place> {
  const place = await placeIn(await folderFor(server, session, run), given);
  // Refused by the name the page asked for and by the real name, so a link called safe.txt to .env is refused too, before any read.
  if (holdsSecrets(given.split(/[\\/]+/).join("/")) || holdsSecrets(place.relative))
    throw new ApiError(
      403,
      "ERR_PATH_HIDDEN",
      "the file holds secrets by its name, so the page does not show it",
    );
  return place;
}

/** The bytes with which a picture begins. The end of its name says nothing about it. */
const PICTURES: readonly (readonly [string, RegExp])[] = [
  ["image/png", /^89504e470d0a1a0a/],
  ["image/jpeg", /^ffd8ff/],
  ["image/gif", /^474946383[79]61/],
  ["image/webp", /^52494646.{8}57454250/],
];

/** A picture as an address that has all of it inside, because the frame that shows it loads nothing. */
export async function pictureIn(
  server: Server,
  session: Session,
  run: string | undefined,
  given: string,
): Promise<string> {
  const place = await fileFor(server, session, run, given);
  const bytes = await reading(() => readFileBytes(place));
  if (bytes === null) throw notFound();
  return addressOf(server, bytes);
}

/** The same for a picture that a run has kept. The kernel gives it to the project of that run and to no other one, whoever asks. */
export async function keptPictureIn(
  server: Server,
  session: Session,
  given: string,
  sha256: string,
): Promise<string> {
  if (!DIGEST.test(sha256)) throw notFound();
  const { project_id } = await runFor(session, given);
  if (project_id === undefined) throw notFound();
  // The store takes no more than this as one content, so the first part is all of it.
  const whole = { project_id, sha256, offset: 0, length: PART_BYTES };
  const part = await read(session.kernel, (kernel) => kernel.call("store.get_blob", whole));
  return addressOf(server, Buffer.from(part.data_hex, "hex"));
}

async function addressOf(server: Server, bytes: Buffer): Promise<string> {
  const begin = bytes.subarray(0, 12).toString("hex");
  const type = PICTURES.find(([, begins]) => begins.test(begin))?.[0];
  if (type === undefined)
    throw new ApiError(
      415,
      "ERR_NO_PICTURE",
      "the file is no picture that the page can show: it shows PNG, JPEG, GIF and WebP",
    );
  // A picture can say something that nobody sees in it, for example in its comment.
  if (await server.cleaner.isIn(bytes))
    throw new ApiError(
      403,
      "ERR_PATH_HIDDEN",
      "a stored secret is in the bytes of this picture, so the page does not show it",
    );
  return `data:${type};base64,${bytes.toString("base64")}`;
}

async function heldFolder(place: Place): Promise<HeldFolder> {
  try {
    if (!(await stat(place.absolute)).isDirectory()) throw noFolder();
    return await holdInside(place, "itself");
  } catch (error) {
    if (error instanceof ToolError || error instanceof ApiError) throw error;
    throw systemCodeOf(error) === "ENOENT" ? notFound() : noFolder();
  }
}

const noFolder = () => new ApiError(400, "ERR_PATH_KIND", "the path is not a folder");

export function fileRoutes(app: App, server: Server): void {
  // The folders and the text of the project. A link is listed as a link and never followed: what it points to is not the project's.
  route(app, server, "GET", "/api/v1/files/tree", async (c, session) => {
    const root = await folderFor(server, session, c.req.query("run"));
    const place = await placeIn(root, c.req.query("path") ?? ".");
    const { shown, truncated } = await listedIn(place);
    const items = shown
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((entry) => {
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
        } as const;
      });
    return answer(c, { path: place.relative, items, truncated } satisfies FileTree);
  });

  route(app, server, "GET", "/api/v1/files/content", async (c, session) => {
    const place = await fileFor(server, session, c.req.query("run"), c.req.query("path") ?? "");
    const file = await textOf(place);
    if (file === null) throw notFound();
    // The digest stays the one of the real bytes, so the page can check the file it has, also when a secret in it is hidden.
    const shown = {
      path: place.relative,
      text: file.text,
      sha256: file.sha256,
      line_end: file.text.includes("\r\n") ? "\r\n" : file.text.includes("\n") ? "\n" : null,
    } satisfies Omit<FileText, "redacted">;
    return answer(c, shown, 200, null, { tells: true });
  });

  /**
   * Looks at the files that are going on now, by session and run. Two windows of one browser that ask at the same time share one look. Two
   * sessions do not: a look goes over the connection of its session and ends with it.
   */
  const looks = new Map<string, Promise<DiffView>>();

  route(app, server, "GET", "/api/v1/files/diff", async (c, session) => {
    const run = await runFor(session, c.req.query("run") ?? "");
    const key = `${session.id}/${run.run_id}/${run.last_seq}`;
    const look = looks.get(key) ?? diffOf(session, run).finally(() => looks.delete(key));
    looks.set(key, look);
    return answer(c, await look);
  });

  route(app, server, "GET", "/api/v1/files/order", async (c, session) => {
    const run = await runFor(session, c.req.query("run") ?? "");
    const { order, changes } = server.ports;
    if (order === undefined) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.order);
    const files = await changes(run, await writtenBy(session, run), session.ended);
    return answer(c, await order(run, files, session.ended));
  });

  /** The files that the record of the run names, also one of which nobody has seen how the write ended. */
  async function writtenBy(session: Session, { run_id }: Run): Promise<string[]> {
    const { effects } = await read(session.kernel, (kernel) =>
      kernel.call("run.review", { run_id }),
    );
    return effects
      .filter(({ kind, state }) => kind === "file_write" && state !== "prepared")
      .map(({ target }) => target)
      .filter(isInside);
  }

  async function diffOf(session: Session, run: Run): Promise<DiffView> {
    const written = await writtenBy(session, run);
    const byRun = new Set(written);
    const files = (await server.ports.changes(run, written, session.ended)).map((file) => ({
      ...file,
      by_run: byRun.has(file.path),
    }));
    const base_revision = run.contract.base_revision;
    const revision = canonicalSha256({ base_revision, files } as unknown as JsonValue);
    return { run_id: run.run_id, base_revision, files, revision, seq: run.last_seq };
  }

  // The diff says what is different now, whoever has done it. This names every file that the run itself wrote, also one that has gone since.
  route(app, server, "GET", "/api/v1/files/made", async (c, session) => {
    const run = await runFor(session, c.req.query("run") ?? "");
    const { effects } = await read(session.kernel, (kernel) =>
      kernel.call("run.review", { run_id: run.run_id }),
    );
    const { files, more } = await reading(() => madeFiles(run.contract.project.root, effects));
    const made: MadeView = {
      run_id: run.run_id,
      files: files.map((file) => ({ ...file, hidden: holdsSecrets(file.path) })),
      more,
    };
    return answer(c, made);
  });

  route(app, server, "GET", "/api/v1/blobs/:sha256", async (c, session) => {
    const sha256 = c.req.param("sha256") ?? "";
    if (!DIGEST.test(sha256)) throw notFound();
    const typed = c.req.query("offset") ?? "0";
    if (!/^\d{1,12}$/.test(typed)) throw badRequest("offset has to be a whole number");
    const run = await runFor(session, c.req.query("run") ?? "");
    // Content belongs to a project. The kernel gives it to no other one, whoever asks.
    const { project_id } = run;
    if (project_id === undefined) throw notFound();
    // The secrets go out of the bytes, because nobody would find them in base64. The kernel does it, which also sees the ends of the part.
    const part = await read(session.kernel, (kernel) =>
      kernel.call("store.get_blob", {
        ...{ project_id, sha256, offset: Number(typed), length: PART_BYTES },
        redacted: true,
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
      redacted: part.redacted === true,
    };
    return answer(c, blob, 200, null, { asIs: ["data_base64"] });
  });
}

function refuseBinary(): never {
  throw new ApiError(400, "ERR_FILE_BINARY", "the file is not text, so the page does not show it");
}
