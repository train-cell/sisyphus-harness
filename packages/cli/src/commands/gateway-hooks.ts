/** `gateway hook`, `gateway hooks` and `gateway unhook`: who may send webhooks here, and which jobs of the calendar they start (plan H9). */
import { randomBytes } from "node:crypto";
import { roomOf } from "@harness/gateways";
import { BRAND, type KernelClient } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { HOOKS_FILE, readHooks, writeHooks } from "../gateway/hooks-file.ts";
import { table } from "../show/look.ts";
import { valueFrom } from "./key.ts";

const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const EVENT = /^[a-z][a-z0-9_]{0,63}$/;
/** Up to four keys: while a sender changes its key, the old one and the new one count. */
const SECRET = /^whsec_[A-Za-z0-9+/]{32,88}={0,2}(?: whsec_[A-Za-z0-9+/]{32,88}={0,2}){0,3}$/;
const secretOf = (name: string): string => `webhook.${name}`;

export const gatewayHook: Command = {
  name: "gateway hook",
  places: ["NAME"],
  options: { event: { type: "string" }, "new-secret": { type: "boolean" } },
  summary: "set up a sender of webhooks, and the event that a message of it stands for",
  help: `The sender signs its messages as Standard Webhooks describe it, and sends them to /hooks/NAME of the gateway.
  --event EVENT   the jobs of the calendar that wait for this event run when a message comes: small letters, digits and _
  --new-secret    make a secret and show it once, for a sender that takes one from you. Without it you are asked for the secret that the
                  sender has given to you (whsec_…), or it is read from a pipe
While a sender changes its secret, give both with a space in between. The secret stays in the kernel. The words of a message start
nothing: they are kept in the outbox, and the job does what you have written into it.`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const name = nameIn(given.places);
    const event = textOf(given, "event");
    if (event === undefined || !EVENT.test(event))
      throw new UsageError("--event has small letters, digits and _, and begins with a letter");
    const before = await readHooks(kernel.appHome);
    const isNew = given.options["new-secret"] === true;
    const secret = isNew
      ? `whsec_${randomBytes(32).toString("base64")}`
      : await givenSecret(invocation, name);
    const hook = { name, secret: secretOf(name), event };
    const owner = await kernel.owner();
    // First the secret: a hook without one would refuse its first messages.
    await owner.call("trust.secret_set", { name: hook.secret, value: secret });
    await writeHooks(kernel.appHome, new Map([...before, [name, hook]]));
    output.result({ ...hook, path: `/hooks/${name}`, ...(isNew ? { value: secret } : {}) }, () =>
      isNew ? secret : look.good(`✓ ${name} may send to /hooks/${name}`),
    );
    if (isNew) output.note(look.quiet(`· the secret of ${name}. It is not shown again`));
    return EXIT.success;
  },
};

async function givenSecret({ io }: Invocation, name: string): Promise<string> {
  const value = await valueFrom(io, secretOf(name));
  if (SECRET.test(value)) return value;
  // It may be a key of something else, so it is not repeated.
  throw new UsageError(
    "the secret of a sender begins with whsec_ and goes on in base64, for 24 to 64 bytes",
  );
}

export const gatewayHooks: Command = {
  name: "gateway hooks",
  places: [],
  options: {},
  summary: "who may send webhooks, and what they start",
  help: `They are in ${HOOKS_FILE} of the app folder. That file has the name of each secret and never its value.`,
  async run({ output, kernel, look }) {
    const hooks = [...(await readHooks(kernel.appHome)).values()];
    const system = kernel.hasHome && hooks.length > 0 ? await kernel.system() : null;
    const listed = await Promise.all(
      hooks.map(async (hook) => ({ ...hook, ...(await stateOf(system, hook)) })),
    );
    output.result({ hooks: listed }, () =>
      listed.length === 0
        ? `no sender is set up. Begin with: ${BRAND.command} gateway hook NAME --event EVENT`
        : table(
            listed.map(({ name, event, has_secret, waiting }) => [
              `/hooks/${name}`,
              event,
              has_secret ? "has its secret" : "its secret is missing",
              waiting === 0 ? "nothing waits" : `${waiting} waiting`,
            ]),
            look.width,
          ),
    );
    return EXIT.success;
  },
};

async function stateOf(
  system: KernelClient | null,
  { name, secret }: { readonly name: string; readonly secret: string },
): Promise<{ has_secret: boolean; waiting: number }> {
  if (system === null) return { has_secret: false, waiting: 0 };
  const [{ is_set }, rows] = await Promise.all([
    system.call("trust.secret_status", { name: secret }),
    system.call("ledger.outbox_pending", { target: roomOf(name), limit: 200 }),
  ]);
  return { has_secret: is_set, waiting: rows.length };
}

export const gatewayUnhook: Command = {
  name: "gateway unhook",
  places: ["NAME"],
  options: {},
  summary: "take no webhooks of a sender any more, and forget its secret",
  help: "It counts from the next message on, also while the gateway is running. What came before stays in the outbox.",
  async run({ given, output, kernel, look }) {
    const name = nameIn(given.places);
    const hooks = new Map(await readHooks(kernel.appHome));
    const hook = hooks.get(name);
    if (hook === undefined) throw new UsageError(`no sender is called ${name}`);
    hooks.delete(name);
    await writeHooks(kernel.appHome, hooks);
    await (await kernel.owner()).call("trust.secret_delete", { name: hook.secret });
    output.result({ name, is_removed: true }, () => look.good(`✓ ${name} may send nothing more`));
    return EXIT.success;
  },
};

function nameIn([name = ""]: readonly string[]): string {
  if (NAME.test(name)) return name;
  throw new UsageError("NAME has small letters, digits and dashes, and begins with a letter");
}
