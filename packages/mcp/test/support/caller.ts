/** Another agent, as far as a server can tell: the client library with a program that it has started, or with two streams. */
import type { Readable, Writable } from "node:stream";
import {
  type CallToolResult,
  McpClient,
  PipeTransport,
  StdioTransport,
} from "@earendil-works/pi-mcp";

const client = () => new McpClient({ name: "other-agent", version: "1.0.0" });

/** Starts a program and greets it. */
export async function callerOf(program: {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  readonly cwd: string;
}): Promise<{ readonly client: McpClient; readonly pid: number; said(): string }> {
  const transport = new StdioTransport({ ...program, inheritEnv: false, closeTimeoutMs: 20_000 });
  const one = client();
  try {
    await one.connect(transport);
  } catch (error) {
    // What the program has written says why it is not there.
    throw new Error(`${(error as Error).message}\n${transport.stderr}`);
  }
  return { client: one, pid: transport.pid ?? 0, said: () => transport.stderr };
}

/** Greets a server that reads `input` and writes `output`. */
export async function callerOver(input: Writable, output: Readable): Promise<McpClient> {
  const one = client();
  const { promise: exited, resolve } = Promise.withResolvers<void>();
  await one.connect(
    new PipeTransport({
      async open({ onStdout }) {
        output.on("data", onStdout);
        return {
          write: (data) => void input.write(data),
          // A program ends when nobody writes to it any more.
          closeStdin: () => void input.end(resolve),
          close: () => resolve(),
          exited,
        };
      },
    }),
  );
  return one;
}

/** What a tool has answered, as the values of its result. */
export const valuesOf = ({ structuredContent }: CallToolResult): Record<string, unknown> =>
  (structuredContent ?? {}) as Record<string, unknown>;
