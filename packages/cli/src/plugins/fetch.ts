/**
 * Gets the files of a git repository from an address of the net (plan §12, §16.5), for `plugin get` and for a newer version of what came that
 * way. Whoever calls it has the yes of the person for the address. What lies there was written by a stranger, so git gets nothing of this
 * computer and may do nothing here but write one file of a known size into a folder of its own:
 *
 * - no settings of the person or of the system, so no helper that hands out a password, no other address in the place of this one, no hook;
 * - only https and ssh, no other place that the first one names, and nobody is asked for a password. ssh works with the keys of the person;
 * - one commit, without the ones before it and without the repositories that it points to;
 * - so many bytes, so many files and so much time.
 *
 * Nothing is checked out: the names and the bytes are read out of the store of git and written here, each one as a new file.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hiddenIn } from "@harness/organ-sdk";
import { Refused } from "../errors.ts";
import type { Company } from "../work/company.ts";

export interface Address {
  /** As the person has written it, and as git gets it. */
  readonly text: string;
  readonly host: string;
}

export interface Limits {
  readonly bytes: number;
  readonly files: number;
  readonly ms: number;
}
/** A place with plugins is text. The look reads less than this (`hub/place.ts`), and the rest of a repository has to come along with it. */
export const LIMITS: Limits = { bytes: 64 << 20, files: 10_000, ms: 120_000 };

/** Longer ones do not fit into what the store writes down about a version (`ArtifactOrigin.reference`). */
const LONGEST_ADDRESS = 300;
const HOST = "[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?";
/** A name that begins with - would be an option for ssh. */
const USER = "[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}";
const PATH = "[A-Za-z0-9_.~/%+@-]{1,250}";
const HTTPS = new RegExp(`^https://(${HOST})(?::\\d{1,5})?/${PATH}$`, "u");
const SSH = new RegExp(`^ssh://(?:${USER}@)?(${HOST})(?::\\d{1,5})?/${PATH}$`, "u");
/** `git@host:path`, as most places write it. One letter before the colon is a disk of Windows. */
const SHORT = new RegExp(`^(?:${USER}@)?(${HOST}):(?!//)${PATH}$`, "u");
/** The whole number of a commit, by SHA-1 or by SHA-256. */
export const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.+/-]{0,99}$/;

/** Null when it is no address that may be asked. */
export function addressIn(text: string): Address | null {
  if (text.length > LONGEST_ADDRESS || hiddenIn(text)) return null;
  const host = (HTTPS.exec(text) ?? SSH.exec(text) ?? SHORT.exec(text))?.[1];
  return host === undefined || (host.length === 1 && !text.includes("://")) ? null : { text, host };
}

/** Whether a tag can have this name. A commit has to be named whole, because no place is asked what a short number means. */
export const isTagOrCommit = (at: string): boolean =>
  COMMIT.test(at) || (TAG.test(at) && !at.includes("..") && !at.endsWith("/"));

/** Why nothing came: the words for a person stand in `get-words.ts`. */
export type Why =
  /** git or ssh has said no. The detail is what it said, and words of the other side can stand in it. */
  | "said_no"
  /** It wants a password, and nobody is asked for one. */
  | "wants_password"
  /** ssh does not know the key of this computer over there, so it could be another one. */
  | "unknown_host"
  /** It names another address. The yes was for this one. */
  | "moved"
  /** There is no such tag or commit. */
  | "no_such"
  | "too_long"
  | "too_much"
  /** A name that leads out, two that are one on this disk, or something that is no file. */
  | "wrong_names";

export class NotFetched extends Refused {
  readonly why: Why;
  readonly detail: string;

  constructor(why: Why, detail: string) {
    super(why === "too_much" ? "ERR_TOO_LARGE" : "ERR_FETCH", detail);
    this.why = why;
    this.detail = detail;
  }
}

export interface Fetched {
  /** A folder with the files, below one that belongs to nobody else. */
  readonly folder: string;
  readonly commit: string;
  readonly files: number;
  /** Repositories that this one points to. Nobody has asked them, and their folders are empty. */
  readonly others: readonly string[];
  readonly remove: () => void;
}

