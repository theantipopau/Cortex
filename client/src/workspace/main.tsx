import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Bundled locally for the desktop shell; no Google Fonts or CDN request.
import "@fontsource/sora/latin-400.css";
import "@fontsource/sora/latin-600.css";
import "@fontsource/sora/latin-700.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/geist-mono/latin-400.css";
import "@fontsource/geist-mono/latin-500.css";
import "@fontsource/geist-mono/latin-600.css";
import "@fontsource/geist-mono/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "@fontsource/jetbrains-mono/latin-700.css";
import "./typography.css";
import "../brand.css";
import { Workspace } from "./Workspace";

const api = window.overlayApi;
createRoot(document.getElementById("root")!).render(
  <StrictMode>{api ? <Workspace api={api} /> : <p style={{ color: "#d6e6f2", padding: 16 }}>overlayApi unavailable (run inside the Electron shell).</p>}</StrictMode>,
);
