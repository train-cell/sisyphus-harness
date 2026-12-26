/**
 * The conversations of one editor, and the folders in which they may work. A folder counts by its real path (a link is followed), and it must be
 * the project of this server or a folder in it. A conversation is known here once this server has opened it (`session/new`, `session/load`).
 */
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, sep } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";
import type { ModeName } from "./words.ts";

/** JSON-RPC: the parameters are not for this server. */
export const INVALID_PARAMS = -32602;
/** ACP: the session is not known here. */
export const NOT_FOUND = -32002;

export interface Session {
  readonly sessionId: string;
  /** The real path of the folder that the session works in. */
  readonly folder: string;
  /** What its next prompt may do. */
  mode: ModeName;
  /** Ends the prompt that works now. */
  active: AbortController | null;
  /** MCP servers that the editor has named and that do not start. The person hears of them with the next prompt. */
  leftOut: readonly string[];
}

const invalid = (message: string): RequestError => new RequestError(INVALID_PARAMS, message);

/** The real path of a folder, in one spelling of its name. Throws when there is no folder. */
export function folderAt(path: string): string {
  const real = realpathSync(path).normalize("NFC");
  if (!statSync(real).isDirectory()) throw new Error(`${path} is no folder`);
  return real;
}

export class Sessions {
  readonly #root: string;
  readonly #sessions = new Map<string, Session>();

  constructor(root: string) {
    this.#root = root;
  }

  /** The real path of a folder that a session may work in. Refused: a relative path, a missing folder, a file, a folder outside of the project. */
  folderOf(cwd: string): string {
    if (!isAbsolute(cwd)) throw invalid("the folder must be an absolute path");
    let folder: string;
    try {
      folder = folderAt(cwd);
    } catch {
      throw invalid("the folder does not exist or is not a folder");
    }
    if (folder !== this.#root && !folder.startsWith(`${this.#root}${sep}`))
      throw invalid("the folder lies outside of the project of this server");
    return folder;
  }

  /** Opens a session of the kernel in this server. Opened again, it works in the folder of now. Nothing works in it then. */
  open(sessionId: string, folder: string, mode: ModeName): Session {
    const session: Session = { sessionId, folder, mode, active: null, leftOut: [] };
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
