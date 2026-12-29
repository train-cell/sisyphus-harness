/** `gateway hook`, `gateway hooks` and `gateway unhook`: who may send webhooks here, and which jobs of the calendar they start (plan H9). */
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { HOOKS_FILE } from "../gateway/hooks-file.ts";
import {
  dropSender,
  eventName,
  givenSecret,
  NoSender,
  newSecret,
  secretOf,
  senderName,
  sendersOf,
  setSender,
  startedBy,
} from "../gateway/senders.ts";
import { table } from "../show/look.ts";
import { ASKED_FOR, valueFrom } from "./key.ts";

const named = (jobs: readonly string[]): string => jobs.map((name) => oneLine(name, 64)).join(", ");

export const gatewayHook: Command = {
  name: "gateway hook",
  places: ["NAME"],
  options: { event: { type: "string" }, "new-secret": { type: "boolean" } },
  aboutKeys: `The secret is typed when the command asks for it, or comes through a pipe: ${BRAND.command} gateway hook NAME --event EVENT < FILE`,
  summary: "set up a sender of webhooks, and the event that a message of it stands for",
  help: `The sender signs its messages as Standard Webhooks describe it, and sends them to /hooks/NAME of the gateway.
  --event EVENT   the jobs of the calendar that wait for this event run when a message comes: small letters, digits and _.
                  Such a job is made with: cron add "when EVENT happens" --does TEXT (or cron task, cron command)
  --new-secret    make a secret and show it once, for a sender that takes one from you. Without it you are asked for the secret that the
                  sender has given to you (whsec_…), or it is read from a pipe
While a sender changes its secret, give both with a space in between. The secret stays in the kernel. The words of a message start
nothing: they are kept in the outbox, and the job does what you have written into it.`,
  async run({ given, io, output, kernel, look }) {
    const name = senderName(given.places[0] ?? "");
    const event = eventName(textOf(given, "event"));
    const isNew = given.options["new-secret"] === true;
    const secret = isNew ? newSecret() : givenSecret(await valueFrom(io, secretOf(name)));
    const hook = await setSender(kernel, { name, event, secret }, { replaces: true });
    output.result({ ...hook, path: `/hooks/${name}`, ...(isNew ? { value: secret } : {}) }, () =>
      isNew ? secret : look.good(`✓ ${name} may send to /hooks/${name}`),
    );
    if (isNew) output.note(look.quiet(`· the secret of ${name}. It is not shown again`));
    const starts = await startedBy(await kernel.system(), event);
    output.note(
      starts.length > 0
        ? look.quiet(`· a message of it starts: ${named(starts)}`)
        : look.warn(
            `! no job waits for ${event} yet. Make one with: ${BRAND.command} cron add "when ${event} happens" --does TEXT`,
          ),
    );
    return EXIT.success;
  },
};

export const gatewayHooks: Command = {
  name: "gateway hooks",
  places: [],
  options: {},
  summary: "who may send webhooks, and what they start",
  help: `They are in ${HOOKS_FILE} of the app folder. That file has the name of each secret and never its value.`,
  async run({ output, kernel, look }) {
    const listed = await sendersOf(kernel);
    output.result({ hooks: listed }, () =>
      listed.length === 0
        ? `no sender is set up. Begin with: ${BRAND.command} gateway hook NAME --event EVENT`
        : table(
            listed.map(({ name, event, has_secret, waiting, starts }) => [
              `/hooks/${name}`,
              event,
              has_secret ? "has its secret" : "its secret is missing",
              waiting === 0 ? "nothing waits" : `${waiting} waiting`,
              starts.length === 0 ? "no job waits for it" : `starts ${named(starts)}`,
            ]),
            look.width,
          ),
    );
    return EXIT.success;
  },
};

export const gatewayUnhook: Command = {
  name: "gateway unhook",
  places: ["NAME"],
  options: {},
  aboutKeys: ASKED_FOR,
  summary: "take no webhooks of a sender any more, and forget its secret",
  help: "It counts from the next message on, also while the gateway is running. What came before stays in the outbox.",
  async run({ given, output, kernel, look }) {
    const name = senderName(given.places[0] ?? "");
    try {
      await dropSender(kernel, name);
    } catch (error) {
      if (error instanceof NoSender) throw new UsageError(error.message);
      throw error;
    }
    output.result({ name, is_removed: true }, () => look.good(`✓ ${name} may send nothing more`));
    return EXIT.success;
  },
};
