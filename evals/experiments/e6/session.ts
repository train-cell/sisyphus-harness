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
  readonly options: readonly string[];
  readonly player: Player;
}

await toItsEnd("session", async (opened, signal) => {
  const { home, project, goal, options, player } = await asked<Session>();
  const server = await play(player, home);
  opened.push(() => server.close());
  const { exit, result, notes } = await runProduct(
    ["run", "-", "--json", "--no-servers", ...options],
    { goal, env: { ...process.env, APP_HOME: home }, cwd: project, signal },
  );
  const { calls } = server;
  const requests = calls.length;
  const gaps = calls.filter(({ is_recorded }) => !is_recorded).length;
  const is_told = calls.some((call) => call.is_told);
  const last = server.last();
  const said = { exit, result, notes, requests, gaps, is_told, last };
  process.stdout.write(`${JSON.stringify(said)}\n`);
});
