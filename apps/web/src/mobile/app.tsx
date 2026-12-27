/**
 * The phone's page: a check of the pairing, the code that pairs the phone, and the four sections of the phone. Nothing here is a page of the
 * Studio: the phone's bundle has its own files and its own words.
 */
import type { SessionList, SessionView } from "@harness/bff/wire";
import { useCallback, useEffect, useMemo, useState } from "react";
import { call, forget, isWithdrawn, tokenNow } from "./api.ts";
import { Approvals } from "./approvals.tsx";
import { Chat, type Talk } from "./chat.tsx";
import { Context, type Ctx, type Language, type Link, useLive, type WhyKey } from "./context.ts";
import { useDraft } from "./draft.ts";
import { Icon, type Sign, State } from "./icons.tsx";
import { useKeyboardRoom } from "./keyboard.ts";
import { Overview } from "./overview.tsx";
import { usePolled } from "./poll.ts";
import { Redeem } from "./redeem.tsx";
import { Status } from "./status.tsx";
import { Voice } from "./voice.tsx";
import { el, en } from "./words.ts";

declare const __NAME__: string;
const NAME = __NAME__;

const LANGUAGE_KEY = "phone.language";
/** Reads that do not answer in a row before the line counts as off. One miss only says that it is reconnecting. */
const MISSES_TO_OFFLINE = 3;
/** While the server does not answer, the page asks again this often. The phone stays paired in the meantime. */
const OFFLINE_RETRY_MS = 3_000;
/** How often the phone asks whether it is still paired and whether it may act. */
const STANDING_MS = 10_000;
const SESSIONS_MS = 10_000;

function firstLanguage(): Language {
  try {
    const kept = localStorage.getItem(LANGUAGE_KEY);
    if (kept === "en" || kept === "el") return kept;
  } catch {
    // intentionally ignored: a browser that keeps nothing starts from the language of the phone
  }
  return navigator.language.toLowerCase().startsWith("el") ? "el" : "en";
}

type Phase =
  | { readonly kind: "checking" }
  | { readonly kind: "offline" }
  | { readonly kind: "redeem"; readonly why: WhyKey | null }
  | { readonly kind: "paired" };

type Tab = "chat" | "voice" | "approvals" | "status";
const TABS: readonly Tab[] = ["chat", "voice", "approvals", "status"];
const LINKS: Readonly<Record<Link, "ok" | "warn" | "fail">> = {
  online: "ok",
  reconnecting: "warn",
  offline: "fail",
};

