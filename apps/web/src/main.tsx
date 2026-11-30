import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Self-hosted (bundled by Vite): no request to a third-party font server.
import "@fontsource-variable/geist";
import { App } from "./App.js";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
