import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Polices auto-hébergées (CSP font-src 'self') : titres, texte, étiquettes.
import "@fontsource-variable/funnel-display/wght.css";
import "@fontsource-variable/funnel-sans/wght.css";
import "@fontsource-variable/martian-mono/wdth.css";
import { App } from "./App";
import { applyTheme, readTheme } from "./theme";
import "./design/tokens.css";
import "./design/base.css";
import "./design/components.css";
import "./design/shell.css";
import "./design/pages.css";
import "./design/home.css";
import "./design/agents.css";
import "./design/work.css";
import "./design/loader.css";
import "./design/pixel.css";
import "./design/appearance.css";

applyTheme(readTheme());

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
