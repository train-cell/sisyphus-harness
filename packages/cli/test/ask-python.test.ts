/**
 * A program of the engine that is told to end (plan §13): it is waited for as long as it may take and no longer, also when it does not listen, and also
 * when something that it has started lives on and holds its output open. The programs are real ones, written here in a few lines of Python.
 */
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Answered, askPython } from "../src/trials/python.ts";

/** The programs that a test leaves on purpose. They are ours, and each one ends here by its own number. */
const kept: number[] = [];
afterEach(() => {
  for (const pid of kept.splice(0)) process.kill(pid, "SIGKILL");
});

/** Starts it, and gives a stop, its answer and the first line that it says: the numbers of the program that it has started and of itself. */
async function started(code: string, graceMs: number) {
  const stopping = new AbortController();
  const said = Promise.withResolvers<string>();
  const answer: Promise<Answered> = askPython({
    args: ["-c", code],
    io: {
      ...{ stdin: process.stdin, stdout: process.stdout, stderr: process.stderr },
      ...{ env: process.env, cwd: process.cwd(), interrupted: stopping.signal },
    },
    graceMs,
    onLine: said.resolve,
  });
  const line = await said.promise;
  const [pid = 0, own = 0] = line.split(" ").map(Number);
  kept.push(pid);
  return { answer, line, pid, own, stop: () => stopping.abort() };
}

/** `sleep` has the output of the program, and it does not listen to SIGTERM, because a signal that is ignored stays so in a new program. */
const SLEEPS = `
import os, signal, subprocess, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
child = subprocess.Popen(["sleep", "300"])
print(child.pid, os.getpid(), file=sys.stderr, flush=True)
`;

describe("a program that is told to end", () => {
  it("and does not listen is killed after its time, also when what it has started holds its output open", async () => {
    const { answer, line, pid, stop } = await started(`${SLEEPS}time.sleep(300)`, 200);
    stop();
    expect(await answer).toEqual({ code: null, out: "", err: `${line}\n` });
    // It lives, so the output was still open when the answer came.
    expect(process.kill(pid, 0)).toBe(true);
  }, 20_000);

  it("and ends is waited for no longer than for its last words", async () => {
    const listens = `
def end(*_):
    print("the last words", file=sys.stderr, flush=True)
    sys.exit(130)
signal.signal(signal.SIGTERM, end)
print(child.pid, os.getpid(), file=sys.stderr, flush=True)
time.sleep(300)
`;
    const { answer, line, stop } = await started(
      `${SLEEPS.replace(/print.*\n/u, "")}${listens}`,
      60_000,
    );
    stop();
    expect(await answer).toEqual({ code: 130, out: "", err: `${line}\nthe last words\n` });
  }, 20_000);

  it("after it has ended by itself is not waited for", async () => {
    const { answer, line, own, stop } = await started(SLEEPS, 60_000);
    const isThere = () => {
      try {
        return process.kill(own, 0);
      } catch {
        // intentionally ignored: there is no such program any more, and that is the answer
        return false;
      }
    };
    await expect.poll(isThere).toBe(false);
    stop();
    expect(await answer).toEqual({ code: 0, out: "", err: `${line}\n` });
  }, 20_000);
});

/** The desktop app and a job of the system start the harness with a short PATH, and the judge of a change does its tasks with Node. */
describe("where its programs are", () => {
  const nodeWith = async (env: NodeJS.ProcessEnv): Promise<string> => {
    const { out } = await askPython({
      args: ["-c", 'import shutil; print(shutil.which("node"))'],
      io: {
        ...{ stdin: process.stdin, stdout: process.stdout, stderr: process.stderr },
        ...{ env, cwd: process.cwd(), interrupted: new AbortController().signal },
      },
      env,
    });
    return out.trim();
  };

  it("the Node of the harness is found when the PATH has none", async () => {
    expect(realpathSync(await nodeWith({ PATH: "/usr/bin:/bin" }))).toBe(
      realpathSync(process.execPath),
    );
    expect(realpathSync(await nodeWith({}))).toBe(realpathSync(process.execPath));
  });

  it("the one of the person comes first", async () => {
    const own = mkdtempSync(join(tmpdir(), "own-node-"));
    symlinkSync("/usr/bin/true", join(own, "node"));
    expect(await nodeWith({ PATH: `${own}:/usr/bin:/bin` })).toBe(join(own, "node"));
    rmSync(own, { recursive: true });
  });
});
