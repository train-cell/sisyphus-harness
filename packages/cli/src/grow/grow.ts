/** `grow [WORDS]`: one new plugin for what you ask, or for a gap that stays (plan §10.7). The look for what exists comes first; the plugin waits for a person and nothing in use changes. */
import { join, resolve } from "node:path";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { kernelBinary } from "../kernel.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import { KNOWN_FLAGS } from "../work/flags.ts";
import { inventoryOf, writeInventory } from "./inventory.ts";

export const grow: Command = {
  name: "grow",
  places: ["WORDS..."],
  options: { writer: { type: "string" }, restore: { type: "string" } },
  summary: "one new plugin for what you ask, or for a gap that stays; nothing in use changes",
  help: `WORDS are what you ask for, in Greek or in English. With no words, a gap that stays is grown for.
  --writer FILE   the program and the model that write the plugin, as JSON: command (a list of words),
                  provider_id, model_id, version; optionally quantization and most_usd
  --restore ID    put an archived plugin back into use, as the proposal says: grow --restore ID
A tool, a command, a switch or a guide that already does the work is shown first, and nothing grows.
The plugin is judged by the kit and waits for a person. Nothing that is in use changes.`,
  run: growth,
};

/** What the program prints. A step that did not happen is null, never zero. */
type Done =
  | {
      readonly outcome: "restored";
      readonly artifact_id: string;
      readonly live: boolean;
      readonly text: string;
    }
  | {
      readonly outcome: "staged";
      readonly candidate_id: string;
      readonly artifact_id: string;
      readonly kit: {
        readonly passed: boolean;
        readonly negative_total: number;
        readonly negative_refused: number;
        readonly positive_accepted: number;
      };
      readonly in_use: false;
    }
  | {
      readonly outcome: "none";
      readonly code: string;
      readonly why: string;
      readonly found: {
        readonly kind: string;
        readonly name: string;
        readonly action: string;
      } | null;
      readonly in_use: false;
    };

async function growth({ given, io, output, kernel }: Invocation): Promise<ExitCode> {
  const restore = textOf(given, "restore");
  if (restore !== undefined) return restored(restore, { io, output, kernel });
  const writer = textOf(given, "writer");
  if (writer === undefined) {
    throw new UsageError(
      "grow needs --writer FILE: the program and the model that write the plugin. See: grow --help",
    );
  }
  const binary = kernelBinary(io.env);
  if (binary === null)
    throw new NotAvailable("the kernel is not built here, so nothing can be grown");
  const { COMMANDS } = await import("../commands.ts");
  const inventory = writeInventory(
    join(kernel.appHome, "grow"),
    inventoryOf(COMMANDS, undefined, KNOWN_FLAGS),
  );
  const args = [
    "-m",
    "harness_evolve.grow",
    "grow",
    "--app-home",
    kernel.appHome,
    "--writer",
    resolve(io.cwd, writer),
    "--inventory",
    inventory,
    "--kernel-bin",
    binary,
    ...given.places,
  ];
  // The steps go to standard error as they happen; the refusal line is the program's own result.
  const said = await askPython({
    args,
    io,
    onLine: (line) => {
      if (!line.startsWith("grow: ERR_")) output.note(line);
    },
  });
  if (io.interrupted.aborted) throw new Interrupted(STOPPED);
  if (said.code !== 0) throw whyNot(said);
  const done = JSON.parse(said.out) as Done;
  output.result(done, () => growText(done));
  return EXIT.success;
}

// A stop: the attempt counts as a trial of the part, so the part waits 24 hours (the kernel's rule).
const STOPPED =
  "stopped. The part waits 24 hours before its next attempt, and a stopped attempt counts as one · " +
  "σταμάτησε. Το κομμάτι περιμένει 24 ώρες πριν από την επόμενη δοκιμή, και μια δοκιμή που σταμάτησε μετράει";

const USAGE = /^ERR_(?:WRITER|WISH|INVENTORY)$/;

function whyNot({ code, err }: { readonly code: number | null; readonly err: string }): Error {
  const refused = refusalIn("grow", err);
  if (refused === null)
    return new NotAvailable(`the growth broke off: ${err.trim().split("\n").at(-1) ?? code}`);
  return USAGE.test(refused.code) ? new UsageError(refused.words) : new NotAvailable(refused.words);
}

async function restored(
  artifact: string,
  { io, output, kernel }: Pick<Invocation, "io" | "output" | "kernel">,
): Promise<ExitCode> {
  // The owner's yes: a person runs this, and the kernel's store puts the archived plugin back.
  const said = await askPython({
    args: ["-m", "harness_evolve.grow", "restore", "--app-home", kernel.appHome, artifact],
    io,
    onLine: () => undefined,
  });
  if (io.interrupted.aborted)
    throw new Interrupted("stopped. Nothing was put back · σταμάτησε. Τίποτα δεν επανέφερε");
  if (said.code !== 0) throw whyNot(said);
  const done = JSON.parse(said.out) as Done;
  output.result(done, () => growText(done));
  return EXIT.success;
}

function growText(done: Done): string {
  const lines =
    done.outcome === "restored"
      ? [done.text]
      : done.outcome === "staged"
        ? [
            `staged, not in use: ${done.artifact_id} (candidate ${done.candidate_id}).`,
            `The kit: ${done.kit.negative_refused} of ${done.kit.negative_total} negative cases refused, ${done.kit.positive_accepted} positive accepted${done.kit.passed ? "" : " (it did not pass)"}.`,
            "A person decides whether it goes into use.",
          ]
        : [
            `nothing grown: ${done.why}`,
            ...(done.found === null
              ? []
              : [`found: ${done.found.kind} ${done.found.name} (${done.found.action})`]),
          ];
  return lines.join("\n");
}