export interface FetchOptions {
  /** A tag or a whole commit. Null: what the place calls its newest. */
  readonly at: string | null;
  readonly company: Company;
  readonly signal: AbortSignal;
  readonly limits?: Limits;
}

/** Only the owner of the computer can look into it (mkdtemp gives 0700). The name says which program has made it. */
const ownRoom = (): string =>
  realpathSync(mkdtempSync(join(tmpdir(), `plugin-get-${process.pid}-`)));

export async function fetched(
  address: Address,
  { at, company, signal, limits = LIMITS }: FetchOptions,
): Promise<Fetched> {
  const room = ownRoom();
  const remove = () => rmSync(room, { recursive: true, force: true });
  try {
    const [store, folder] = [join(room, "git"), join(room, "files")];
    mkdirSync(store, { mode: 0o700 });
    const git = gitOf(store, room, company, signal, limits);
    await git(["init", "--quiet", "--bare", "--template="]);
    const wish = at === null ? "HEAD" : COMMIT.test(at) ? at : `refs/tags/${at}`;
    await git([
      ...["fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules"],
      ...["--no-write-commit-graph", "--no-auto-maintenance", "--end-of-options"],
      ...[address.text, `+${wish}:refs/taken`],
    ]);
    const commit = text(await git(["rev-parse", "--verify", "refs/taken^{commit}"])).trim();
    const listed = await git(["ls-tree", "-r", "-z", "--full-tree", "--long", commit]);
    const parts = partsIn(text(listed));
    await writtenOut(git, folder, parts, limits);
    rmSync(store, { recursive: true, force: true });
    const others = parts.filter(({ kind }) => kind === "commit").map(({ path }) => path);
    return { folder, commit, files: parts.length - others.length, others, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

/** The commit that the place calls its newest, without any of its files. */
export async function newestAt(
  address: Address,
  { company, signal, limits = LIMITS }: Omit<FetchOptions, "at">,
): Promise<string> {
  const room = ownRoom();
  try {
    const git = gitOf(room, room, company, signal, limits);
    const said = text(await git(["ls-remote", "--end-of-options", address.text, "HEAD"]));
    const [, commit] = /^([0-9a-f]{40,64})\tHEAD$/mu.exec(said) ?? [];
    if (commit === undefined) throw new NotFetched("no_such", "HEAD");
    return commit;
  } finally {
    rmSync(room, { recursive: true, force: true });
  }
}

interface Part {
  readonly kind: "blob" | "commit";
  readonly isLink: boolean;
  readonly isProgram: boolean;
  readonly id: string;
  readonly bytes: number;
  readonly path: string;
}

/** `100644 blob <id> <size>\t<path>`, each one with a zero behind it. */
function partsIn(listed: string): Part[] {
  return listed
    .split("\0")
    .filter((line) => line !== "")
    .map((line) => {
      const [, mode = "", kind = "", id = "", size = "", path = ""] =
        /^(\d{6}) (\w+) ([0-9a-f]+) +(\d+|-)\t([\s\S]+)$/u.exec(line) ?? [];
      if (kind !== "blob" && kind !== "commit")
        throw new NotFetched("wrong_names", "something there is no file");
      const bytes = size === "-" ? 0 : Number(size);
      return { kind, isLink: mode === "120000", isProgram: mode === "100755", id, bytes, path };
    });
}

async function writtenOut(
  git: Git,
  folder: string,
  parts: readonly Part[],
  limits: Limits,
): Promise<void> {
  const blobs = parts.filter(({ kind }) => kind === "blob");
  const size = blobs.reduce((sum, { bytes }) => sum + bytes, 0);
  if (blobs.length > limits.files) throw new NotFetched("too_much", `${blobs.length} files`);
  if (size > limits.bytes) throw new NotFetched("too_much", `${size} bytes`);
  for (const { path } of parts) mustBeInside(path);
  const wanted = [...new Set(blobs.map(({ id }) => id))];
  const contents = contentsIn(
    await git(["cat-file", "--batch"], wanted.map((id) => `${id}\n`).join("")),
  );
  mkdirSync(folder, { mode: 0o700 });
  const put = (path: string, how: (place: string) => void): void => {
    try {
      how(join(folder, path));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "EEXIST" && code !== "ENOTDIR") throw error;
      // What lies here would not be what lies there.
      throw new NotFetched("wrong_names", `${path} has the name of another file on this disk`);
    }
  };
  // All folders first and all links last, so no way leads through a link. On many disks a link `A` and a folder `a` have one name, and a folder that is
  // made behind the link would be the one that it leads to. The look refuses each link that it meets.
  for (const { kind, path } of parts)
    put(path, (place) => {
      mkdirSync(kind === "commit" ? place : dirname(place), { recursive: true, mode: 0o700 });
    });
  for (const { id, path, isLink, isProgram } of blobs.toSorted(linksLast)) {
    const bytes = contents.get(id);
    if (bytes === undefined) throw new NotFetched("said_no", "git has not given every file");
    put(path, (place) => {
      if (isLink) symlinkSync(bytes.toString("utf8"), place);
      else writeFileSync(place, bytes, { flag: "wx", mode: isProgram ? 0o755 : 0o644 });
    });
  }
}

const linksLast = (a: Part, b: Part): number => Number(a.isLink) - Number(b.isLink);

/** A name that leads out of the folder, or into the store of git. git refuses such ones too (`fsckObjects`), and here nobody relies on it. */
function mustBeInside(path: string): void {
  const names = path.split("/");
  const isWrong = names.some(
    (name) => name === "" || name === "." || name === ".." || /^\.git[. ]*$/iu.test(name),
  );
  if (isWrong || path.includes("\0"))
    throw new NotFetched("wrong_names", `${path} leads out of its folder`);
}

/** `<id> blob <size>\n<bytes>\n`, one after the other. */
function contentsIn(said: Buffer): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  for (let at = 0; at < said.length; ) {
    const end = said.indexOf(0x0a, at);
    const [, id, size] =
      /^([0-9a-f]+) blob (\d+)$/u.exec(said.subarray(at, end).toString("latin1")) ?? [];
    if (end === -1 || id === undefined) break;
    const from = end + 1;
    found.set(id, said.subarray(from, from + Number(size)));
    at = from + Number(size) + 1;
  }
  return found;
}

type Git = (words: readonly string[], input?: string) => Promise<Buffer>;

const text = (bytes: Buffer): string => bytes.toString("utf8");

/** What git may do here. Each line stands before the command, so nothing that lies in a repository goes before it. */
const RULES: readonly string[] = [
  "protocol.allow=never",
  "protocol.https.allow=always",
  "protocol.ssh.allow=always",
  "http.followRedirects=false",
  "http.lowSpeedLimit=1000",
  "http.lowSpeedTime=20",
  "credential.helper=",
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.bigFileThreshold=4m",
  "fetch.fsckObjects=true",
  // Everything that comes is one file, so the limit of the system for one file is the limit of it all.
  "fetch.unpackLimit=1",
  "core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=20 -o ClearAllForwardings=yes -o ForwardAgent=no -o ForwardX11=no -o PermitLocalCommand=no",
];

function gitOf(
  store: string,
  room: string,
  { proxy, ca }: Company,
  signal: AbortSignal,
  limits: Limits,
): Git {
  const until = Date.now() + limits.ms;
  const rules = [...RULES, `http.proxy=${proxy === undefined ? "" : proxyText(proxy)}`];
  if (ca !== undefined) {
    const place = join(room, "certificates.pem");
    writeFileSync(place, `${ca.join("\n")}\n`, { mode: 0o600 });
    rules.push(`http.sslCAInfo=${place}`);
  }
  // Nothing else of the environment: a variable of git could name a program or another place.
  const env = {
    PATH: process.env.PATH,
    // curl would look for a password there (`.netrc`). ssh finds the keys of the person without it.
    HOME: room,
    TMPDIR: tmpdir(),
    LC_ALL: "C",
    ...(process.env.SSH_AUTH_SOCK === undefined
      ? {}
      : { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK }),
    // A store of git above this folder is none of its business.
    ...{ GIT_DIR: store, GIT_CEILING_DIRECTORIES: room },
    ...{ GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    ...{ GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" },
  };
  const before = rules.flatMap((rule) => ["-c", rule]);
  return (words, input) =>
    bounded([...before, ...words], {
      ...{ env, room, signal, input },
      ms: Math.max(1, until - Date.now()),
      bytes: limits.bytes,
    });
}

const proxyText = ({ host, port }: NonNullable<Company["proxy"]>): string =>
  `http://${host.includes(":") ? `[${host}]` : host}:${port}`;

interface Bounds {
  readonly env: NodeJS.ProcessEnv;
  readonly room: string;
  readonly signal: AbortSignal;
  readonly input: string | undefined;
  readonly ms: number;
  /** Of one file that it writes, and of what it says. */
  readonly bytes: number;
}

/** `ulimit -f` counts in blocks of 512 bytes. A file that would be longer ends git (SIGXFSZ). */
const LIMITED = 'ulimit -c 0 && ulimit -f "$1" && shift && exec git "$@"';
/** What git says between the bytes of the files. */
const BETWEEN = 4 << 20;
const MOST_SAID = 8_192;

/** Runs git in a group of its own, so that what it has started (`git-remote-https`, ssh) ends with it. */
function bounded(words: readonly string[], bounds: Bounds): Promise<Buffer> {
  const { env, room, signal, input, ms, bytes } = bounds;
  signal.throwIfAborted();
  const blocks = String(Math.ceil(bytes / 512));
  const child = spawn("/bin/sh", ["-c", LIMITED, "git", blocks, ...words], {
    ...{ env, cwd: room, detached: true },
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new Promise((done, fail) => {
    let why: Error | null = null;
    const end = (error: Error | null) => {
      why ??= error;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // intentionally ignored: it has ended already
      }
    };
    const stop = () => end(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => end(new NotFetched("too_long", "")), ms);
    const [out, said]: [Buffer[], Buffer[]] = [[], []];
    let [length, heard] = [0, 0];
    child.stdout.on("data", (piece: Buffer) => {
      length += piece.length;
      out.push(piece);
      if (length > bytes + BETWEEN) end(new NotFetched("too_much", `${length} bytes`));
    });
    child.stderr.on("data", (piece: Buffer) => {
      if (heard < MOST_SAID) said.push(piece);
      heard += piece.length;
    });
    // intentionally ignored: a git that says no does not read to the end, and its words say why
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
    child.once("error", (error) => end(error));
    child.once("close", (code, by) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (why !== null) fail(why);
      else if (code === 0) done(Buffer.concat(out));
      else fail(saidNo(Buffer.concat(said).toString("utf8"), by === "SIGXFSZ" || code === 153));
    });
  });
}

/** What git, curl and ssh say, and what it means for a person. The first one that fits counts. */
const MEANS: readonly (readonly [RegExp, Why])[] = [
  [/could not read (?:Username|Password)|Authentication failed/iu, "wants_password"],
  [/Host key verification failed/iu, "unknown_host"],
  [/unable to update url base from redirection|returned error: 30\d/iu, "moved"],
  [/couldn't find remote ref|not our ref|unadvertised object/iu, "no_such"],
];

/** The words can hold words of the other side (`remote: …`), so they are cut, and shown as the text of a stranger. */
function saidNo(words: string, isTooLarge: boolean): NotFetched {
  const own = words.split("\n").filter((line) => /^(?:fatal|error|ssh|Host key)\b/u.test(line));
  // What writes the files that come is a program of its own. When the limit ends that one, it says no word, and git has only this line.
  const isCut = own.length === 1 && /invalid index-pack output/u.test(own[0] ?? "");
  if (isTooLarge || isCut || /file too large|File size limit exceeded/iu.test(words))
    return new NotFetched("too_much", "");
  const said = (own.length === 0 ? words : own.join(" ")).trim().slice(0, 600);
  return new NotFetched(MEANS.find(([form]) => form.test(words))?.[1] ?? "said_no", said);
}
