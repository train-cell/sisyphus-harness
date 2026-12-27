/** The phone's page. It is its own bundle with its own HTML, served under /m (plan Appendix C, H15). */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./mobile.css";
import { App } from "./app.tsx";
import { takeWords } from "./brought.ts";

const place = document.getElementById("phone");
if (place === null) throw new Error("the page has no place");
// The worker keeps the shell of the page, so the page opens on a broken line. Where the browser checks script addresses, the address
// comes from the one policy the page allows, which returns the same address and nothing else.
// Some browsers have no trusted types; the page then takes the plain address.
type TrustedFactory = {
  createPolicy(
    name: string,
    rules: { createScriptURL: (url: string) => string },
  ): { createScriptURL(url: string): string };
};
if ("serviceWorker" in navigator) {
  const factory = (window as unknown as { trustedTypes?: TrustedFactory }).trustedTypes;
  const address = factory
    ? factory
        .createPolicy("phone-worker", { createScriptURL: () => "./sw.js" })
        .createScriptURL("./sw.js")
    : "./sw.js";
  // intentionally ignored: the page works without its worker, which only keeps a shell for a broken line.
  navigator.serviceWorker.register(address).catch(() => undefined);
}
const brought = takeWords();
createRoot(place).render(
  <StrictMode>
    <App brought={brought} />
  </StrictMode>,
);
