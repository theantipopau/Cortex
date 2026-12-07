import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/sora/latin-400.css";
import "@fontsource/sora/latin-600.css";
import "@fontsource/sora/latin-700.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/geist-mono/latin-400.css";
import "@fontsource/geist-mono/latin-600.css";
import "../workspace/typography.css";
import "../brand.css";
import "./wall-api";
import { WallRoot } from "./WallDisplay";

createRoot(document.getElementById("root")!).render(<StrictMode><WallRoot /></StrictMode>);
