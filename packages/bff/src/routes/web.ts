/** What the routes share: the session of a request, the envelopes, and the two ways to register a route. */
import type { HttpBindings } from "@hono/node-server";
import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Commands } from "../commands.ts";
import { ApiError, apiErrorOf } from "../errors.ts";
import type { Ports } from "../ports.ts";
import { isSame, type Session, type Sessions } from "../sessions.ts";
import type { FollowRequest } from "../stream/follow.ts";
import type { Places } from "../stream/places.ts";
import { API, API_VERSION, CSRF_HEADER, type Envelope } from "../wire.ts";
import type { Method } from "./catalog.ts";

export interface Server {
  readonly ports: Ports;
  readonly sessions: Sessions;
  readonly commands: Commands;
  readonly places: Places;
  /** The name of the cookie. It has the port in it, because browsers send a cookie to every port of a host. */
  readonly cookie: () => string;
  readonly now: () => number;
  /** Hears that somebody has signed in, for the terminal. */
  readonly onSignIn: () => void;
  readonly follow?: Pick<FollowRequest, "limits" | "pauseMs">;
  readonly aliveMs?: number;
}

export type App = Hono<{ Bindings: HttpBindings }>;
export type Request = Context<{ Bindings: HttpBindings }>;

export const answer = <T>(c: Request, data: T, status: ContentfulStatusCode = 200): Response =>
  c.json({ v: API_VERSION, ok: true, data } satisfies Envelope<T>, status);

export function refuse(c: Request, error: unknown): Response {
  const { code, message, retry, status } = apiErrorOf(error);
  const body: Envelope<never> = { v: API_VERSION, ok: false, error: { code, message, retry } };
  return c.json(body, status);
}

export function sessionOf(c: Request, { sessions, cookie }: Server): Session {
  const session = sessions.find(getCookie(c, cookie()));
  if (session === null) throw new ApiError(401, "ERR_SESSION", "sign in first");
  return session;
}

type Handler = (c: Request, session: Session) => Response | Promise<Response>;

/** A route behind a session. Everything but reading needs the token of the page too, which no other site can know. */
export function route(
  app: App,
  server: Server,
  method: Method,
  path: string,
  handle: Handler,
): void {
  app.on(method, `${API}${path}`, (c) => {
    const session = sessionOf(c, server);
    if (method !== "GET" && !isSame(c.req.header(CSRF_HEADER) ?? "", session.csrf))
      throw new ApiError(403, "ERR_CSRF", "the token of the page is missing or wrong");
    return handle(c, session);
  });
}
