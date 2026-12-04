// The code's colours: Shiki with Kumo's themes (GitHub Light; Vesper when dark) and its JavaScript regex engine (no WebAssembly). Built
// on its own into extension/highlight/ (scripts/build-ui.mjs) and loaded by the page once it's up; each language's grammar is a chunk of
// its own, loaded the first time that language shows (C++'s is most of the size).
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import githubLight from "@shikijs/themes/github-light";
import vesper from "@shikijs/themes/vesper";

const GRAMMARS = {
  python: () => import("@shikijs/langs/python"),
  javascript: () => import("@shikijs/langs/javascript"),
  cpp: () => import("@shikijs/langs/cpp"),
};
/** A run of text and its colour in either mode. */
export type Token = { text: string; light?: string; dark?: string };

let core: Promise<HighlighterCore> | null = null;
let ready: HighlighterCore | null = null;
const grammars = new Map<string, Promise<unknown>>();

/** Loads what `lang` needs; false for a language it has no grammar for. */
export async function load(lang: string): Promise<boolean> {
  if (!(lang in GRAMMARS)) return false;
  core ??= createHighlighterCore({ themes: [githubLight, vesper], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) });
  const h = await core;
  if (!grammars.has(lang))
    grammars.set(
      lang,
      GRAMMARS[lang]().then((m) => h.loadLanguage(m.default)),
    );
  await grammars.get(lang);
  ready = h;
  return true;
}

/** The code's lines as coloured runs, once `load(lang)` is done (null before). */
export function tokens(code: string, lang: string): Token[][] | null {
  if (!ready?.getLoadedLanguages().includes(lang)) return null;
  return ready
    .codeToTokens(code, { lang, themes: { light: "github-light", dark: "vesper" } })
    .tokens.map((line) =>
      line.map((t) => ({ text: t.content, light: t.htmlStyle?.color, dark: t.htmlStyle?.["--shiki-dark"] as string | undefined })),
    );
}
