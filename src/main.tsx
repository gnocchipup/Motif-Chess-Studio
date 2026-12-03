import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

// Printed on every boot: a stale `dist/index.html` and a fresh one look identical otherwise, and the
// first question about any bug report is which build produced it.
console.info(`Motif Chess Studio · build ${__BUILD_ID__}`);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
