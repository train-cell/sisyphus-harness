/**
 * The phone's page: a check of the pairing, the code that pairs the phone, and the four sections of the phone. Nothing here is a page of the
 * Studio: the phone's bundle has its own files and its own words.
 */
import type { SessionView } from "@harness/bff/wire";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { call, forget, isWithdrawn, tokenNow } from "./api.ts";
import { Approvals } from "./approvals.tsx";
import { Chat } from "./chat.tsx";
import { Context, type Ctx, type Language, useLive, type WhyKey } from "./context.ts";
import { Redeem } from "./redeem.tsx";
import { Status } from "./status.tsx";
import { Voice } from "./voice.tsx";
import { el, en } from "./words.ts";

declare const __NAME__: string;
const NAME = __NAME__;

const LANGUAGE_KEY = "phone.language";
/** While the server does not answer, the page asks again this often. The phone stays paired in the meantime. */
const OFFLINE_RETRY_MS = 3_000;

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

type Tab = "approvals" | "chat" | "voice" | "status";
const TABS: readonly Tab[] = ["approvals", "chat", "voice", "status"];

export function App() {
  const [language, setLanguageState] = useState<Language>(firstLanguage);
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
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

  const withdrawn = useCallback((why?: WhyKey) => {
    forget();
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
        .then(() => {
          if (alive) setPhase({ kind: "paired" });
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
    () => ({ words, language, setLanguage, withdrawn }),
    [words, language, setLanguage, withdrawn],
  );

  return (
    <Context.Provider value={value}>
      <div className="shell" lang={language}>
        <header className="top">
          <h1>{NAME}</h1>
          <button type="button" onClick={() => setLanguage(language === "el" ? "en" : "el")}>
            {words.language}
          </button>
        </header>
        {phase.kind === "offline" ? (
          <main className="body">
            <p className="warn" role="alert">
              {words.unreachable}
            </p>
          </main>
        ) : null}
        {phase.kind === "checking" ? (
          <main className="body" aria-busy="true">
            <p className="note" role="status">
              {words.checking}
            </p>
          </main>
        ) : null}
        {phase.kind === "redeem" ? (
          <Redeem
            why={phase.why}
            onPaired={() => {
              setPhase({ kind: "paired" });
            }}
          />
        ) : null}
        {phase.kind === "paired" ? (
          <Paired tab={tab} onTab={setTab} onSignOut={() => withdrawn()} />
        ) : null}
      </div>
    </Context.Provider>
  );
}

function Paired({
  tab,
  onTab,
  onSignOut,
}: {
  readonly tab: Tab;
  readonly onTab: (tab: Tab) => void;
  readonly onSignOut: () => void;
}) {
  const { words } = useLive();
  const labels: Record<Tab, string> = {
    approvals: words.tabApprovals,
    chat: words.tabChat,
    voice: words.tabVoice,
    status: words.tabStatus,
  };
  return (
    <>
      <main className="body">
        {tab === "approvals" ? <Approvals /> : null}
        {tab === "chat" ? <Chat /> : null}
        {tab === "voice" ? <Voice /> : null}
        {tab === "status" ? <Status /> : null}
        <p className="help">
          <button type="button" onClick={() => void signOut(onSignOut)}>
            {words.signOut}
          </button>
        </p>
      </main>
      <nav className="tabs" aria-label={words.tabs}>
        {TABS.map((one) => (
          <TabButton key={one} current={tab === one} onPress={() => onTab(one)}>
            {labels[one]}
          </TabButton>
        ))}
      </nav>
    </>
  );
}

function TabButton({
  current,
  onPress,
  children,
}: {
  readonly current: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button type="button" aria-current={current ? "page" : undefined} onClick={onPress}>
      {children}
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
