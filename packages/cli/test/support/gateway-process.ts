/**
 * `gateway` as a process of its own, with the environment that the test gives and nothing else (plan §13, H14). The test does not pass a
 * port into the program: the program makes its own, as the owner's command does. The first line of its output is its result.
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { onTestFinished } from "vitest";
import type { Workshop } from "./workshop.ts";

export const PROGRAM = resolve(import.meta.dirname, "../../src/bin.ts");

/** Starts `gateway` in the project of the workshop, until the test ends it with `stop`. `behind`: words that go before it, such as the ones of a wall. */
export async function startGatewayProcess(
  shop: Workshop,
  env: Record<string, string>,
  program = PROGRAM,
  behind: readonly string[] = [],
) {
  const [start = "", ...rest] = [...behind, process.execPath, program];
  const child = spawn(
    start,
    [...rest, "gateway", "--json", "--port", "0", "--hooks-port", "0", "--project", shop.root],
    // The played transport unless the test asks for another mode: a test that reaches the library mode has to say so.
    { cwd: shop.root, env: { ...process.env, APP_GATEWAY_MODE: "mock", ...shop.env, ...env } },
  );
  const ended = new Promise<number | null>((done) => child.once("close", done));
  let all = "";
  child.stdout.on("data", (piece) => {
    all += String(piece);
  });
  child.stderr.on("data", (piece) => {
    all += String(piece);
  });
  const first = await Promise.race([
    new Promise<Record<string, unknown>>((done) =>
      createInterface({ input: child.stdout }).once("line", (line) =>
        done(JSON.parse(line) as Record<string, unknown>),
      ),
    ),
    ended.then((code) => Promise.reject(new Error(`it ended with ${code}: ${all}`))),
  ]);
  const stop = (): Promise<number | null> => {
    child.kill("SIGTERM");
    return ended;
  };
  // A real SIGKILL: the process gets no chance to finish a write, a save or an acknowledgement.
  const kill = (): Promise<number | null> => {
    child.kill("SIGKILL");
    return ended;
  };
  onTestFinished(async () => {
    await stop();
  });
  return { first, stop, kill, said: () => all, pid: child.pid };
}
