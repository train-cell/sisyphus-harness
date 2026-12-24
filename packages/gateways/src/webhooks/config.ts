/**
 * The hooks that the owner has configured (plan H9). A webhook starts only what its own entry names: one outbox target, one secret.
 * Nothing in a request body can choose a target, a secret or another hook.
 */
import { GatewayError } from "../core/errors.ts";

export interface HookConfig {
  /** The name of the hook. It is the last part of the route, `/hooks/<name>`. */
  readonly name: string;
  /** The secret that signs its requests, as the kernel names it. */
  readonly secret: string;
  /** The outbox target that the accepted event is written to. */
  readonly target: string;
}

const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const TARGET = /^[a-z][a-z0-9/_-]{0,79}$/;
const SECRET = /^[a-z][a-z0-9._-]{0,79}$/;

export function checkHooks(hooks: readonly HookConfig[]): ReadonlyMap<string, HookConfig> {
  const found = new Map<string, HookConfig>();
  for (const hook of hooks) {
    if (!NAME.test(hook.name))
      throw new GatewayError(
        "ERR_HOOK_CONFIG",
        "a hook name is lower-case letters, digits and dashes",
      );
    if (!TARGET.test(hook.target))
      throw new GatewayError(
        "ERR_HOOK_CONFIG",
        `hook ${hook.name} has a target that is not a name`,
      );
    if (!SECRET.test(hook.secret))
      throw new GatewayError(
        "ERR_HOOK_CONFIG",
        `hook ${hook.name} has a secret name that is not a name`,
      );
    if (found.has(hook.name))
      throw new GatewayError("ERR_HOOK_CONFIG", `hook ${hook.name} is configured twice`);
    found.set(hook.name, Object.freeze({ ...hook }));
  }
  return found;
}
