/**
 * Pictures for a message (plan §14, H15 "Mobile"). A page sends the bytes, and the server looks at their size and gives them to the maker, which
 * looks at their kind and makes the picture anew from its points. A message then names it by its ID (`message-words.ts`).
 */
import { createHash } from "node:crypto";
import { bytesIn, textIn } from "../body.ts";
import { ApiError } from "../errors.ts";
import { oneAtOnce } from "../in-turn.ts";
import { MOST_GIVEN_BYTES } from "../picture-wire.ts";
import type { Session } from "../sessions.ts";
import { actsNow } from "./acting.ts";
import { sessionFor } from "./sessions.ts";
import { of } from "./setup.ts";
import { type App, answer, route, type Server } from "./web.ts";

export function pictureRoutes(app: App, server: Server): void {
  // Making a picture is work of this computer, so one of a session is made at a time.
  const making = new WeakSet<Session>();
  route(app, server, "POST", "/api/v1/pictures", async (c, session, input) => {
    if (!(await actsNow(server, session)))
      throw new ApiError(403, "ERR_DENIED", "this phone only reads, so it sends no picture");
    const bytes = bytesIn(input.fields, "picture", MOST_GIVEN_BYTES);
    // A conversation goes on with its own model, and a new one begins with the chosen one.
    const talk =
      input.fields.session_id === undefined
        ? null
        : await sessionFor(server, session, textIn(input.fields, "session_id", 200));
    const { give } = of(server, "pictures");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const made = await server.commands.once(
      session,
      input.commandId,
      { act: "picture", sha256, session_id: talk?.session_id ?? null },
      "asks",
      () =>
        oneAtOnce(making, session, "another picture is made ready now", async () => {
          const found = await give(bytes, talk?.model_profile ?? null);
          if ("refused" in found)
            throw new ApiError(
              found.refused === "ERR_PICTURE_UNSEEN" ? 409 : 400,
              found.refused,
              found.why,
            );
          return found;
        }),
    );
    return answer(c, made, 201);
  });
}
