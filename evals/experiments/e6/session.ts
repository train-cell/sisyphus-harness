/**
 * One conversation of the person of the pilot: the command `run` in their project, with their home, whose kernel runs already, and with a
 * played model. It reads the conversation as JSON and prints one line: how the run ended, what it said and what the model was asked for.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { egressChildEnv, installEgressGuard } from "../../../packages/testkit/src/index.ts";
import { runProduct } from "../lib/product.ts";
import { asked, type Player, play, toItsEnd } from "./played.ts";

interface Session {
  /** The short name of the home. */
  readonly home: string;
  readonly project: string;
  readonly goal: string;
  readonly options: readonly string[];
  readonly player: Player;
}

await toItsEnd("session", async (opened, signal) => {
  const { home, project, goal, options, player } = await asked<Session>();
  const server = await play(player, home);
  opened.push(() => server.close());
  // Whatever the program or a program of its own tries to reach outside of this computer is stopped, and counted.
  const place = mkdtempSync(join(tmpdir(), "pilot-talk-"));
  opened.push(async () => rmSync(place, { recursive: true, force: true }));
  const reach = { allowLoopbackPorts: "all", reportFile: join(place, "outgoing.jsonl") } as const;
  const guard = installEgressGuard(reach);
  opened.push(async () => guard.uninstall());
  const { exit, result, notes } = await runProduct(
    ["run", "-", "--json", "--no-servers", ...options],
    {
      goal,
      // The person has their own environment, with their own home, and only the way out is watched.
      env: { ...process.env, ...egressChildEnv(reach), APP_HOME: home },
      cwd: project,
      signal,
    },
  );
  const { calls } = server;
  const requests = calls.length;
  const gaps = calls.filter(({ is_recorded }) => !is_recorded).length;
  const is_told = calls.some((call) => call.is_told);
  const last = server.last();
  const outgoing = guard.takeAttempts().map(({ kind, host }) => `${kind} ${host}`);
  const said = { exit, result, notes, requests, gaps, is_told, last, outgoing };
  process.stdout.write(`${JSON.stringify(said)}\n`);
});
