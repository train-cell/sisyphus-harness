/**
 * The hooks that the owner has set up (plan H9). A hook has a name, the secret of its sender and the event that it stands for. Nothing in a
 * request can choose one of these. What it accepts waits in a room of its own in the outbox, so a sender reaches no channel and no person.
 */
import { GatewayError } from "../core/errors.ts";

export interface HookConfig {
  /** The name of the hook. It is the last part of the route, `/hooks/<name>`. */
  readonly name: string;
  /** The secret that signs its requests, by its name in the kernel. */
  readonly secret: string;
  /** What happens when a message comes: the jobs of the calendar that wait for this event run. */
  readonly event: string;
}

/** The room of a hook in the outbox. */
export const roomOf = (name: string): string => `webhook/${name}`;

const FIELDS: Readonly<Record<keyof HookConfig, { is: RegExp; words: string }>> = {
  name: { is: /^[a-z][a-z0-9-]{0,39}$/, words: "small letters, digits and dashes" },
  secret: { is: /^[a-z][a-z0-9._-]{0,63}$/, words: "small letters, digits, dots, dashes and _" },
  event: { is: /^[a-z][a-z0-9_]{0,63}$/, words: "small letters, digits and _" },
};
const MOST_HOOKS = 64;

/** Checks the list of the owner when it is read. A wrong entry is an error: a hook that is left out in silence would lose its messages. */
export function checkHooks(value: unknown): ReadonlyMap<string, HookConfig> {
  const wrong = (why: string): GatewayError => new GatewayError("ERR_HOOK_CONFIG", why);
  if (!Array.isArray(value)) throw wrong("the hooks are a list");
  if (value.length > MOST_HOOKS) throw wrong(`there are more than ${MOST_HOOKS} hooks`);
  const found = new Map<string, HookConfig>();
  for (const [at, entry] of value.entries()) {
    const which = `hook ${at + 1}`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry))
      throw wrong(`${which} is not an object`);
    const keys = Object.keys(entry);
    const unknown = keys.find((key) => !Object.hasOwn(FIELDS, key));
    if (unknown !== undefined)
      throw wrong(`${which} has something that is not known here: ${unknown.slice(0, 40)}`);
    for (const [field, { is, words }] of Object.entries(FIELDS)) {
      const text: unknown = entry[field as keyof typeof entry];
      if (typeof text !== "string" || !is.test(text) || text.endsWith("\n"))
        throw wrong(`${which}: ${field} begins with a letter and has ${words}`);
    }
    const { name, secret, event } = entry as HookConfig;
    if (found.has(name)) throw wrong(`${name} is there twice`);
    found.set(name, Object.freeze({ name, secret, event }));
  }
  return found;
}
