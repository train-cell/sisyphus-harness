/** Asks git for the news of the next request while something else goes on, so that the request does not wait for it (plan §7.8). */
import type { SharedLook } from "@harness/context";
import type { ToolHost } from "@harness/runtime";

/**
 * A call that only reads leaves the repository as it is, so git is asked beside the first one of an answer. After a call that may have
 * changed a file the state is another one, and git is asked while the result is written down. So it is after a call that only reads and took
 * longer than a look is good for, such as the question to a helper.
 */
export function withLook(look: SharedLook, host: ToolHost): ToolHost {
  let lookedIn: number | null = null;
  const begin = () => {
    look.forget();
    look.ahead();
  };
  return {
    get tools() {
      return host.tools;
    },
    plan: (call, signal) => {
      if (!call.tool.changes && call.turn !== lookedIn) {
        lookedIn = call.turn;
        begin();
      }
      return host.plan(call, signal);
    },
    run: (call, signal) =>
      host.run(call, signal).finally(call.tool.changes ? begin : () => look.ahead()),
    ...(host.probe === undefined
      ? {}
      : {
          probe: (effect, signal) => host.probe?.(effect, signal) ?? Promise.resolve("unknown"),
        }),
  };
}
