/**
 * The server for editors (plan H9): the Agent Client Protocol, as an editor speaks it with the program that it has started. It knows folders,
 * conversations and prompts. How a run is worked and what a conversation held is the caller's: `work` and `load` are the program's own way,
 * so an editor gets no way of its own.
 */
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  agent,
  type ContentBlock,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type StopReason,
  type Stream,
} from "@agentclientprotocol/sdk";
import { oneLine } from "@harness/tools/text";
import { EditorView } from "./editor.ts";
import { folderAt, INVALID_PARAMS, type Session, Sessions } from "./sessions.ts";
import type { Words } from "./words.ts";

/** The most text that one prompt may carry, in bytes. A larger prompt is refused, not cut. */
export const MAX_PROMPT_BYTES = 64 * 1024;
/** What an editor may send at once. Nothing that this server takes is larger than a prompt. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

export interface Prompt {
  readonly sessionId: string;
  /** The real path of the folder of the conversation. */
  readonly folder: string;
  readonly text: string;
  readonly signal: AbortSignal;
  readonly editor: EditorView;
}

export interface AcpOptions {
  /** What the editor calls this program. */
  readonly info: { readonly name: string; readonly title: string; readonly version: string };
  readonly words: Words;
  /** Every conversation of this server works in this folder or below it. */
  readonly root: string;
  /** Works a prompt to its end. When the signal ends, so does the work, and what it says then does not count. */
  readonly work: (prompt: Prompt) => Promise<StopReason>;
  /** Shows a conversation of before, until the signal ends. It refuses one that is not of an editor or not of this folder. */
  readonly load: (place: Omit<Prompt, "text">) => Promise<void>;
  /** Why something went wrong, for the person at the editor. */
  readonly why: (error: unknown) => string;
}

export interface AcpServer {
  /** Ends when the editor has gone: with null, or with the reason why this server could not listen any more. */
  readonly closed: Promise<string | null>;
  /** Stops every prompt, and whatever is being shown, and waits until each has come to its end. */
  close(): Promise<void>;
}

const refused = (message: string): RequestError => new RequestError(INVALID_PARAMS, message);

/** A place that the person has named in their text: a file as its path, which is all that the model gets of it, and anything else as it came. */
function placeIn(uri: string): string {
  try {
    return uri.startsWith("file:") ? fileURLToPath(uri) : uri;
  } catch {
    throw refused("a link of the prompt leads to no file of this computer");
  }
}

function textIn(blocks: readonly ContentBlock[]): string {
  let text = "";
  let isAfterText = false;
  for (const block of blocks) {
    if (block.type === "text") text += `${isAfterText ? "\n" : ""}${block.text}`;
    // An editor cuts the text where the person has named a file, so what follows belongs to the same line.
    else if (block.type === "resource_link") text += `\`${placeIn(block.uri)}\``;
    else throw refused(`this server takes text and links in a prompt, not ${block.type}`);
    isAfterText = block.type === "text";
  }
  if (text.trim() === "") throw refused("a prompt needs some text");
  if (Buffer.byteLength(text) > MAX_PROMPT_BYTES)
    throw refused("the prompt is too large for one turn. Put the text into a file and name it");
  return text;
}

/** The MCP servers of the settings of an editor. They would run outside of every sandbox, and no person has allowed them. */
const namesOf = (servers: readonly { readonly name: string }[]): readonly string[] =>
  servers.map(({ name }) => oneLine(name, 80));

export function serveEditor(options: AcpOptions, stream: Stream): AcpServer {
  const { info, words, work, load, why } = options;
  const sessions = new Sessions(folderAt(options.root));
  const working = new Set<Promise<unknown>>();
  /** Conversations of before that are being shown now. */
  const loading = new Set<string>();
  const stop = new AbortController();
  const app = agent({ name: info.name });

  app.onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentInfo: info,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
    },
    authMethods: [],
  }));

  app.onRequest(methods.agent.session.new, ({ params }) => {
    const folder = sessions.folderOf(params.cwd);
    // The kernel gets the conversation with its first run, so nothing is kept of one in which nobody has said a word.
    const sessionId = `session-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    sessions.open(sessionId, folder).leftOut = namesOf(params.mcpServers);
    return { sessionId };
  });

  /** Counts a work that `close` waits for. */
  async function counted<Value>(work: Promise<Value>): Promise<Value> {
    working.add(work);
    try {
      return await work;
    } finally {
      working.delete(work);
    }
  }

  /** One thing at a time happens in a conversation, or what it shows stands there mixed. */
  function mustRest(sessionId: string): void {
    if (stop.signal.aborted) throw refused("this server is closing");
    if (sessions.find(sessionId)?.active != null)
      throw refused("a prompt of this session is still running");
    if (loading.has(sessionId)) throw refused("this session is still being shown");
  }

  app.onRequest(methods.agent.session.load, async ({ params, client }) => {
    const { sessionId } = params;
    const folder = sessions.folderOf(params.cwd);
    mustRest(sessionId);
    const editor = new EditorView(client, sessionId, words);
    loading.add(sessionId);
    try {
      await counted(load({ sessionId, folder, editor, signal: stop.signal }));
    } catch (error) {
      throw errorOf(error);
    } finally {
      loading.delete(sessionId);
    }
    sessions.open(sessionId, folder).leftOut = namesOf(params.mcpServers);
    return {};
  });

  app.onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    mustRest(session.sessionId);
    const text = textIn(params.prompt);
    const editor = new EditorView(client, session.sessionId, words);
    if (session.leftOut.length > 0) editor.note(words.leftOut(session.leftOut.join(", ")));
    session.leftOut = [];
    const { sessionId, folder } = session;
    return { stopReason: await counted(turn(session, { sessionId, folder, text, editor })) };
  });

  app.onNotification(methods.agent.session.cancel, ({ params }) => {
    sessions.find(params.sessionId)?.active?.abort();
  });

  async function turn(session: Session, prompt: Omit<Prompt, "signal">): Promise<StopReason> {
    const cancel = new AbortController();
    session.active = cancel;
    const signal = AbortSignal.any([cancel.signal, stop.signal]);
    try {
      const reason = await work({ ...prompt, signal });
      return signal.aborted ? "cancelled" : reason;
    } catch (error) {
      if (signal.aborted) return "cancelled";
      throw errorOf(error);
    } finally {
      prompt.editor.closeCalls();
      session.active = null;
    }
  }

  const errorOf = (error: unknown): RequestError =>
    error instanceof RequestError ? error : new RequestError(-32603, why(error));

  const connection = app.connect(stream);
  return {
    closed: connection.closed.then(() => {
      const { name } = connection.signal.reason as Error;
      return name === "MessageTooLargeError" ? words.tooLarge : null;
    }),
    async close() {
      stop.abort();
      // intentionally ignored: each of them has told its own error to the editor
      await Promise.allSettled(working);
      connection.close();
    },
  };
}
