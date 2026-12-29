/** `tui`: the interface in the terminal (plan §14, H13). Nothing of it is loaded before it is asked for: every other command starts without. */
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { hasPerson, type Io } from "../io.ts";

export const hasTerminal = (io: Io): boolean => hasPerson(io) && io.stdout.isTTY === true;

export const tui: Command = {
  name: "tui",
  places: [],
  options: {
    project: { type: "string", short: "C" },
    session: { type: "string" },
  },
  summary: "the interface in this terminal. Without a command it opens too",
  help: `It shows what the agent may do, does and waits for, takes your tasks and asks before it changes anything. /help says the keys.
  -C, --project DIR   the project (the folder you are in)
  --session ID        go on with this conversation, by the beginning of its ID or its name (${BRAND.command} sessions)
  --plain             line by line: no art, no boxes, nothing is drawn again
  --reader            the same with words in the place of signs, and it says when the model thinks, writes and has ended
  --no-banner         without the picture
NO_COLOR takes the colors away, and REDUCED_MOTION=1 everything that moves. $APP_HOME/config/terminal.json keeps the same for good:
{"banner": false, "reduced_motion": true, "mouse": false}`,
  async run(invocation) {
    if (invocation.output.form !== "human")
      throw new UsageError("the interface is for people. A program uses run --jsonl and watch");
    if (!hasTerminal(invocation.io))
      throw new UsageError("the interface needs a terminal for its input and its output");
    const { openInterface } = await import("./session.ts");
    return openInterface(invocation);
  },
};
