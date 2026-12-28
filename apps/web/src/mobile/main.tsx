/** The phone's page. It is its own bundle with its own HTML, served under /m (plan Appendix C, H15). */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./mobile.css";
import { App } from "./app.tsx";
import { takeWords } from "./brought.ts";
import { isTrusted } from "./trust.ts";

const place = document.getElementById("phone");
if (place === null) throw new Error("the page has no place");
// Asks for the worker, and with it whether the phone trusts the certificate.
void isTrusted();
const brought = takeWords();
createRoot(place).render(
  <StrictMode>
    <App brought={brought} />
  </StrictMode>,
);
