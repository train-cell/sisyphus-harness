#!/usr/bin/env node
/** Starts the program with the real terminal around it. */
import process from "node:process";
import { keepCode } from "./code-cache.ts";

keepCode(process.env, process.argv.slice(2));
// Only what is loaded from here on comes out of the cache.
const { main } = await import("./main.ts");
const { parentOf } = await import("./daemon/wake-message.ts");

const interrupt = new AbortController();
let isAsked = false;
const onCtrlC = () => {
  // The second time nobody waits any more. The run itself is safe: its record is with the kernel.
  if (isAsked) process.exit(130);
  isAsked = true;
  interrupt.abort();
};
process.on("SIGINT", onCtrlC);
process.on("SIGTERM", () => interrupt.abort());

process.exitCode = await main(process.argv.slice(2), {
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  env: process.env,
  cwd: process.cwd(),
  interrupted: interrupt.signal,
  interrupt: onCtrlC,
  ...parentOf(process),
});
// An open standard input would keep the program.
process.stdin.unref?.();
