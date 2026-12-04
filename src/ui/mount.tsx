// Starts the page (the side panel or the web build): light or dark as picked, or the system's (theme.ts; Kumo reads data-mode on <html>),
// and the app renders into #app, which isolates its stacking so Kumo's popups (menus, selects, tooltips) always sit on top.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@cloudflare/kumo/components/tooltip";
import { App, type AppApi, type AppProps } from "./App.js";
import { startTheme } from "./theme.js";

/** Renders the app; resolves with its API (take / now) once it can run code. */
export function mount(props: Omit<AppProps, "onReady">): Promise<AppApi> {
  startTheme();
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
