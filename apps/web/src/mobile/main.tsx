/** The phone's page. It is its own bundle with its own HTML, served under /m (plan Appendix C, H15). */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./mobile.css";
import { App } from "./app.tsx";

const place = document.getElementById("phone");
if (place === null) throw new Error("the page has no place");
// The worker keeps the shell of the page, so the page opens on a broken line. Where the browser checks script addresses, the address
// comes from the one policy the page allows, which returns the same address and nothing else.
if ("serviceWorker" in navigator) {
  const address = window.trustedTypes
    ? window.trustedTypes
        .createPolicy("phone-worker", { createScriptURL: () => "./sw.js" })
        .createScriptURL("./sw.js")
    : "./sw.js";
  navigator.serviceWorker.register(address).catch(() => undefined);
}
createRoot(place).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
