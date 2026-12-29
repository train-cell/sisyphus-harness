/**
 * Whether this phone trusts the certificate of the computer (plan Appendix C, "Home-LAN mode": an untrusted one blocks the pairing and the live
 * microphone). Whoever goes past the warning of the browser sees a page all the same, and somebody else in the network could have shown it.
 *
 * No page may ask for the certificate. But a browser takes the worker of a page only over a connection that it trusts itself, whatever the
 * person has pressed. So a worker that did not come, while the page gets the same file, says that the connection is not trusted.
 */
import { useEffect, useState } from "react";

/** By its whole path: the page answers at `/m` too, and from there `./sw.js` would be another file, so that nobody would hear of the certificate. */
const WORKER = `${import.meta.env.BASE_URL}sw.js`;

// Where the browser checks script addresses, the address comes from the one policy the page allows, which returns the same address and
// nothing else. Some browsers have no trusted types; the page then takes the plain address.
type TrustedFactory = {
  createPolicy(
    name: string,
    rules: { createScriptURL: (url: string) => string },
  ): { createScriptURL(url: string): string };
};
let address: string | null = null;
const addressOfWorker = (): string => {
  const factory = (window as unknown as { trustedTypes?: TrustedFactory }).trustedTypes;
  address ??= factory
    ? factory
        .createPolicy("phone-worker", { createScriptURL: () => WORKER })
        .createScriptURL(WORKER)
    : WORKER;
  return address;
};

/** Null: the browser has no worker for this page, or there was no line, so nobody knows. */
async function ask(): Promise<boolean | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    // The worker keeps the shell of the page, so the page opens on a broken line. The page works without it.
    await navigator.serviceWorker.register(addressOfWorker());
    return true;
  } catch {
    if (location.protocol !== "https:") return null;
    // intentionally ignored: without a line nobody knows, and null says so.
    const same = await fetch(WORKER, { cache: "no-store" }).catch(() => null);
    return same?.ok === true ? false : null;
  }
}

let told: Promise<boolean | null> | null = null;

/** False only when the browser has said it. What nobody knows is asked again the next time. */
export async function isTrusted(): Promise<boolean> {
  told ??= ask();
  const answer = await told;
  if (answer === null) told = null;
  return answer !== false;
}

/** The same for what a page shows: true until the browser has said something else. */
export function useTrusted(): boolean {
  const [trusted, setTrusted] = useState(true);
  useEffect(() => {
    let isGone = false;
    void isTrusted().then((answer) => {
      if (!isGone) setTrusted(answer);
    });
    return () => {
      isGone = true;
    };
  }, []);
  return trusted;
}
