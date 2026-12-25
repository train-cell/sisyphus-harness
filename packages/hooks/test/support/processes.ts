/** The processes of this computer, by the words that they were started with. */
import { spawnSync } from "node:child_process";

/** The words of all processes of a busy computer are more than the usual megabyte, and a part of them would hide one. */
const ALL_PROCESSES = 64 * 1024 * 1024;

/** The processes with a mark in their arguments. */
export function processesOf(mark: string): string[] {
  const { stdout } = spawnSync("/bin/ps", ["-Axo", "pid=,args="], {
    encoding: "utf8",
    maxBuffer: ALL_PROCESSES,
  });
  return stdout.split("\n").filter((line) => line.includes(mark));
}

/** A name that no other process has. */
export const mark = () => `mark-${process.pid}-${Math.random().toString(36).slice(2)}`;
