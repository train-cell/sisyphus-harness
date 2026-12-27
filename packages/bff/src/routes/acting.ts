/**
 * Whether the kernel lets a device answer for the owner now. The owner gives and takes this at any time (`devices allow`, `devices disallow`),
 * so it is asked for each time, and nothing of it is kept from the pairing.
 */
import { ApiError } from "../errors.ts";
import { read } from "../kernel.ts";
import type { Session } from "../sessions.ts";
import type { Server } from "./web.ts";

/** Only the system connection of this server may ask the kernel for it. The person at this computer is no device, and always may. */
export async function actsNow(server: Server, session: Session): Promise<boolean> {
  const { device } = session;
  if (device === null) return true;
  const line = server.system;
  if (line === null)
    throw new ApiError(
      503,
      "ERR_UNAVAILABLE",
      "this server has no kernel to ask whether the phone may act",
    );
  const { devices } = await read(line, (kernel) => kernel.call("trust.device_list", {}));
  return devices.some((one) => one.device_id === device.id && one.acts_for_owner);
}