export function App({ brought }: { readonly brought: string | null }) {
  const [language, setLanguageState] = useState<Language>(firstLanguage);
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [acts, setActs] = useState<boolean | null>(null);
  useKeyboardRoom();
  const [tab, setTab] = useState<Tab>("approvals");
  const words = language === "el" ? el : en;

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
    try {
      localStorage.setItem(LANGUAGE_KEY, next);
    } catch {
      // intentionally ignored: the choice holds for this page
    }
  }, []);

  // Every read of the server says whether it answered. One answer is enough to be online again; reads go on by themselves.
  const [line, setLine] = useState<{ readonly link: Link; readonly misses: number }>({
    link: "online",
    misses: 0,
  });
  const reportLink = useCallback((answered: boolean) => {
    setLine((before) => {
      if (answered)
        return before.link === "online" && before.misses === 0
          ? before
          : { link: "online", misses: 0 };
      const misses = before.misses + 1;
      const link: Link = misses >= MISSES_TO_OFFLINE ? "offline" : "reconnecting";
      return before.link === link && before.misses === misses ? before : { link, misses };
    });
  }, []);

  const withdrawn = useCallback((why?: WhyKey) => {
    forget();
    setActs(null);
    setLine({ link: "online", misses: 0 });
    setPhase({ kind: "redeem", why: why ?? null });
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = NAME;
  }, [language]);

  // A page that was reloaded asks the server whether its token is still good. Only a refusal with 401 ends the pairing. A server that does
  // not answer keeps the phone paired: the page says so, and asks again.
  useEffect(() => {
    if (tokenNow() === "") {
      setPhase({ kind: "redeem", why: null });
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => {
      call<SessionView>("GET", "/auth/session")
        .then((view) => {
          if (!alive) return;
          setActs(view.phone?.acts ?? false);
          setPhase({ kind: "paired" });
        })
        .catch((error: unknown) => {
          if (!alive) return;
          if (isWithdrawn(error)) {
            forget();
            setPhase({ kind: "redeem", why: "signedOut" });
          } else {
            setPhase({ kind: "offline" });
            timer = setTimeout(check, OFFLINE_RETRY_MS);
          }
        });
    };
    check();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);

  const value = useMemo<Ctx>(
    () => ({ words, language, setLanguage, withdrawn, link: line.link, reportLink, acts }),
    [words, language, setLanguage, withdrawn, line.link, reportLink, acts],
  );

  return (
    <Context.Provider value={value}>
      <div className="shell" lang={language}>
        <header className="top">
          <h1>{NAME}</h1>
          {/* Before the pairing, and while the page finds out, nobody knows of a line, so nothing is said of one. */}
          {phase.kind === "paired" ? (
            <State role="status" sign={LINKS[line.link]}>
              {line.link === "online"
                ? words.linkOnline
                : line.link === "reconnecting"
                  ? words.linkReconnecting
                  : words.linkOffline}
            </State>
          ) : null}
          <button type="button" onClick={() => setLanguage(language === "el" ? "en" : "el")}>
            {words.language}
          </button>
        </header>
        {phase.kind === "offline" ? (
          <main className="body">
            <State sign="warn" role="alert">
              {words.linkReconnecting}
            </State>
          </main>
        ) : null}
        {phase.kind === "checking" ? (
          <main className="body" aria-busy="true">
            <State sign="wait" role="status">
              {words.checking}
            </State>
          </main>
        ) : null}
        {phase.kind === "redeem" ? (
          <Redeem
            why={phase.why}
            brought={brought}
            onPaired={() => {
              setPhase({ kind: "paired" });
            }}
          />
        ) : null}
        {phase.kind === "paired" ? (
          <Paired tab={tab} onTab={setTab} onActs={setActs} onSignOut={() => withdrawn()} />
        ) : null}
      </div>
    </Context.Provider>
  );
}

function Paired({
  tab,
  onTab,
  onActs,
  onSignOut,
}: {
  readonly tab: Tab;
  readonly onTab: (tab: Tab) => void;
  readonly onActs: (acts: boolean) => void;
  readonly onSignOut: () => void;
}) {
  const { words } = useLive();
  const labels: Record<Tab, string> = {
    chat: words.tabChat,
    voice: words.tabVoice,
    approvals: words.tabApprovals,
    status: words.tabStatus,
  };
  // The owner can take the right to act away at any time, or withdraw the phone. The page hears of both, whatever tab is open.
  const standing = usePolled<SessionView>("/auth/session", STANDING_MS);
  useEffect(() => {
    if (standing.data !== undefined) onActs(standing.data.phone?.acts ?? false);
  }, [standing.data, onActs]);
  // What is chosen and what is written stays while the person looks at another tab.
  const talks = tab === "chat" || tab === "voice";
  const listed = usePolled<SessionList>(talks ? "/sessions?limit=20" : null, SESSIONS_MS);
  const [chosen, choose] = useState<string | null>(null);
  const draft = useDraft();
  const talk: Talk = { listed, chosen, choose, draft };
  return (
    <>
      <main className="body">
        {tab === "approvals" ? (
          <>
            <Overview />
            <Approvals />
          </>
        ) : null}
        {tab === "chat" ? <Chat talk={talk} /> : null}
        {tab === "voice" ? <Voice talk={talk} onSent={() => onTab("chat")} /> : null}
        {tab === "status" ? <Status /> : null}
        <p className="help">
          <button type="button" onClick={() => void signOut(onSignOut)}>
            {words.signOut}
          </button>
        </p>
      </main>
      <nav className="tabs" aria-label={words.tabs}>
        {TABS.map((one) => (
          <TabButton
            key={one}
            sign={one}
            label={labels[one]}
            isCurrent={tab === one}
            onPress={() => {
              onTab(one);
              window.scrollTo(0, 0);
            }}
          />
        ))}
      </nav>
    </>
  );
}

function TabButton({
  sign,
  label,
  isCurrent,
  onPress,
}: {
  readonly sign: Sign;
  readonly label: string;
  readonly isCurrent: boolean;
  readonly onPress: () => void;
}) {
  return (
    <button type="button" aria-current={isCurrent ? "page" : undefined} onClick={onPress}>
      <Icon sign={sign} />
      <span>{label}</span>
    </button>
  );
}

async function signOut(done: () => void): Promise<void> {
  try {
    await call("DELETE", "/auth/session");
  } catch {
    // intentionally ignored: the page forgets its token either way, and the server ends the session on its own too
  }
  done();
}
