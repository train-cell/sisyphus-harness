/** The frame of the page: who may see it, the bar at the top, and which view the address names. */
import { QueryClientProvider } from "@tanstack/react-query";
import { Component, type ReactNode, useState } from "react";
import { go, useRunId } from "./address.ts";
import { change } from "./api.ts";
import { newClient, SignedIn, useNewSession, useSession } from "./data.ts";
import { Icon } from "./icons.tsx";
import { useLayout } from "./layout.ts";
import { NAME } from "./name.ts";
import { Button, Wrong } from "./parts.tsx";
import { RunPage } from "./run-page.tsx";
import { SignIn } from "./sign-in.tsx";
import { Start } from "./start.tsx";
import { useWords } from "./words/index.ts";

export function App() {
  const [client] = useState(newClient);
  return (
    <Guarded>
      <QueryClientProvider client={client}>
        <Frame />
      </QueryClientProvider>
    </Guarded>
  );
}

function Frame() {
  const words = useWords();
  const session = useSession();
  const runId = useRunId();
  return (
    <>
      <a
        href="#content"
        className="sr-only z-20 rounded-md bg-amber px-4 py-2 text-on-amber focus:not-sr-only focus:fixed focus:start-2 focus:top-2"
      >
        {words.skip}
      </a>
      <Bar isSignedIn={session.data != null} />
      {session.data != null ? (
        <SignedIn value={session.data}>
          {runId === null ? <Start /> : <RunPage key={runId} runId={runId} />}
        </SignedIn>
      ) : (
        <main id="content" tabIndex={-1} className="mx-auto max-w-lg p-4 sm:pt-16">
          {session.data === null ? (
            <SignIn />
          ) : session.isError ? (
            <Wrong error={session.error} onAgain={() => void session.refetch()} />
          ) : (
            <p role="status">{words.loading}</p>
          )}
        </main>
      )}
    </>
  );
}

function Bar({ isSignedIn }: { isSignedIn: boolean }) {
  const words = useWords();
  const { theme, language, set } = useLayout();
  return (
    <header className="flex flex-wrap items-center gap-x-1 border-b border-subtle bg-canvas px-2 py-1 sm:px-4">
      <a
        href="/"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          go("/");
        }}
        className="me-auto inline-flex min-h-8 items-center gap-2 rounded px-1 font-semibold tracking-tight hover:text-amber"
      >
        <Icon sign="boulder" className="text-amber" />
        {NAME}
        <span className="sr-only"> – {words.home}</span>
      </a>
      <Button
        isSmall
        look="quiet"
        lang={language === "el" ? "en" : "el"}
        onClick={() => set({ language: language === "el" ? "en" : "el" })}
      >
        {words.otherLanguage}
      </Button>
      <Button
        isSmall
        look="quiet"
        sign={theme === "dark" ? "sun" : "moon"}
        onClick={() => set({ theme: theme === "dark" ? "light" : "dark" })}
      >
        <span className="sr-only sm:not-sr-only">
          {theme === "dark" ? words.toLight : words.toDark}
        </span>
      </Button>
      {isSignedIn && <SignOut />}
    </header>
  );
}

function SignOut() {
  const words = useWords();
  const { data: session } = useSession();
  const setSession = useNewSession();
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const leave = async () => {
    if (session == null) return;
    setBusy(true);
    try {
      await change("DELETE", "/auth/session", session);
      setSession(null);
    } catch (why) {
      // The server still knows the session, so the page does not say that it is over.
      setError(why);
      setBusy(false);
    }
  };
  return (
    <>
      <Button isSmall look="quiet" isBusy={isBusy} onClick={() => void leave()}>
        {words.signOut}
      </Button>
      {error !== null && (
        <div className="basis-full py-2">
          <Wrong error={error} onAgain={() => void leave()} />
        </div>
      )}
    </>
  );
}

/** A mistake of the page itself. An empty window would look as if nothing happened. */
class Guarded extends Component<{ children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override render() {
    return this.state.error === null ? this.props.children : <Mistake error={this.state.error} />;
  }
}

function Mistake({ error }: { error: unknown }) {
  const words = useWords();
  return (
    <main className="mx-auto max-w-lg space-y-4 p-4">
      <Wrong error={error} />
      <Button look="main" sign="again" onClick={() => location.reload()}>
        {words.reload}
      </Button>
    </main>
  );
}
