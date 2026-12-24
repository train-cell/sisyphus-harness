/** The processes that a stand-in has started, each with a time that no other program of this computer sleeps. */
import { execFileSync } from "node:child_process";

export const sleepers = (...seconds: readonly string[]): readonly string[] =>
  execFileSync("/bin/ps", ["-axo", "command="], { encoding: "utf8", maxBuffer: 16 << 20 })
    .split("\n")
    // The whole command, because an editor or a shell can have the words of this test in its own.
    .filter((line) => seconds.some((time) => line.trim() === `sleep ${time}`));
