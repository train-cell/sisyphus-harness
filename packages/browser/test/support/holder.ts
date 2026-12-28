/**
 * A program that has a browser and does nothing more, so that a test can kill it: `node holder.ts FOLDER URL`. It says `ready` and the folder
 * of the profile, or the problem. Its resolver knows every name as 127.0.0.1 (stands in: the name server of the world).
 */
import { BrowserError, BrowserRun } from "../../src/index.ts";

const [folder = "", url = ""] = process.argv.slice(2);
try {
  const run = await BrowserRun.open({
    ...{ folder, allowed: { loopback: true, privateNetworks: false }, mayReach: () => true },
    ...{ signal: new AbortController().signal, resolve: async () => ["127.0.0.1"] },
  });
  const { ok } = await run.navigate(url);
  process.on("SIGINT", () => {
    void run.close().then(() => process.stdout.write("closed by itself\n", () => process.exit(7)));
  });
  process.stdout.write(`ready ${ok} ${run.profile}\n`);
  setInterval(() => undefined, 60_000);
} catch (error) {
  const problem = error instanceof BrowserError ? error.problem : "other";
  process.stdout.write(`${problem}: ${(error as Error).message}\n`);
}
