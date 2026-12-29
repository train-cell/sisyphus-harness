/** The frame of the page: who may see it, the pages at the side, and which one the address names. */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  Component,
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { signOut } from "../api/client.ts";
import { newClient, SignedIn, useEnds, useNewSession, useSession } from "../api/session.ts";
import { isRunId, linkTo, partsOf, usePath } from "../ui/address.ts";
import { Dialog } from "../ui/dialog.tsx";
import { useWide } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { useLayout } from "../ui/layout.ts";
import { NAME } from "../ui/name.ts";
import { Page } from "../ui/page.tsx";
import { Button, Wrong } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";
import { Computer, ComputerButton } from "./computer.tsx";
import { useStudioPages } from "./organs.ts";
import { type PageEntry, type PageProps, pageAt } from "./page-entry.ts";
import { Palette } from "./palette.tsx";
import { Rail } from "./rail.tsx";
import { FIND, useShortcuts } from "./shortcuts.ts";
import { SignIn } from "./sign-in.tsx";
import { useFrameWords } from "./words.ts";

const RunPage = lazy(async () => ({ default: (await import("../run/run-page.tsx")).RunPage }));
const LinkPage = lazy(async () => ({ default: (await import("../run/link-page.tsx")).LinkPage }));

/**
 * `handed` is the code that the address gave, when the page was opened with one (the desktop window does). The page offers it once:
 * a form that is drawn again later (after a sign-out, say) must not send a code that is used already.
 */
export function App({ handed = null }: { handed?: string | null }) {
  const [client] = useState(newClient);
  const [offered, setOffered] = useState(handed);
  const used = useCallback(() => setOffered(null), []);
  return (
    <Guarded>
      <QueryClientProvider client={client}>
        <Frame handed={offered} onUsed={used} />
      </QueryClientProvider>
    </Guarded>
  );
}

function Frame({ handed, onUsed }: { handed: string | null; onUsed: () => void }) {
  const words = useWords();
  const session = useSession();
  useEnds(session.data);
  const isIn = session.data != null;
  // Whoever has just come in through the form stood in it, and it is gone. A page that opens with a session keeps what the browser does.
  const wasOut = useRef(false);
  if (session.data === null) wasOut.current = true;
  // A code is for a page that nobody has signed in. When a session holds already, the code would undo the next sign-out.
  useEffect(() => {
    if (isIn && handed !== null) onUsed();
  }, [isIn, handed, onUsed]);
  return (
    <>
      {/* biome-ignore lint/a11y/useValidAnchor: it goes to a place of this page, and only its trace in the address is left out */}
      <a
        href="#content"
        onClick={(event) => {
          // The address stays as it is: on some pages what stands behind its last sign has a meaning.
          event.preventDefault();
          document.getElementById("content")?.focus();
        }}
        className="sr-only z-30 rounded-md bg-amber px-4 py-2 text-on-amber focus:not-sr-only focus:fixed focus:start-2 focus:top-2"
      >
        {words.skip}
      </a>
      {session.data != null ? (
        <SignedIn value={session.data}>
          <Studio isEntered={wasOut.current} />
        </SignedIn>
      ) : (
        <>
          <header className="flex flex-wrap items-center gap-1 border-b border-subtle px-2 py-1 sm:px-4">
            <Brand />
            <Choices />
          </header>
          <main id="content" tabIndex={-1} className="mx-auto max-w-lg p-4 sm:pt-16">
            {session.data !== null && <h1 className="sr-only">{NAME}</h1>}
            {session.data === null ? (
              <SignIn handed={handed} onUsed={onUsed} />
            ) : session.isError ? (
              <Wrong error={session.error} onAgain={() => void session.refetch()} />
            ) : (
              <p role="status">{words.loading}</p>
            )}
          </main>
        </>
      )}
    </>
  );
}

