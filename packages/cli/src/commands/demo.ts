/** `demo`: a whole task from the first word to the receipt, with recorded answers in the place of a model (plan H12, H14:P0). */
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { NotAvailable } from "../errors.ts";
import { kernelBinary } from "../kernel.ts";

export const demo: Command = {
  name: "demo",
  places: [],
  options: { offline: { type: "boolean" } },
  summary:
    "a whole task on projects that are made for it, without a model, an account or a network",
  help: `It makes a temporary home with small projects, gives a Greek task there, and lets a judge look at what came out. Your files, your
settings and your keys are neither read nor changed. The answers are recorded: it shows how the program works and not how good a model is.
  --offline       the same. There is no other demo`,
  async run({ io, output, look }) {
    const binary = kernelBinary(io.env);
    if (binary === null)
      throw new NotAvailable(
        `the kernel is not there. In a checkout build it with: cargo build --release -p harness-kernel. ${BRAND.command} doctor says more`,
      );
    // Only this command needs them, and every other one starts faster without.
    const [{ playDemo }, { demoExit, NOTICE, demoText, demoValue }] = await Promise.all([
      import("../demo/play.ts"),
      import("../demo/report.ts"),
    ]);
    const isRead = output.form === "human";
    if (isRead) output.note(NOTICE);
    const report = await playDemo({
      binary,
      interrupted: io.interrupted,
      ...(isRead ? { tell: (text: string) => void io.stderr.write(text) } : {}),
    });
    output.result(demoValue(report), () => `\n${demoText(report, look)}`);
    return demoExit(report);
  },
};
