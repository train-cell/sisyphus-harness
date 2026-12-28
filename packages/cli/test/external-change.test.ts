/**
 * Two changes of `config/external.json` at the same moment (edge case row 8 of the rivals' fixes, the same class as row 7: a change of
 * a person's file that another one wrote over). `external on` asks the person first, and only then writes the file, so the change must
 * read the file inside its own turn: what the other one has written meanwhile is kept. A real kernel holds the turn.
 */
import { EXTERNAL_WORKERS } from "@harness/orchestrator";
import { afterAll, describe, expect, it } from "vitest";
import { killKernel, removeHomes } from "../../protocol/test/client/support/real-kernel.ts";
import { kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { changeExternal, readExternal, type SwitchedOn } from "../src/team/external-file.ts";

afterAll(() => removeHomes());

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const MINE: SwitchedOn = { program: "/usr/bin/one", minutes: 20, agreed: "2026-12-24" };

describe("two changes of the external workers at the same moment", () => {
  it("keep each other's worker: each one begins from what is written when its turn has begun", async () => {
    const at = await kernelHome();
    try {
      const [first, second] = EXTERNAL_WORKERS;
      if (first === undefined || second === undefined) throw new Error("two workers are needed");
      const door = { appHome: at.home, system: async () => at.system };
      // Each change waits a moment after it has read the file, so the other one reads it too, before anything is written.
      await Promise.all([
        changeExternal(door, async (file) => {
          await pause(100);
          return new Map([...file, [first, MINE]]);
        }),
        changeExternal(door, async (file) => {
          await pause(100);
          return new Map([...file, [second, MINE]]);
        }),
      ]);
      expect([...(await readExternal(at.home)).keys()].sort()).toEqual([first, second].sort());
    } finally {
      at.system.close();
      at.owner.close();
      await killKernel(at.kernel);
    }
  }, 60_000);
});
