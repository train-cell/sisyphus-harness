/** `bench lower`: the owner gives a model a lower level than its measurement says, with a reason (plan Appendix J3). */
import { randomUUID } from "node:crypto";
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import { lowerRefusal, lowerText } from "../bench/model/words.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { levelOf } from "../models/levels.ts";
import { findModel, readModels } from "../models/settings.ts";
import { chooseModel, meet } from "../work/provider.ts";

/** The longest reason, in letters. The kernel keeps the same limit. */
const LONGEST_REASON = 500;

export const benchLower: Command = {
  name: "bench lower",
  places: ["PROVIDER/MODEL", "LEVEL"],
  options: { reason: { type: "string" } },
  summary: "give a model a lower level than its measurement, with a reason",
  help: `Takes a level away from a model, in your name. The levels are those of ${BRAND.command} bench model:
0 nothing, 1 small things, 2 also the code. A level can only go down, and the reason is kept with it and shown with it.

  LEVEL       the level that the model keeps: 0, 1 or 2, and lower than the one it has now
  --reason    why, in 1 to 500 letters

Only a new measurement gives the model a level again: ${BRAND.command} bench model PROVIDER/MODEL.
Its work on your projects is not limited by a level.`,
  run: lower,
};

async function lower({ given, io, output, kernel, look }: Invocation): Promise<ExitCode> {
  const [name = ""] = given.places;
  const level = levelIn(given.places[1]);
  const reason = reasonIn(textOf(given, "reason"));
  const settings = await readModels(kernel.appHome);
  if (settings.providers.length === 0)
    throw new NotAvailable(
      `No model is set up. Start a model server, then: ${BRAND.command} models find`,
    );
  if (findModel(settings.providers, name) === null) {
    const known = settings.providers.flatMap(({ id, models }) =>
      models.map((one) => `${id}/${one.id}`),
    );
    throw new UsageError(
      `there is no model "${name}". The ones that are set up: ${known.join(", ")}. See: ${BRAND.command} models`,
    );
  }
  const { facts } = await meet(chooseModel(settings, name), io.interrupted);
  const now = await levelOf(await kernel.system(), facts);
  if (level >= now.level) throw new UsageError(lowerRefusal(name, level, now));
  const { provider, model_id, version, quantization } = facts;
  const owner = await kernel.owner();
  const after = await owner.call("ability.lower", {
    provider_id: provider,
    model_id,
    version,
    quantization,
    level,
    reason,
    command_id: randomUUID(),
  });
  output.result(after, () => lowerText(name, after, reason, look));
  return EXIT.success;
}

function levelIn(word: string | undefined): number {
  if (word === undefined || !/^[0-2]$/.test(word))
    throw new UsageError(`the level is 0, 1 or 2, and "${word ?? ""}" is none of them`);
  return Number(word);
}

function reasonIn(text: string | undefined): string {
  if (text === undefined)
    throw new UsageError("the reason is missing. Give it with --reason TEXT: 1 to 500 letters");
  if (text.trim() === "" || [...text].length > LONGEST_REASON)
    throw new UsageError("a reason has between 1 and 500 letters");
  return text;
}
