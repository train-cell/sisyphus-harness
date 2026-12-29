/** `models check`: whether the server of a model speaks the form as this program needs it (plan H8: "by conformance", §16.4). */
import { BRAND } from "@harness/protocol";
import { type ConformanceFinding, conformanceOf, type ProviderAdapter } from "@harness/runtime";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { MODELS_FILE, readModels } from "../models/settings.ts";
import { count } from "../show/look.ts";
import { everySign } from "../show/signs.ts";
import { throughKernel } from "../work/kernel-check.ts";
import { chooseModel, directAdapterOf, type KnownModel, meet } from "../work/provider.ts";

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
Only a server on this computer is asked, because every request elsewhere costs money. One that wants a key is asked through the kernel, which has it.`,
  run: check,
};

async function check({ given, io, output, kernel, look }: Invocation): Promise<ExitCode> {
  const signal = io.interrupted;
  const chosen = chooseModel(await readModels(kernel.appHome), given.places[0]);
  const model = await meet(chosen, signal);
  const { name, isLocal, info, provider } = model;
  if (!isLocal)
    throw new UsageError(
      `${name} is not on this computer, and this asks only a server on this computer that costs nothing. Its first run shows whether it works: ${BRAND.command} run "…" --model ${name} --max-cost 0.50`,
    );
  // A price says that this server passes the words on to somebody who takes money, which cannot be seen from here. No budget is proposed for it.
  if (info.price !== null)
    throw new UsageError(
      `${name} has a price written down, so this check does not ask it: a price says that its server may pass the words on to somebody who takes money. If this server passes nothing on, take the price out of ${MODELS_FILE}`,
    );
  const { secret } = provider;
  if (secret !== null) await mustHaveKey(name, secret, kernel);
  output.note(
    `${name} gets about ten small requests. The first one may take long: its server may have to load it. On a slow computer all of them can take some minutes.`,
  );
  // Nobody but the person knows whether a server with a key passes the words on. Whoever has written a price down is refused above.
  if (secret !== null)
    output.note(
      `If its server passes them on to one that takes money, they cost some. Then stop this, and write the price down: ${BRAND.command} models add ${provider.id} ${info.id} --price IN,CACHED,OUT`,
    );
  const findings: ConformanceFinding[] = [];
  const ask = async (adapter: ProviderAdapter) => {
    for await (const one of conformanceOf(adapter, info, signal)) findings.push(one);
  };
  try {
    if (secret === null) await ask(directAdapterOf(provider, info));
    else
      await throughKernel({ appHome: kernel.appHome, system: await kernel.system(), model }, ask);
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
      ...windowOf(model, findings),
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

/**
 * What a run gives the model is what somebody has written down, or a careful number. A server without a key is asked at each run. One with a
 * key is asked here, and only the person writes it down.
 */
function windowOf(
  { name, info, provider }: KnownModel,
  findings: readonly ConformanceFinding[],
): string[] {
  const real = findings.find(({ contextWindow }) => contextWindow !== undefined)?.contextWindow;
  const said = provider.models.find(({ id }) => id === info.id)?.context_window ?? null;
  // A smaller number of the person is their choice. A larger one would be cut without a word.
  const isKnown = real === undefined || (said !== null && said <= real);
  if (provider.secret === null || isKnown) return [];
  const [reads, gets] = [count(real, "token"), count(info.contextWindow, "token")];
  return [
    "",
    `${name} reads ${reads} at once, and a run would give it ${gets}. Write it down with:`,
    `  ${BRAND.command} models add ${provider.id} ${info.id} --window ${real}`,
  ];
}

/** Before a home is begun for it: where nothing was ever kept, no key is. Of several keys the first one is used, and no other takes its place here. */
async function mustHaveKey(
  model: string,
  name: string,
  kernel: Invocation["kernel"],
): Promise<void> {
  if (kernel.hasHome) {
    const system = await kernel.system();
    if ((await system.call("trust.secret_status", { name })).is_set) return;
  }
  throw new UsageError(
    `${model} wants a key, and none is kept under its name yet: ${BRAND.command} key set ${name}`,
  );
}
