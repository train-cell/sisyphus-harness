/** The memory of a program and of everything that it has started. */
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const EVERY_MS = 200;

/** Looks at all programs below `root` again and again. The value is the most that they held together at one moment, in MB. */
export function watchMemory(root: number): () => Promise<number> {
  let [most, isOver] = [0, false];
  const watching = (async () => {
    while (!isOver) {
      const { stdout } = await run("ps", ["-axo", "pid=,ppid=,rss="], { maxBuffer: 16 << 20 });
      most = Math.max(most, below(root, stdout));
      await sleep(EVERY_MS);
    }
  })();
  return async () => {
    isOver = true;
    await watching;
    return Math.round(most / 1_024);
  };
}

function below(root: number, listed: string): number {
  const children = new Map<number, { readonly pid: number; readonly kilobytes: number }[]>();
  for (const line of listed.trim().split("\n")) {
    const [pid = 0, parent = 0, kilobytes = 0] = line.trim().split(/\s+/).map(Number);
    children.set(parent, [...(children.get(parent) ?? []), { pid, kilobytes }]);
  }
  const sum = (parent: number): number =>
    (children.get(parent) ?? []).reduce((all, { pid, kilobytes }) => all + kilobytes + sum(pid), 0);
  return sum(root);
}