function Studio({ isEntered }: { isEntered: boolean }) {
  const words = useFrameWords();
  const isWide = useWide();
  const [isFinding, setFinding] = useState(false);
  const [isMenu, setMenu] = useState(false);
  const { rail, set } = useLayout();
  const isOpen = rail === "open" || (rail === null && innerWidth >= OPEN_FROM);
  useShortcuts(useCallback(() => setFinding(true), []));
  // A window that got wide has the pages at its side, so the menu over the page has nothing more to do.
  useEffect(() => {
    if (isWide) setMenu(false);
  }, [isWide]);

  const find = (
    <button
      type="button"
      onClick={() => {
        setMenu(false);
        setFinding(true);
      }}
      aria-keyshortcuts={FIND.spoken}
      title={isOpen || !isWide ? undefined : `${words.find} (${FIND.shown})`}
      className="flex min-h-10 w-full items-center gap-3 rounded-md border border-control px-3 text-start text-secondary hover:bg-elevated hover:text-primary"
    >
      <Icon sign="find" />
      <span className={isOpen || !isWide ? "min-w-0 flex-1" : "sr-only"}>{words.find}</span>
      {(isOpen || !isWide) && (
        <span aria-hidden="true" className="text-xs text-muted">
          {FIND.shown}
        </span>
      )}
    </button>
  );

  return (
    <div className="lg:grid lg:grid-cols-[auto_minmax(0,1fr)]">
      {isWide ? (
        <aside
          aria-label={words.menu}
          className={`sticky top-0 flex h-dvh flex-col gap-4 overflow-y-auto border-e border-subtle bg-canvas py-3 ${isOpen ? "w-64 px-3" : "w-16 px-2"}`}
        >
          <div className={`flex items-center gap-1 ${isOpen ? "" : "flex-col"}`}>
            <Brand isShort={!isOpen} />
            <button
              type="button"
              aria-expanded={isOpen}
              title={isOpen ? words.closeRail : words.openRail}
              onClick={() => set({ rail: isOpen ? "closed" : "open" })}
              className="inline-flex size-9 items-center justify-center rounded-md text-secondary hover:bg-elevated hover:text-primary"
            >
              <Icon sign="side" />
              <span className="sr-only">{isOpen ? words.closeRail : words.openRail}</span>
            </button>
          </div>
          {find}
          <Rail isOpen={isOpen} />
          <div className={`mt-auto flex flex-wrap gap-1 ${isOpen ? "" : "flex-col"}`}>
            <ComputerButton isShort={!isOpen} />
            <Choices isShort />
            <SignOut isShort={!isOpen} />
          </div>
        </aside>
      ) : (
        <header className="flex flex-wrap items-center gap-1 border-b border-subtle px-2 py-1 sm:px-4">
          <Button isSmall look="quiet" sign="menu" onClick={() => setMenu(true)}>
            {words.menu}
          </Button>
          <Brand />
          <Dialog isSide isOpen={isMenu} onClose={() => setMenu(false)} title={NAME}>
            <div className="space-y-5">
              {find}
              <Rail isOpen onGone={() => setMenu(false)} />
              <div className="flex flex-wrap gap-1 border-t border-subtle pt-4">
                <ComputerButton isShort={false} />
                <Choices />
                <SignOut />
              </div>
              <Button onClick={() => setMenu(false)}>{words.close}</Button>
            </div>
          </Dialog>
        </header>
      )}
      <div className="min-w-0">
        <View isEntered={isEntered} />
      </div>
      <Palette isOpen={isFinding} onClose={() => setFinding(false)} />
      <Computer />
    </div>
  );
}

/** From this width on the names of the pages take nothing away from the page itself. */
const OPEN_FROM = 1_280;

/** Each page is asked for once, and stays when somebody comes back to it. */
const loaded = new Map<PageEntry, ComponentType<PageProps>>();
function componentOf(page: PageEntry): ComponentType<PageProps> {
  const known = loaded.get(page) ?? lazy(page.load);
  loaded.set(page, known);
  return known;
}

function View({ isEntered }: { isEntered: boolean }) {
  const path = usePath();
  const first = useRef(path);
  const [area, runId, ...more] = partsOf(path);
  const isRun = area === "runs" && runId !== undefined && more.length === 0 && isRunId(runId);
  const isLink = area === "s";
  const pages = useStudioPages();
  const found = useMemo(() => pageAt(path, pages), [path, pages]);
  const Shown = found === null ? null : componentOf(found.page);
  // The same page with another thing below it stays, and gets only the new words.
  const key = isRun || isLink ? path : (found?.page.path ?? "nowhere");
  return (
    <Guarded key={key}>
      <Suspense fallback={<Coming />}>
        {isRun ? (
          <RunPage runId={runId} />
        ) : isLink ? (
          <LinkPage rest={partsOf(path).slice(1)} />
        ) : Shown === null || found === null ? (
          <Nowhere />
        ) : (
          <Shown rest={found.rest} />
        )}
        <Arrived isMoved={isEntered || path !== first.current} />
      </Suspense>
    </Guarded>
  );
}

