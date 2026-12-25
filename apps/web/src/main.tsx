import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./theme/theme.css";
import { App } from "./app/app.tsx";

const place = document.getElementById("page");
if (place === null) throw new Error("the page has no place");
createRoot(place).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
