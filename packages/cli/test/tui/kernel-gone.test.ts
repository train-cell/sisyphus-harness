/** The kernel ends in the middle of a task: the person is told, nothing is lost, and the next task finds a kernel again (plan H13). */
import { afterAll, afterEach, beforeAll, it, vi } from "vitest";
import {
  killKernel,
  removeHomeWithThisProgram,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { bash, Workshop } from "../support/workshop.ts";
import { pause, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

// Whole programs start here, and a busy computer takes its time.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
let shop: Workshop;
let at: Terminal | null = null;
let guard: ReturnType<typeof removeHomeWithThisProgram>;
beforeAll(async () => {
  shop = await Workshop.open();
  // The interface starts a kernel that would go on without it. With this it ends with the test.
  guard = removeHomeWithThisProgram(shop.at.home);
});
afterEach(async () => {
  await at?.close();
  await closeReplays();
});
afterAll(async () => {
  await shop.close();
  guard.stdin?.end();
});

it("is said, the run stays in its record, and the next task finds a kernel again", async () => {
  await shop.scene([bash("sleep 20; touch late"), says(text("Δεν φτάνω εδώ."))]);
  at = new Terminal(shop);
  await at.sees("no run yet");
  at.type("Κάνε κάτι πολύ αργό", KEY.enter);
  await at.sees("look closer");
  await pause(900);
  at.type("y");
  await at.seesNot("look closer");
  // On a busy computer the command begins late, and without one there is no end that nobody knows.
  await at.sees("… bash: sleep 20");
  await killKernel(shop.at.kernel);
  await at.sees(/the kernel has gone .*To go on with it: \/resume/);
  await at.sees("not known how it ended");
  at.save("kernel-gone");
  await closeReplays();
  await shop.modelSays([says(text("Εδώ είμαι πάλι."))]);
  at.type("/new", KEY.enter);
  await at.sees(/run has not ended/);
  at.save("kernel-back");
  at.type("Είσαι εδώ;", KEY.enter);
  await at.sees("Εδώ είμαι πάλι.");
  await at.sees("succeeded");
});
