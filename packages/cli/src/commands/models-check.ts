/** `models check`: whether the server of a model speaks the form as this program needs it (plan H8: "by conformance", §16.4). */
import { BRAND } from "@harness/protocol";
import { type ConformanceFinding, conformanceOf } from "@harness/runtime";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { everySign } from "../show/signs.ts";
import { chooseModel, directAdapterOf, meet } from "../work/provider.ts";

const SIGNS = { good: "✓", note: "·", fault: "✗" } as const;

export const modelsCheck: Command = {
  name: "models check",
  places: ["PROVIDER/MODEL?"],
  options: {},
  summary: "ask a model server on this computer whether it does all that a run needs",
  help: `Asks about ten small things: an answer in pieces, how it counts tokens, whether it keeps the limit of an answer, Greek letters, a call
of a tool and its result, a stop, and a name that no model has. ✓ is good, · works with something missing, ✗ goes wrong in a run.
It ends with 1 at a ✗, and also when the model has called no tool.
Without a name it asks the chosen model. It says nothing about how good the model is: ${BRAND.command} bench model PROVIDER/MODEL
Only a server on this computer that wants no key is asked, because every request elsewhere costs money.`,
  run: check,
};

async function check({ given, io, output, kernel, look }: Invocation): Promise<ExitCode> {
  const signal = io.interrupted;
  const chosen = chooseModel(await readModels(kernel.appHome), given.places[0]);
  const { name, isLocal, info, provider } = await meet(chosen, signal);
  if (!isLocal || provider.secret !== null)
    throw new UsageError(
      `${name} ${isLocal ? "wants a key" : "is not on this computer"}, and this asks only a server on this computer that wants none. Its first run shows whether it works: ${BRAND.command} run "…" --model ${name} --max-cost 0.50`,
    );
  output.note(
    `${name} gets about ten small requests. The first one may take long: its server may have to load it. On a slow computer all of them can take some minutes.`,
  );
  const findings: ConformanceFinding[] = [];
  try {
    for await (const one of conformanceOf(directAdapterOf(provider, info), info, signal))
      findings.push(one);
  } catch (error) {
    throw signal.aborted ? new Interrupted("nothing has changed") : error;
  }
  const isFaulty = findings.some(({ outcome }) => outcome === "fault");
  // Without a call and its result nothing was seen of what a run does all the time.
  const hasWorked = findings.some(
    ({ check: one, outcome }) => one === "result" && outcome === "good",
  );
  const works = !isFaulty && hasWorked;
  output.result({ model: name, works, findings }, () =>
    [
      ...findings.map(({ outcome, detail }) => {
        const line = `${SIGNS[outcome]} ${everySign(detail.replace(/\s+/g, " "))}`;
        return outcome === "fault" ? look.warn(line) : line;
      }),
      "",
      works
        ? `${name} can work here`
        : isFaulty
          ? `${name} does not work here as it is. What is wrong stands above, in the settings of its server or in the model`
          : `${name} has called no tool, and no work goes without one. Ask once more, and take another model when it stays like this`,
    ].join("\n"),
  );
  return works ? EXIT.success : EXIT.failedCheck;
}
