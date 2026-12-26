/**
 * The sessions of one editor connection, and the folders they may work in. A folder counts by its real path (a link is followed), and
 * it must be a folder of a project that this server was given. A session is known here once the server has opened it, which a session
 * of the kernel does by `session/new` or `session/load`.
 */
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, sep } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";

/** JSON-RPC: the parameters are not for this server. */
export const INVALID_PARAMS = -32602;
/** ACP: the session is not known here. */
export const NOT_FOUND = -32002;

/** A prompt that runs now: the signal ends it, and the run is the one of the kernel once the server has it. */
export interface ActiveTurn {
  readonly controller: AbortController;
  runId: string | null;
  /** The cancel of the run, when a cancel has asked the kernel for it. The prompt waits for it before it answers. */
  cancelled: Promise<void> | null;
}

export interface Session {
  readonly sessionId: string;
  /** The real path of the folder that the session works in. */
  readonly folder: string;
  active: ActiveTurn | null;
}

const invalid = (message: string): RequestError => new RequestError(INVALID_PARAMS, message);

/** The real path of a folder, in one spelling of its name. Throws when there is no folder. */
function folderAt(path: string): string {
  const real = realpathSync(path).normalize("NFC");
  if (!statSync(real).isDirectory()) throw new Error(`${path} is no folder`);
  return real;
}

export class Sessions {
  readonly #roots: readonly string[];
  readonly #sessions = new Map<string, Session>();

  constructor(roots: readonly string[]) {
    if (roots.length === 0) throw new Error("the server needs at least one project folder");
    this.#roots = roots.map((root) => folderAt(root));
  }

  /** The real path of a folder that a session may work in. Refused: a relative path, a missing folder, a file, a folder outside the projects. */
  folderOf(cwd: string): string {
    if (!isAbsolute(cwd)) throw invalid("the folder must be an absolute path");
    let folder: string;
    try {
      folder = folderAt(cwd);
    } catch {
      throw invalid("the folder does not exist or is not a folder");
    }
    const inside = this.#roots.some(
      (root) => folder === root || folder.startsWith(root.endsWith(sep) ? root : `${root}${sep}`),
    );
    if (!inside) throw invalid("the folder lies outside the projects of this server");
    return folder;
  }

  /** Opens a session of the kernel in this server. Opening it again keeps the one there is. */
  open(sessionId: string, folder: string): Session {
    const known = this.#sessions.get(sessionId);
    if (known !== undefined) return known;
    const session: Session = { sessionId, folder, active: null };
    this.#sessions.set(sessionId, session);
    return session;
  }

  find(sessionId: string): Session | undefined {
    return this.#sessions.get(sessionId);
  }

  /** The session, or a refusal: a session that was not opened here is not known. */
  get(sessionId: string): Session {
    const session = this.find(sessionId);
    if (session === undefined)
      throw new RequestError(NOT_FOUND, "no such session here; load it first");
    return session;
  }
}
