/** A command that turns a folder of the project into a link and back all the time, as fast as the disk lets it: a program of its own. */
import { spawn } from "node:child_process";
import { once } from "node:events";

const FLIP = `
  const { renameSync, rmSync, symlinkSync, unlinkSync } = require("node:fs");
  const [folder, other] = process.argv.slice(1);
  process.stdout.write("began");
  process.stdin.on("end", () => process.exit(0)).resume();
  const flip = () => {
    for (let round = 0; round < 50; round += 1) {
      renameSync(folder, folder + ".kept");
      try {
        symlinkSync(other, folder);
        unlinkSync(folder);
        renameSync(folder + ".kept", folder);
      } catch {
        // Whoever writes has made the folder anew in between.
        for (let isBack = false; !isBack; ) {
          rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
          try {
            renameSync(folder + ".kept", folder);
            isBack = true;
          } catch {}
        }
      }
    }
    setImmediate(flip);
  };
  flip();`;

export interface Flipper {
  readonly isWorking: () => boolean;
  /** Ends it, with the folder in its place. */
  readonly stop: () => Promise<void>;
}

/** `folder` is a link to `other` again and again, from now on. */
export async function flipping(folder: string, other: string): Promise<Flipper> {
  const child = spawn(process.execPath, ["-e", FLIP, folder, other]);
  const exited = once(child, "exit");
  await once(child.stdout, "data");
  return {
    isWorking: () => child.exitCode === null,
    stop: async () => {
      child.stdin.end();
      await exited;
    },
  };
}
