/**
 * One conversation of the person of the pilot: the command `run` in their project, with their home, whose kernel runs already, and with a
 * played model. It reads the conversation as JSON and prints one line: how the run ended, what it said and what the model was asked for.
 */
import { runProduct } from "../lib/product.ts";
import { asked, type Player, play, toItsEnd } from "./played.ts";

interface Session {
  /** The short name of the home. */
  readonly home: string;
  readonly project: string;
  readonly goal: string;
  readonly checks: readonly string[];
  readonly options: readonly string[];
  readonly player: Player;
}

await toItsEnd("session", async (opened, signal) => {
  const { home, project, goal, checks, options, player } = await asked<Session>();
  const server = await play(player, home);
  opened.push(() => server.close());
  const { exit, result, notes } = await runProduct(
    [
      ...["run", "-", "--json", "--mode", "accept-edits", "--no-servers"],
      ...checks.flatMap((command) => ["--check", command]),
      ...options,
    ],
    { goal, env: { ...process.env, APP_HOME: home }, cwd: project, signal },
  );
  const { calls } = server;
  const requests = calls.length;
  const gaps = calls.filter(({ is_recorded }) => !is_recorded).length;
  process.stdout.write(`${JSON.stringify({ exit, result, notes, requests, gaps })}\n`);
});
