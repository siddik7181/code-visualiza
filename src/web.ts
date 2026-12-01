// The web build (GitHub Pages): the same visualizer as the extension's panel, minus the extension hand-offs (chrome.storage, tabs, side panel).
// `npm run build:site` copies extension/ and this folder into _site/, so the imports below sit next to this file.
import { mountApp } from "./visualizer.js";
import { EXAMPLES } from "./examples.js";

const picker = document.getElementById("examples") as HTMLSelectElement;
mountApp(document.getElementById("app") as HTMLElement, picker, EXAMPLES).take(undefined);
