// The web build (GitHub Pages): the same visualizer as the extension's panel, minus the extension hand-offs (chrome.storage, tabs, side
// panel). `npm run build:site` copies extension/ and site/ into _site/, so the bundle (web.js) sits next to the engine it loads.
import { EXAMPLES } from "../examples.js";
import { mount } from "./mount.js";

(await mount({ examples: EXAMPLES, tagline: "Run Python, JavaScript or C++ step by step and watch the data change" })).take(undefined);
