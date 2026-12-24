/**
 * `switches` and `switches set NAME on|off`: the two switches of the owner for what the harness may write by itself. Both are
 * off until the owner switches them on, and a lesson is written only when `new-parts` is on (plan §6, §9.2).
 */
import { BRAND } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";

/** The names a person types, and the field of the kernel that each one is. */
const NAMES = {
  "new-parts": "growth_enabled",
  "changes-of-itself": "evolution_enabled",
} as const;
type Name = keyof typeof NAMES;

const MEANING: Record<Name, string> = {
  "new-parts":
    "the harness may make new parts: a skill, a rule or a lesson, which waits for your yes",
  "changes-of-itself": "the harness may change a part that is in use",
};

export const switches: Command = {
  name: "switches",
  places: [],
  options: {},
  summary: "the two switches for what the harness may write by itself",
  help: `Both are off until you switch them on. A lesson from your words is written only with new-parts on.
Set one with: ${BRAND.command} switches set NAME on|off   (NAME is new-parts or changes-of-itself)`,
  async run({ output, kernel, look }: Invocation): Promise<ExitCode> {
    const status = await (await kernel.system()).call("guards.killswitch_status", {});
    const listed = (Object.keys(NAMES) as Name[]).map((name) => ({
      name,
      on: status[NAMES[name]],
      what: MEANING[name],
    }));
    output.result({ switches: listed }, () =>
      listed
        .map(({ name, on, what }) => `${on ? "on " : "off"}  ${name}  ${look.quiet(what)}`)
        .join("\n"),
    );
    return EXIT.success;
  },
};

export const switchesSet: Command = {
  name: "switches set",
  places: ["NAME", "VALUE"],
  options: {},
  summary: "switch one of the two switches on or off",
  help: `NAME is new-parts or changes-of-itself. VALUE is on or off. Only you can change it, with your own key.`,
  async run({ given, output, kernel, look }: Invocation): Promise<ExitCode> {
    const [name = "", word = ""] = given.places;
    if (!Object.hasOwn(NAMES, name)) {
      throw new UsageError(
        `there is no switch "${name}". There are: ${Object.keys(NAMES).join(", ")}`,
      );
    }
    if (word !== "on" && word !== "off")
      throw new UsageError(`${name} is on or off, not "${word}"`);
    const field = NAMES[name as Name];
    const owner = await kernel.owner();
    const status = await owner.call("guards.set_killswitch", { [field]: word === "on" });
    output.result(status, () => look.good(`✓ ${name} is ${word}`));
    return EXIT.success;
  },
};
