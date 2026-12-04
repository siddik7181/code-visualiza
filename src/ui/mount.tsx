// Starts the page (the side panel or the web build): Kumo's theme follows the system's light / dark (Kumo reads data-mode on the root),
// and the app renders into #app, which isolates its stacking so Kumo's popups (menus, selects, tooltips) always sit on top.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@cloudflare/kumo/components/tooltip";
import { App, type AppApi, type AppProps } from "./App.js";

function followColorScheme() {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => (document.documentElement.dataset.mode = dark.matches ? "dark" : "light");
  apply();
  dark.addEventListener("change", apply);
}

/** Renders the app; resolves with its API (take / now) once it can run code. */
export function mount(props: Omit<AppProps, "onReady">): Promise<AppApi> {
  followColorScheme();
  return new Promise((resolve) =>
    createRoot(document.getElementById("app")).render(
      <StrictMode>
        <TooltipProvider>
          <App {...props} onReady={resolve} />
        </TooltipProvider>
      </StrictMode>,
    ),
  );
}