/** Who has gone to another page, or has just signed in, begins at its content, also with a keyboard or a screen reader. */
function Arrived({ isMoved }: { isMoved: boolean }) {
  const isAsked = useRef(isMoved);
  useEffect(() => {
    if (isAsked.current) document.getElementById("content")?.focus({ preventScroll: true });
  }, []);
  return null;
}

function Coming() {
  const words = useWords();
  return (
    <main id="content" tabIndex={-1} className="p-4 outline-none sm:p-8">
      <h1 className="sr-only">{NAME}</h1>
      <p role="status">{words.loading}</p>
    </main>
  );
}

function Nowhere() {
  const { nowhere } = useFrameWords();
  return (
    <Page title={nowhere.title} about={nowhere.about}>
      <a
        {...linkTo("/")}
        className="inline-flex min-h-11 items-center rounded-md bg-amber px-4 py-2 font-semibold text-on-amber hover:bg-amber-hover"
      >
        {nowhere.back}
      </a>
    </Page>
  );
}

function Brand({ isShort = false }: { isShort?: boolean }) {
  const words = useWords();
  return (
    <a
      {...linkTo("/")}
      className="me-auto inline-flex min-h-9 min-w-9 items-center justify-center gap-2 rounded px-1 font-semibold tracking-tight whitespace-nowrap hover:text-amber"
    >
      <Icon sign="boulder" className="text-amber" />
      <span className={isShort ? "sr-only" : ""}>{NAME}</span>
      <span className="sr-only"> – {words.home}</span>
    </a>
  );
}

/** The language and the colors. `isShort`: the sign alone, with its words for whoever hears the page and as a hint. */
function Choices({ isShort = false }: { isShort?: boolean }) {
  const words = useWords();
  const { theme, language, set } = useLayout();
  const colors = theme === "dark" ? words.toLight : words.toDark;
  return (
    <>
      <Button
        isSmall
        look="quiet"
        lang={language === "el" ? "en" : "el"}
        onClick={() => set({ language: language === "el" ? "en" : "el" })}
      >
        {isShort ? (
          <>
            <span aria-hidden="true">{language === "el" ? "EN" : "ΕΛ"}</span>
            <span className="sr-only">{words.otherLanguage}</span>
          </>
        ) : (
          words.otherLanguage
        )}
      </Button>
      <Button
        isSmall
        look="quiet"
        sign={theme === "dark" ? "sun" : "moon"}
        title={colors}
        onClick={() => set({ theme: theme === "dark" ? "light" : "dark" })}
      >
        <span className={isShort ? "sr-only" : "sr-only sm:not-sr-only"}>{colors}</span>
      </Button>
    </>
  );
}

function SignOut({ isShort = false }: { isShort?: boolean }) {
  const words = useWords();
  const setSession = useNewSession();
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const leave = async () => {
    setBusy(true);
    try {
      await signOut();
      setSession(null);
    } catch (why) {
      // The server still knows the session, so the page does not say that it is over.
      setError(why);
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        isSmall
        look="quiet"
        sign="leave"
        title={words.signOut}
        isBusy={isBusy}
        onClick={() => void leave()}
      >
        <span className={isShort ? "sr-only" : ""}>{words.signOut}</span>
      </Button>
      {error !== null && (
        <div className="basis-full py-2">
          <Wrong error={error} onAgain={() => void leave()} />
        </div>
      )}
    </>
  );
}

/** A mistake of the page itself, or a part of it that did not arrive. An empty window would look as if nothing happened. */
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
    <main id="content" tabIndex={-1} className="mx-auto max-w-lg space-y-4 p-4 outline-none">
      <Wrong error={error} />
      <Button look="main" sign="again" onClick={() => location.reload()}>
        {words.reload}
      </Button>
    </main>
  );
}
