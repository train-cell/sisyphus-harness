import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./page.css";
import { App } from "./run/app.tsx";

const place = document.getElementById("page");
if (place === null) throw new Error("the page has no place");
createRoot(place).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
