// Light or dark: the system's (the default), or the one picked in the header's theme menu, remembered on this device (localStorage: in
// the extension it's shared by the side panel and its tabs, which follow each other's change). Kumo reads it from data-mode on <html>.
import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";
const KEY = "visualiza-theme";
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function stored(): Theme {
  try {
    const t = localStorage.getItem(KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system"; // (storage turned off: the system's)
  }
}
let theme: Theme = stored();

/** Light or dark, as shown now. */
export const resolvedMode = (t: Theme = theme): "light" | "dark" => (t === "system" ? (systemDark.matches ? "dark" : "light") : t);
function apply() {
  document.documentElement.dataset.mode = resolvedMode();
  listeners.forEach((l) => l());
}

/** Picks the theme (and remembers it; "system" forgets the pick). */
export function setTheme(t: Theme) {
  theme = t;
  try {
    if (t === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, t);
  } catch {}
  apply();
}

/** Sets data-mode before the first paint, and keeps it right as the system's mode or another page's pick changes. */
export function startTheme() {
  apply();
  systemDark.addEventListener("change", () => theme === "system" && apply());
  addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return;
    theme = stored();
    apply();
  });
}

/** The theme picked, and the mode shown (light / dark), for React. */
export function useTheme(): { theme: Theme; mode: "light" | "dark" } {
  // (one string for both: with "system" picked, the mode changes while the pick doesn't)
  const [t, mode] = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => `${theme} ${resolvedMode()}`,
  ).split(" ") as [Theme, "light" | "dark"];
  return { theme: t, mode };
}
