/** A question that waited when the kernel died: the run goes on without it and ends (plan H1, §6.2). The kernel is really killed. */
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { killKernel, startKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

afterEach(closeReplays);

/** A run whose kernel is killed while its question waits, and another kernel of the same home. */
async function killedAtQuestion(
  keepsSecrets: boolean,
  asks: unknown,
  act: (shop: Workshop, run: { run_id: string; session_id: string }) => Promise<void>,
): Promise<void> {
  const shop = await Workshop.open({ keepsSecrets });
  let { kernel } = shop.at;
  try {
    await shop.scene([asks, says(text("Έτοιμο."))]);
    const going = shop.cli(["run", "Κάνε το", "--wait-minutes", "5"]);
    await shop.questionCode();
    const { runs } = await shop.at.system.call("run.list", { limit: 5 });
    await killKernel(kernel);
    expect((await going).exit).not.toBe(0);
    kernel = await startKernel(shop.at.home);
    await act(shop, runs[0] ?? { run_id: "", session_id: "" });
  } finally {
    await killKernel(kernel);
    await shop.close();
  }
}

describe("a question that waited when the kernel was killed", () => {
  it.each([
    ["a command", bash("touch made.txt")],
    ["a change of a file", writes("made.txt", "x\n")],
  ])("is closed as no yes, and the run ends well: %s", async (_, asks) => {
    await killedAtQuestion(true, asks, async (shop, { run_id }) => {
      const again = await shop.cli(["resume", run_id]);
      expect(again.exit, again.err).toBe(0);
      expect(again.err).toContain("an old question is closed with a no");
      expect(existsSync(shop.inProject("made.txt"))).toBe(false);
      const { approvals, run } = await shop.at.system.call("run.review", { run_id });
      expect(run.state).toBe("succeeded");
      expect(approvals).toMatchObject({ questions: [], tampered: [] });
      expect(approvals.answers.filter(({ status }) => status === "approved")).toEqual([]);
    });
  });

  // A kernel for tests keeps its key in its memory, so the next one cannot read the seal. A person gets there when the key is gone from the keychain.
  it("cannot be closed when the key of its seal is gone: the person hears that, and the way on works", async () => {
    await killedAtQuestion(false, bash("touch made.txt"), async (shop, { run_id, session_id }) => {
      const again = await shop.cli(["resume", run_id]);
      expect(again.exit).toBe(3);
      const said = again.err.replaceAll("\n", " ");
      expect(said).toContain("this kernel cannot read it any more");
      expect(said).toContain(`cancel ${run_id.slice(4, 16)}`);
      expect(said).toContain(`run --session ${session_id}`);
      expect(existsSync(shop.inProject("made.txt"))).toBe(false);
      expect((await shop.cli(["cancel", run_id])).exit).toBe(0);
      await shop.modelSays([says(text("Πάμε."))]);
      const next = await shop.cli(["run", "--session", session_id, "Συνέχισε"]);
      expect(next.exit, next.err).toBe(0);
    });
  });
});
