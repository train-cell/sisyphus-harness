import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./theme/theme.css";
import { takeCodeFromAddress } from "./api/sign-in-address.ts";
import { App } from "./app/app.tsx";

const place = document.getElementById("page");
if (place === null) throw new Error("the page has no place");
// Before the page asks the server anything, the code of the address is taken out of it.
const handed = takeCodeFromAddress();
createRoot(place).render(
  <StrictMode>
    <App handed={handed} />
  </StrictMode>,
);
