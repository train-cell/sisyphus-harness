/**
 * Whether the device of a session is still paired (plan Appendix C "Session policy": "device-bound revocation"). The owner can withdraw a
 * device at this page, at another one, in the terminal or through any other program, and only the kernel hears of all of them. So each
 * request of a device asks the kernel over the device's own connection, and so does the clock of the server for the streams that are open.
 */
import { KernelError } from "@harness/protocol";
import { ApiError } from "./errors.ts";
import { read } from "./kernel.ts";
import type { Session, Sessions } from "./sessions.ts";

/** The answer of the kernel to a device that it does not know any more. A kernel that cannot be asked says something else. */
const isWithdrawn = (error: unknown): boolean =>
  error instanceof KernelError && error.code === "ERR_UNAUTHENTICATED";

/**
 * Asks once. When the device was withdrawn, every session of it ends here, with its streams and its tickets. A kernel that is away is no
 * withdrawal: that error goes to the caller, and the session stays.
 */
export async function stillPaired(sessions: Sessions, { device }: Session): Promise<void> {
  if (device === null) return;
  try {
    await read(device.line, (kernel) => kernel.call("kernel.ping", {}));
  } catch (error) {
    if (!isWithdrawn(error)) throw error;
    sessions.endDevice(device.id);
    throw new ApiError(
      401,
      "ERR_SESSION",
      "this device is not paired any more. The owner can pair it again at the computer",
    );
  }
}

/** A device can be withdrawn while its request is on the way. The kernel refuses the act then, and this says why. */
export async function reasonOf(
  sessions: Sessions,
  session: Session,
  error: unknown,
): Promise<unknown> {
  if (!isWithdrawn(error)) return error;
  try {
    await stillPaired(sessions, session);
    return error;
  } catch (withdrawn) {
    return withdrawn;
  }
}

/**
 * Looks at every device that has a session. The streams of one that was withdrawn end, though it asks for nothing. One look at a time: a
 * kernel that takes long to answer is not asked again before it has.
 */
export function lookingAtDevices(sessions: Sessions): () => Promise<void> {
  let isLooking = false;
  return async () => {
    if (isLooking) return;
    isLooking = true;
    // intentionally ignored: a withdrawn device has lost its session by now, and a kernel that is away is asked again at the next look
    await Promise.allSettled(sessions.ofDevices().map((session) => stillPaired(sessions, session)));
    isLooking = false;
  };
}
