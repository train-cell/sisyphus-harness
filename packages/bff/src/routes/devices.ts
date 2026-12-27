/**
 * The devices that the owner pairs with this server (plan Appendix C, H13). The kernel keeps them and their tokens. The owner asks this
 * server for a code. The server keeps the kernel's invitation with the four words of the code for two minutes, and a device that types
 * the words gets a session of its own. That session holds the token of the device, in memory only, and opens its own connection to the
 * kernel with it, so that the kernel checks each action of the device by its grant. No answer of this server holds a device token.
 * A device comes in over the home network alone, which is HTTPS (plan Appendix C "Home network"), and never over the local listener.
 */
import { setCookie } from "hono/cookie";
import { boolOptionalIn, textIn } from "../body.ts";
import { ApiError } from "../errors.ts";
import { change, idOf, read } from "../kernel.ts";
import { type KernelLine, SESSION_SECONDS } from "../sessions.ts";
import { changeOnce } from "./evolve.ts";
import { idIn } from "./runs.ts";
import { type App, answer, openRoute, route, type Server } from "./web.ts";

/** The page of the phone, below the address on the home network. */
const PHONE_ADDRESS = "/m/";

export function deviceRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/devices", async (c, session) =>
    answer(c, await read(session.kernel, (kernel) => kernel.call("trust.device_list", {}))),
  );

  // The owner's code: the kernel's invitation, kept here for two minutes with four words. The one before it is worth nothing now. Whether
  // the device may answer for the owner is said here or not at all: the device has no say in it.
  route(app, server, "POST", "/api/v1/devices/pair", async (c, session, { fields }) => {
    const acts_for_owner = boolOptionalIn(fields, "acts_for_owner") === true;
    const made = await read(session.kernel, (kernel) =>
      kernel.call("trust.device_pair", { acts_for_owner }),
    );
    const invitation = made.invitation;
    if (invitation === null) throw new Error("the kernel gave no invitation to the owner");
    const { words, until } = server.pairings.offer(invitation.code, session);
    // Where the phone types the words. The page draws both as a picture that the camera of the phone reads (plan Appendix C).
    const origin = server.homeOrigin();
    const address = origin === null ? null : `${origin}${PHONE_ADDRESS}`;
    const offer = { words, expires_at: new Date(until).toISOString(), address };
    return answer(c, offer, 201, null, { asIs: ["words"] });
  });

  // The device sends the words and its name. It gets its own session, bound to its ID, and nothing else of the owner's.
  openRoute(app, server, "POST", "/api/v1/devices/pair/redeem", async (c, input) => {
    const line = server.system;
    if (line === null)
      throw new ApiError(503, "ERR_UNAVAILABLE", "this server has no kernel to pair with");
    // Everything that can be wrong with the request is looked at before the words are used up.
    const name = textIn(input.fields, "name", 100);
    const { invitation, owner } = server.pairings.redeem(textIn(input.fields, "words", 200));
    const made = await change(line, (kernel) =>
      kernel.call("trust.device_pair", { invitation, name }),
    );
    const { device, device_token } = made;
    if (device === null || device_token === null)
      throw new Error("the kernel did not pair the device");
    const { key, session } = await server.sessions
      .beginDevice(device.device_id, device_token, owner.grant, device.acts_for_owner)
      .catch((error: unknown) => takenBack(line, device.device_id, error));
    setCookie(c, server.cookie(), key, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/api/v1",
      maxAge: SESSION_SECONDS,
      // Only over HTTPS, which is the home-network listener.
      secure: server.secure,
    });
    const { device_id, paired_at } = device;
    const paired = {
      device: { device_id, name: device.name, paired_at },
      csrf_token: session.csrf,
    };
    try {
      return await answer(c, paired, 201, null, { asIs: ["csrf_token"] });
    } catch (error) {
      // The device never gets the token of its session, so nobody could use what was paired.
      server.sessions.endDevice(device_id);
      return takenBack(line, device_id, error);
    }
  });

  route(app, server, "DELETE", "/api/v1/devices/:id", async (c, session, input) => {
    const device_id = idOf(idIn(c));
    // Before the kernel is asked, because it may not know the device any more. Its streams close, and its tickets are worth nothing.
    server.sessions.endDevice(device_id);
    const dropped = await changeOnce(
      server,
      session,
      input,
      "trust.device_revoke",
      { device_id },
      "device-revoke",
    );
    return answer(c, dropped);
  });
}

/** The kernel has paired a device that got no session here, so nobody holds its token. It goes again, and the reason is said. */
async function takenBack(line: KernelLine, device_id: string, error: unknown): Promise<never> {
  try {
    await change(line, (kernel) => kernel.call("trust.device_revoke", { device_id }));
  } catch {
    throw new ApiError(
      503,
      "ERR_PAIRING_LEFT",
      "the device could not begin, and its pairing could not be taken back. The owner withdraws it in the list of the devices",
    );
  }
  throw error;
}
