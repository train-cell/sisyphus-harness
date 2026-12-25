/**
 * The devices that the owner pairs with this server (plan Appendix C, H13). The kernel keeps them and their tokens. This server keeps
 * none of them, and no answer of it holds a device token. The pairing is not answered here: the kernel takes an invitation that the
 * device brings with its name, and the owner marks it with the device's ID; this server makes no invitation yet.
 */
import { idOf, read } from "../kernel.ts";
import { changeOnce } from "./evolve.ts";
import { idIn } from "./runs.ts";
import { type App, answer, route, type Server } from "./web.ts";

export function deviceRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/devices", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("trust.device_list", {}))),
  );

  route(app, server, "DELETE", "/api/v1/devices/:id", async (c, session, input) => {
    const device_id = idOf(idIn(c));
    return answer(
      c,
      await changeOnce(
        server,
        session,
        input,
        "trust.device_revoke",
        { device_id },
        "device-revoke",
      ),
    );
  });
}
