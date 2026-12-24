/** Signing in with the code of the terminal, the session itself, and tickets for a WebSocket. */
import { deleteCookie, setCookie } from "hono/cookie";
import { bodyOf, textIn } from "../body.ts";
import type { Session } from "../sessions.ts";
import { API, type NewSession, type NewTicket, type SessionView } from "../wire.ts";
import { type App, answer, type Request, route, type Server } from "./web.ts";

const PATH = "/auth/session";

export function authRoutes(app: App, server: Server): void {
  const { ports, sessions } = server;
  const view = (session: Session): SessionView => ({
    expires_at: new Date(session.expiresAt).toISOString(),
    project: ports.begin === null ? null : ports.project,
    command: ports.command,
  });

  // The only change without a session. The guard has seen that it comes from the page itself.
  app.post(`${API}${PATH}`, async (c) => {
    const code = textIn(await bodyOf(c.req.raw, ["code"]), "code", 64);
    const { key, session } = sessions.begin(code);
    setCookie(c, server.cookie(), key, {
      httpOnly: true,
      sameSite: "Strict",
      path: API,
      maxAge: Math.floor((session.expiresAt - server.now()) / 1_000),
    });
    server.onSignIn();
    const signedIn: NewSession = { ...view(session), csrf_token: session.csrf };
    return answer(c, signedIn, 201);
  });
  route(app, server, "GET", PATH, (c, session) => answer(c, view(session)));
  route(app, server, "DELETE", PATH, (c, session) => {
    sessions.end(session);
    deleteCookie(c, server.cookie(), { path: API });
    return answer(c, null);
  });
  route(app, server, "POST", "/auth/ws-ticket", (c: Request, session) =>
    answer(c, { ticket: sessions.ticket(session) } satisfies NewTicket, 201),
  );
}
