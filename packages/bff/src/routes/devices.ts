/**
 * The devices that the owner pairs with this server (plan Appendix C, H13). The kernel keeps them and their tokens. The owner asks this
 * server for a code. The server keeps the kernel's invitation with the four words of the code for two minutes, and a device that types
 * the words gets a session of its own. That session holds the token of the device, in memory only, and opens its own connection to the
 * kernel with it, so that the kernel checks each action of the device by its grant. No answer of this server holds a device token.
 */
import { setCookie } from "hono/cookie";
import { textIn } from "../body.ts";
import { ApiError } from "../errors.ts";
import { idOf, read } from "../kernel.ts";
import { SESSION_SECONDS } from "../sessions.ts";
import { changeOnce } from "./evolve.ts";
import { idIn } from "./runs.ts";
import { type App, answer, openRoute, route, type Server } from "./web.ts";

export function deviceRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/devices", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("trust.device_list", {}))),
  );

  // The owner's code: the kernel's invitation, kept here for two minutes with four words. The one before it is worth nothing now.
  route(app, server, "POST", "/api/v1/devices/pair", async (c, session) => {
    const made = await read(session.kernel, (kernel) => kernel.call("trust.device_pair", {}));
    const invitation = made.invitation;
    if (invitation === null) throw new Error("the kernel gave no invitation to the owner");
    const { words, until } = server.pairings.offer(invitation.code, session.grant);
    return answer(c, { words, expires_at: new Date(until).toISOString() }, 201);
  });

  // The device sends the words and its name. It gets its own session, bound to its ID, and nothing else of the owner's.
  openRoute(app, server, "POST", "/api/v1/devices/pair/redeem", async (c, input) => {
    const line = server.system;
    if (line === null)
      throw new ApiError(503, "ERR_UNAVAILABLE", "this server has no kernel to pair with");
    const { invitation, grant } = server.pairings.redeem(textIn(input.fields, "words", 200));
    const name = textIn(input.fields, "name", 100);
    const made = await read(line, (kernel) =>
      kernel.call("trust.device_pair", { invitation, name }),
    );
    const { device, device_token } = made;
    if (device === null || device_token === null)
      throw new Error("the kernel did not pair the device");
    const { key, session } = server.sessions.beginDevice(device.device_id, device_token, grant);
    setCookie(c, server.cookie(), key, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/api/v1",
      maxAge: SESSION_SECONDS,
      // Only over HTTPS, which is the home-network listener.
      secure: server.secure,
    });
    return answer(
      c,
      {
        device: { device_id: device.device_id, name: device.name, paired_at: device.paired_at },
        csrf_token: session.csrf,
      },
      201,
    );
  });

  route(app, server, "DELETE", "/api/v1/devices/:id", async (c, session, input) => {
    const device_id = idOf(idIn(c));
    const dropped = await changeOnce(
      server,
      session,
      input,
      "trust.device_revoke",
      { device_id },
      "device-revoke",
    );
    // The device's streams close at once, and its tickets are worth nothing.
    server.sessions.endDevice(device_id);
    return answer(c, dropped);
  });
}
