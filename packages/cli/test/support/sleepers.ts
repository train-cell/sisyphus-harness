/** The processes that a stand-in has started, each with a time that no other program of this computer sleeps. */
import { execFileSync } from "node:child_process";

const listed = (columns: string): readonly string[] =>
  execFileSync("/bin/ps", ["-axo", columns], { encoding: "utf8", maxBuffer: 16 << 20 }).split("\n");

/** The process groups of those that sleep so long. */
export const groupsOf = (...seconds: readonly string[]): readonly number[] =>
  listed("pgid=,command=").flatMap((line) => {
    const [, group, command] = /^\s*(\d+)\s+(.*?)\s*$/.exec(line) ?? [];
    return seconds.some((time) => command === `sleep ${time}`) ? [Number(group)] : [];
  });
/** The group of this test itself. */
export const ownGroup = (): number | undefined => {
  const mine = listed("pid=,pgid=").map((line) => line.trim().split(/\s+/).map(Number));
  return mine.find(([pid]) => pid === process.pid)?.[1];
};

export const sleepers = (...seconds: readonly string[]): readonly string[] =>
  listed("command=")
    // The whole command, because an editor or a shell can have the words of this test in its own.
    .filter((line) => seconds.some((time) => line.trim() === `sleep ${time}`));
