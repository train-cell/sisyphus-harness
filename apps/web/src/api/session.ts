/** Who is signed in, and the one store of what the server has said. */
import type { SessionView } from "@harness/bff/wire";
import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect } from "react";
import { forgetBegun } from "../ui/begun.ts";
import { ApiFailed, get, isSignedOut, TOKEN, token } from "./client.ts";

const TRIES = 3;
export const isFinal = (error: unknown): boolean =>
  error instanceof ApiFailed && error.retry === "never";

export function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // What can be tried again is tried again. A refusal stays one.
        retry: (count, error) => count < TRIES && !isFinal(error),
        retryDelay: (count) => 300 * 2 ** count,
        refetchOnWindowFocus: true,
        staleTime: 1_000,
      },
    },
  });
}

const SESSION = ["session"];

/** The session, null when nobody has signed in, or undefined while the page asks. */
export function useSession() {
  return useQuery({
    queryKey: SESSION,
    queryFn: async ({ signal }): Promise<SessionView | null> => {
      // Without the token this window could only look on, and nobody would know why.
      if (token() === "") return null;
      try {
        return await get<SessionView>("/auth/session", { signal });
      } catch (error) {
        if (isSignedOut(error)) return null;
        throw error;
      }
    },
  });
}

const Signed = createContext<SessionView | null>(null);
export const SignedIn = Signed.Provider;
export function useSigned(): SessionView {
  const session = useContext(Signed);
  if (session === null) throw new Error("no session");
  return session;
}

/**
 * What was begun ends with the session: when the person signs out, when the server does not know it any more, and when another window has
 * signed out. In that one somebody else can be signed in before this page asks the server again, and only the new token says so here.
 */
export function useEnds(session: SessionView | null | undefined): void {
  const client = useQueryClient();
  const isOver = session === null;
  useEffect(() => {
    if (isOver) forgetBegun();
  }, [isOver]);
  useEffect(() => {
    const look = ({ key }: StorageEvent): void => {
      // Null: everything that the browser has kept for this address was thrown away.
      if (key !== TOKEN && key !== null) return;
      forgetBegun();
      void client.invalidateQueries({ queryKey: SESSION });
    };
    window.addEventListener("storage", look);
    return () => window.removeEventListener("storage", look);
  }, [client]);
}

/** Puts another session in the place of the old one. Whatever the old one has seen is thrown away with it. */
export function useNewSession(): (session: SessionView | null) => void {
  const client = useQueryClient();
  return useCallback(
    (session) => {
      client.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== SESSION[0] });
      client.setQueryData(SESSION, session);
    },
    [client],
  );
}

/** Looks whether the session is over when an answer says so. */
export function useOver(error: unknown): void {
  const client = useQueryClient();
  const isOver = isSignedOut(error);
  useEffect(() => {
    if (isOver) void client.invalidateQueries({ queryKey: SESSION });
  }, [client, isOver]);
}
