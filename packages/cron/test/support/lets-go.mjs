/** A program that starts a worker which goes on for a while, lets go of it as soon as it works, and ends. Its own end is what the test waits for. */
import { existsSync } from "node:fs";
import { ProcessWorker } from "../../src/worker.ts";

const [program, folder, pidFile] = process.argv.slice(2);
const worker = new ProcessWorker({ command: [process.execPath, program], env: {} });
const contract = { goal: `stubborn ${pidFile}`, project: { root: folder } };
const run = worker.start({
  ...{ format: "cron_work/1", contract, model_profile: "small" },
  ...{ worktree: null, repo_root: folder },
});
while (!existsSync(pidFile)) await new Promise((done) => setTimeout(done, 20));
run.letGo();
