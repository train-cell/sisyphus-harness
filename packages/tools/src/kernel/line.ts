/** Both ways between this process and a program that the kernel holds for a run: a language server, or a server of tools that gets a key. */
import { KernelClient, KernelError } from "@harness/protocol";
import { ToolError } from "../errors.ts";

/** The two directions of a program that talks. */
export interface Line {
  send(bytes: Buffer): Promise<void>;
  /** What it has said, which can be nothing for a while. `why` is there when nothing more will come. */
  receive(): Promise<{ readonly bytes: Buffer; readonly why: string | null }>;
  /** Closes its input, and most programs end then. One that gets a key is ended by the second call. */
  close(): Promise<void>;
}

/** One that has a connection to the kernel of its own. */
export interface KernelLine extends Line {
  /** Gives up the connection. The program ends with its run, or a while after nobody has asked it anything. */
  drop(): void;
}

export interface LineOptions {
  readonly appHome: string;
  readonly runId: string;
  /** For everything but listening. */
  readonly speaker: Pick<KernelClient, "call">;
  /** Starts the program. */
  readonly begin: (speaker: Pick<KernelClient, "call">) => Promise<{ readonly server_id: string }>;
}

const LISTEN_MS = 25_000;
/** One request carries so many bytes. */
const PIECE_BYTES = 256 << 10;

export async function lineTo({ appHome, runId, speaker, begin }: LineOptions): Promise<KernelLine> {
  // A connection gives one answer after the other. The one that listens is busy all the time.
  const listener = await KernelClient.connect({ appHome, as: "system" });
  try {
    const { server_id } = await asTool(begin(speaker));
    const about = { run_id: runId, server_id };
    return {
      send: async (bytes) => {
        for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
          const send_hex = bytes.subarray(at, at + PIECE_BYTES).toString("hex");
          await asTool(speaker.call("codeidx.talk_server", { ...about, send_hex }));
        }
      },
      receive: async () => {
        const params = { ...about, wait_ms: LISTEN_MS };
        const options = { deadlineMs: LISTEN_MS + 15_000 };
        const said = await asTool(listener.call("codeidx.talk_server", params, options));
        const why = said.has_ended ? (said.why ?? "it has ended") : null;
        if (why !== null) listener.close();
        return { bytes: Buffer.from(said.data_hex, "hex"), why };
      },
      close: async () => {
        await asTool(speaker.call("codeidx.talk_server", { ...about, stop: true }));
      },
      drop: () => listener.close(),
    };
  } catch (error) {
    listener.close();
    throw error;
  }
}

/** The refusal of the kernel as the error of a tool. No question here changes anything. */
export async function asTool<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
    const { text } = error.details;
    throw new ToolError(error.code, typeof text === "string" ? text : error.message, "none");
  }
}
