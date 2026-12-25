/** Signing in with the code of the terminal, the session itself, and tickets for a WebSocket. */
import { deleteCookie, setCookie } from "hono/cookie";
import { textIn } from "../body.ts";
import { SESSION_SECONDS, type Session } from "../sessions.ts";
import type { NewSession, NewTicket, SessionView } from "../wire.ts";
import { type App, answer, openRoute, type Request, route, type Server } from "./web.ts";

export function authRoutes(app: App, server: Server): void {
  const { ports, sessions } = server;
  const view = (session: Session): SessionView => ({
    expires_at: new Date(session.expiresAt).toISOString(),
    project: ports.begin === null ? null : ports.project,
    command: ports.command,
  });

  // The only change without a session. The guard has seen that it comes from the page itself.
  openRoute(app, server, "POST", "/api/v1/auth/session", (c, { fields }) => {
    const code = textIn(fields, "code", 64);
    const { key, session } = sessions.begin(code);
    setCookie(c, server.cookie(), key, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/api/v1",
      maxAge: SESSION_SECONDS,
      secure: server.secure,
    });
    server.onSignIn();
    const signedIn: NewSession = { ...view(session), csrf_token: session.csrf };
    return answer(c, signedIn, 201);
  });
  route(app, server, "GET", "/api/v1/auth/session", (c, session) => answer(c, view(session)));
  route(app, server, "DELETE", "/api/v1/auth/session", (c, session) => {
    sessions.end(session);
    deleteCookie(c, server.cookie(), { path: "/api/v1", secure: server.secure });
    return answer(c, null);
  });
  route(app, server, "POST", "/api/v1/auth/ws-ticket", (c: Request, session) =>
    answer(c, { ticket: sessions.ticket(session) } satisfies NewTicket, 201),
  );
}
