/** `demo`: a whole task from the first word to the receipt, with recorded answers in the place of a model (plan H12, H14:P0). */
import { BRAND } from "@harness/protocol";
import { numberOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { languageOf } from "../history/language.ts";
import { kernelBinary } from "../kernel.ts";

export const demo: Command = {
  name: "demo",
  places: [],
  options: {
    offline: { type: "boolean" },
    studio: { type: "boolean" },
    greek: { type: "boolean" },
    english: { type: "boolean" },
    port: { type: "string" },
    "print-code": { type: "boolean" },
  },
  summary:
    "a whole task on projects that are made for it, without a model, an account or a network",
  help: `It makes a temporary home with small projects, gives a Greek task there, and lets a judge look at what came out. Your files, your
settings and your keys are neither read nor changed. The answers are recorded: it shows how the program works and not how good a model is.
  --offline       the same as without it
  --studio        a page with six tasks in it, for a trial with somebody who does not know the program. How to lead it, and the right
                  answers: docs/guides/TRIAL.md. It stays open until Ctrl-C
  --greek, --english   the language of these tasks. Without it: that of your terminal
  --port N        with --studio: the port of the page. Without it a free one
  --print-code    with --studio: show the code for signing in also where there is no terminal`,
  async run({ given, io, output, look }) {
    const binary = kernelBinary(io.env);
    if (binary === null)
      throw new NotAvailable(
        `the kernel is not there. In a checkout build it with: cargo build --release -p harness-kernel. ${BRAND.command} doctor says more`,
      );
    const { options } = given;
    if (options.studio === true) {
      if (options.greek === true && options.english === true)
        throw new UsageError("--greek and --english are two languages, and the tasks have one");
      const port = numberOf(given, "port") ?? 0;
      if (port > 65_535) throw new UsageError("--port takes a number up to 65535");
      const chosen = options.greek === true ? "el" : options.english === true ? "en" : null;
      const { playTrial } = await import("../demo/trial.ts");
      return playTrial({
        ...{ binary, io, language: chosen ?? languageOf(io.env) },
        web: [`--port=${port}`, ...(options["print-code"] === true ? ["--print-code"] : [])],
        tell: (text) => void io.stderr.write(text),
      });
    }
    const alone = ["greek", "english", "port", "print-code"].find((name) => name in options);
    if (alone !== undefined) throw new UsageError(`--${alone} goes with --studio`);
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
