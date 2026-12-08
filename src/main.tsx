import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/pacifico/latin-400.css";
import "@fontsource/pacifico/latin-ext-400.css";
import "./App.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
