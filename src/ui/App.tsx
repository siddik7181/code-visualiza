// Visualiza's page (the extension's side panel, and the web build): the code, its input and what it printed on the left, the pictures of
// the run on the right, the controls under them. React + Cloudflare's Kumo design system; the pictures are drawn by the player (visualizer.ts), which
// this page gives empty boxes to and follows through useSyncExternalStore.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { InputArea } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { Tabs } from "@cloudflare/kumo/components/tabs";
import { Loader } from "@cloudflare/kumo/components/loader";
import { Text } from "@cloudflare/kumo/components/text";
import { Banner } from "@cloudflare/kumo/components/banner";
import { cn } from "@cloudflare/kumo/utils";
import { ArrowSquareOutIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { Splitter, useStoredSize } from "./layout.js";
import { calls as testCalls, parseCases } from "../leetcode.js";
import {
  ask,
  caseStatus,
  clean,
  clip,
  createPlayer,
  detectLanguage,
  EMPTY_VIEW,
  isWarm,
  keepRowInView,
  setLanguage,
  type Player,
  type PlayerView,
} from "../visualizer.js";
import {
  Caption,
  CodeEditor,
  Controls,
  EditedBadge,
  IconButton,
  InlineCode,
  Output,
  RUN_KEY_TEXT,
  ROW_CONTROL,
  ThemeMenu,
} from "./parts.js";

export type Example = { group: string; title: string; code: string; input: string; lang: string };
export interface AppApi {
  /** Code to show and run (from a page, or a tab's address): test cases alone run on the code that's there; null loads the first example. */
  take(src?: string | null, driver?: string, lang?: string): void;
  /** The code, the input and the language as they are now. */
  now(): { code: string; input: string; lang: string };
}
export interface AppProps {
  examples: Example[];
  tagline: string;
  /** the extension's "open in a tab" (the web build has none) */
  onOpenTab?: () => void;
  onReady?: (api: AppApi) => void;
}
const LANGS = { python: "Python", javascript: "JavaScript", cpp: "C++" };
/** The presets' value for code that's none of the examples. */
const OWN = "own";
/** Code compared the way it's shown: no trailing spaces, no blank lines around it. */
const norm = (code: string) =>
  code
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .trim();
const noSubscribe = () => () => {};
const emptyView = () => EMPTY_VIEW;
type Status = { text: string; err: boolean } | null;
type Cases = { list: any[]; statuses: { mark: string; cls: string; detail: string }[] | null };

/** Kumo Tabs that hand focus back to the page after a mouse click, so the arrow keys step through the run again (as they did before the
 * tabs were focused). From the keyboard they keep the tab list's own keys (arrows, Home, End). `label` names the tab list (Kumo's Tabs
 * doesn't pass an aria-label on). */
function PointerTabs({ label, ...props }: React.ComponentProps<typeof Tabs> & { label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => ref.current?.querySelector("[role=tablist]")?.setAttribute("aria-label", label));
  return (
    <div ref={ref} className="contents" onClick={(e) => e.detail > 0 && (document.activeElement as HTMLElement | null)?.blur()}>
      <Tabs {...props} />
    </div>
  );
}

export function App({ examples, tagline, onOpenTab, onReady }: AppProps) {
  const [code, setCodeS] = useState("");
  const [input, setInputS] = useState("");
  const [lang, setLangS] = useState("python");
  const [caseAt, setCaseAtS] = useState(0);
  const [example, setExample] = useState(OWN); // the example whose code is in the editor (its index), or OWN
  const [running, setRunning] = useState(false);
  /** The preset for this code: the example it is, or OWN. */
  const exampleFor = (code: string) => {
    const n = examples.findIndex((ex) => norm(ex.code) === norm(code));
    return n < 0 ? OWN : String(n);
  };
  const [status, setStatus] = useState<Status>(null);
  const [note, setNote] = useState<ReactNode>(null);
  const [cases, setCases] = useState<Cases>({ list: [], statuses: null });
  const [tracedCode, setTracedCode] = useState<string | null>(null);
  const [shown, setShown] = useState<{ result: any; picked: any } | null>(null); // the run shown, and the test case it is of
  const [hoverLine, setHoverLine] = useState<number | null>(null);
  const [treeOn, setTreeOn] = useState(false); // the code tree picked: it shows in place of the code while a run of it is shown

  // What the handlers read: the latest values, set along with the state, so a run started right after a change sees the change.
  const cur = useRef({ code: "", input: "", lang: "python", caseAt: 0 });
  const setCode = (v: string) => setCodeS((cur.current.code = v));
  const setInput = (v: string) => setInputS((cur.current.input = v));
  const setLang = (v: string) => setLangS((cur.current.lang = v));
  const setCaseAt = (v: number) => setCaseAtS((cur.current.caseAt = v));
  // the runs' own bookkeeping (not drawn)
  const mem = useRef({
    runs: 0,
    suggested: null as string | null, // the input that was filled in for the user (replaced when the code changes)
    tracedCode: null as string | null,
    tracedLang: null as string | null,
    result: null as any,
    casesFn: null as string | null, // the function (or design class) the input's test cases last ran on
    casesChecked: true, // false after other code is pasted: the test cases stay if they're for the same function
    cache: new Map<string, Promise<any>>(), // traces by input (for one code), so each test case is traced only once
    cacheBase: null as string | null,
  });

  // the player, drawing in the boxes below
  const rootRef = useRef<HTMLDivElement>(null);
  // the dividers' sizes: the left column's width, the code box's height and the call tree's height (null: the page's own)
  const [leftW, setLeftW] = useStoredSize("visualiza-left-width");
  const [codeH, setCodeH] = useStoredSize("visualiza-code-height");
  const [treeH, setTreeH] = useStoredSize("visualiza-tree-height");
  const bodyRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const codeBoxRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const varBarRef = useRef<HTMLDivElement>(null);
  const treePaneRef = useRef<HTMLDivElement>(null);
  const callsRef = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const playerRef = useRef<Player | null>(null);
  const [player, setPlayer] = useState<Player | null>(null);
  useLayoutEffect(() => {
    const p = createPlayer(
      {
        root: rootRef.current,
        right: rightRef.current,
        caption: captionRef.current,
        stage: stageRef.current,
        varBar: varBarRef.current,
        treePane: treePaneRef.current,
        calls: callsRef.current,
        outline: outlineRef.current,
      },
      { onLineHover: setHoverLine },
    );
    playerRef.current = p;
    setPlayer(p);
    return () => {
      p.destroy();
      playerRef.current = null;
    };
  }, []);
  const view: PlayerView = useSyncExternalStore(player ? player.subscribe : noSubscribe, player ? player.getSnapshot : emptyView);

  function tracedFor(lang: string, src: string, driver: string) {
    const m = mem.current;
    if (`${lang}\n${src}` !== m.cacheBase) {
      m.cache.clear();
      m.cacheBase = `${lang}\n${src}`;
    }
    if (!m.cache.has(driver)) {
      const p = ask({ mode: "trace", lang, code: src, driver, text: "" });
      p.catch(() => m.cache.delete(driver)); // a timeout / crash isn't cached: it's worth retrying
      m.cache.set(driver, p);
    }
    return m.cache.get(driver);
  }

  async function run() {
    const p = playerRef.current;
    const m = mem.current;
    p?.stop();
    const my = ++m.runs;
    const { code: src, lang, input: given0 } = cur.current;
    // an input that was filled in for other code gets suggested again for this code
    const driver = given0 === m.suggested && (src !== m.tracedCode || lang !== m.tracedLang) ? "" : given0;
    setRunning(true);
    setNote(null);
    setStatus({
      text:
        lang === "cpp"
          ? isWarm("cpp")
            ? "Compiling…"
            : "Loading the C++ compiler…"
          : isWarm("python") || lang === "javascript"
            ? "Running…"
            : "Starting Python…",
      err: false,
    });
    try {
      // LeetCode test cases (pasted from the problem) become calls of the code's function, its values built into the nodes its
      // parameters are (ListNode, TreeNode) from what the tracer reads in the code
      let parsed = driver.trim() && lang !== "cpp" ? parseCases(driver) : null; // (C++'s input is C++: statements, the last the call)
      let built = null,
        chosen = null,
        dropped = "";
      if (parsed) {
        const sig = await ask({ mode: "signature", lang, code: src, driver: "", text: "" });
        if (my !== m.runs) return;
        if (sig.error) throw new Error(sig.error);
        built = testCalls(parsed, sig, lang as "python" | "javascript");
        // other code was pasted: its test cases stay only if they're for the same function (the solution, fixed, pasted again)
        if (!m.casesChecked && m.casesFn && (built.error || built.runs[0].fn !== m.casesFn)) {
          dropped = `The test cases were for ${m.casesFn.replace(/^Solution\(\)\./, "")}, so they were cleared.`;
          setInput("");
          parsed = built = null;
        } else if (built.error) throw new Error(built.error);
        else {
          setCaseAt(Math.min(cur.current.caseAt, built.runs.length - 1));
          chosen = built.runs[cur.current.caseAt];
          m.casesFn = chosen.fn;
        }
      }
      m.casesChecked = true;
      const given = chosen ? chosen.driver : dropped ? "" : driver;
      // With several pasted cases, run every one (not just the open tab) so each tab shows whether that input passed (✓), gave a wrong
      // answer (✗), or errored (⚠, with the message). Cases run one at a time (the worker is shared); results are cached, so switching
      // tabs is free.
      let r,
        statuses = null;
      if (built) {
        const results = [];
        for (const rn of built.runs) {
          results.push(await tracedFor(lang, src, rn.driver));
          if (my !== m.runs) return;
        }
        statuses = built.runs.map((rn, k) => caseStatus(rn, results[k]));
        r = results[cur.current.caseAt];
      } else {
        r = await tracedFor(lang, src, given);
        if (my !== m.runs) return; // a newer run started meanwhile
      }
      setCases({ list: built ? built.runs : [], statuses });
      m.result = r;
      setLanguage(r.lang || "python");
      m.tracedCode = src;
      m.tracedLang = lang;
      setTracedCode(src);
      setStatus(null);
      if ((!driver.trim() || dropped) && r.driver) setInput((m.suggested = r.driver));
      const who = r.guessed.includes("operations")
        ? "These calls were"
        : r.guessed.length
          ? `The input for ${r.guessed.join(", ")} was`
          : "This call was";
      let said: ReactNode = r.script
        ? "No input, so the code ran as a script."
        : given.trim()
          ? null
          : `${who} picked automatically. Edit it to try your own, then press play.`;
      if (chosen) {
        const n = chosen.call.split("\n").length;
        said = (
          <>
            {chosen.label ? `${chosen.label}: ` : ""}ran{" "}
            {chosen.design ? `the test case's ${n} calls` : <InlineCode>{clip(chosen.call, 140)}</InlineCode>}
            {built.notes.map((x) => ` ${x}`).join("")}
          </>
        );
      }
      // which inputs errored or gave a wrong answer, named, so a glance says what to open
      const bad = (statuses || [])
        .map((s, k) => ({ s, label: built.runs[k].label || `Case ${k + 1}` }))
        .filter((x) => x.s.cls === "err" || x.s.cls === "bad");
      setNote(
        said || (bad.length && built.runs.length > 1) || dropped ? (
          <>
            {dropped && `${dropped} `}
            {said}
            {bad.length > 0 && built.runs.length > 1 && (
              <span className="vz-casesum text-kumo-danger"> — {bad.map((x) => `${x.label} ${x.s.mark} ${x.s.detail}`).join("; ")}</span>
            )}
          </>
        ) : null,
      );
      if (document.activeElement === editorRef.current) editorRef.current.blur(); // (Ctrl+Enter / ⌘ Enter in the code: the keys step through the run again)
      setShown({ result: r, picked: chosen });
      if (!p.load(r, src.split("\n")))
        setStatus({ text: r.error || "Nothing to show: the input didn't call any of the code's functions.", err: true });
    } catch (e) {
      if (my !== m.runs) return;
      // the run shown was of another input (or code): it goes, so the pictures never show a run the error isn't about
      p?.clear(null);
      m.result = null;
      setShown(null);
      setStatus({ text: e.message, err: true });
    } finally {
      if (my === m.runs) setRunning(false);
    }
  }

  // The run shown is of other code once the code is edited: it goes, until the next run.
  function clearRun() {
    playerRef.current?.clear(`The code changed: press play (${RUN_KEY_TEXT}) to trace it.`);
    mem.current.result = null;
    setShown(null);
    setNote(null);
    setCases({ list: [], statuses: null });
  }
  function editCode(v: string) {
    setCode(v);
    setExample(exampleFor(v)); // (edited: no longer the example, unless it's back to one)
    if (mem.current.result && v !== mem.current.tracedCode) clearRun(); // (the run was of other code)
  }
  function load(ex: Example) {
    setCaseAt(0);
    setCode(ex.code);
    setInput(ex.input);
    setLang(ex.lang);
    mem.current.suggested = null;
    setExample(String(examples.indexOf(ex)));
    run();
  }
  const editKeys = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      run();
    } else if (e.key === "Tab" && !e.shiftKey && e.currentTarget === editorRef.current) {
      e.preventDefault();
      document.execCommand("insertText", false, "    "); // (keeps undo working; Esc then Tab leaves the editor)
    } else if (e.key === "Escape") e.currentTarget.blur();
  };

  // Pasting. Code pasted over all of the code (or into an empty editor) loses the indentation it brings along and switches the language;
  // test cases pasted over all of the input run. ⌘V / Ctrl+V anywhere else in the page does the right one of these and runs.
  const whole = (box: HTMLTextAreaElement) => !box.value.trim() || (box.selectionStart === 0 && box.selectionEnd === box.value.length);
  function newCode(text: string) {
    const match = exampleFor(clean(text));
    const ex = match === OWN ? null : examples[+match];
    setLang(ex ? ex.lang : detectLanguage(text));
    if (parseCases(cur.current.input))
      mem.current.casesChecked = false; // (kept if they're for the same function: see run())
    else {
      setInput(ex ? ex.input : ""); // a call written for other code
      mem.current.suggested = null;
    }
    setExample(match);
    setCaseAt(0);
  }
  function newCases(box: HTMLTextAreaElement, text: string) {
    box.focus();
    document.execCommand("insertText", false, text.trim()); // (keeps undo)
    setCaseAt(0);
  }
  function pasteCode(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const text = e.clipboardData?.getData("text/plain") || "";
    if (!text.trim() || !whole(e.currentTarget)) return;
    e.preventDefault();
    if (parseCases(text)) {
      // test cases, not code: they go to the input
      inputRef.current.select();
      newCases(inputRef.current, text);
      return void run();
    }
    document.execCommand("insertText", false, clean(text));
    newCode(text);
  }
  function pasteInput(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const text = e.clipboardData?.getData("text/plain") || "";
    if (!whole(e.currentTarget) || !parseCases(text)) return;
    e.preventDefault();
    newCases(e.currentTarget, text);
    run();
  }
  // (the handlers read refs and stable setters only, so the first render's ones stay right)
  const handlers = useRef({ run, newCode });
  handlers.current = { run, newCode };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.target instanceof Element && e.target.closest("textarea, input, select, [contenteditable]")) return;
      const text = e.clipboardData?.getData("text/plain") || "";
      if (!text.trim()) return;
      e.preventDefault();
      if (parseCases(text)) {
        setInput(text.trim());
        setCaseAt(0);
      } else {
        setCode(clean(text));
        handlers.current.newCode(text);
      }
      handlers.current.run();
    };
    // the keys that move through the run: not while typing, nor in a menu, a list or the tabs (they use the arrows themselves)
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return; // (a control used the key: a divider's arrows, the timeline's)
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        return void handlers.current.run();
      }
      const t = e.target as Element;
      if (t.closest?.("textarea, input, select, [contenteditable], [role=menu], [role=listbox], [role=combobox], [role=tablist]")) return;
      if (e.key === " " && t.closest?.("button")) return; // (a focused button already handles its own keys)
      playerRef.current?.key(e);
    };
    document.addEventListener("paste", onPaste);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (!player) return;
    onReady?.({
      take(src, driver = "", lang = src == null ? "python" : detectLanguage(src)) {
        if (src == null) return load(examples[0]);
        if (!driver && parseCases(src)) {
          // test cases selected on a problem's page: run on the code that's here
          setInput(src.trim());
          setCaseAt(0);
          return void handlers.current.run();
        }
        setCode(clean(src));
        setInput(driver);
        setLang(lang);
        mem.current.suggested = null;
        setExample(exampleFor(clean(src)));
        handlers.current.run();
      },
      now: () => ({ ...cur.current }),
    });
    // (once, when the player is there)
  }, [player]);

  // the examples, by group, for the picker
  const groups = useMemo(() => {
    const g = new Map<string, { ex: Example; n: number }[]>();
    examples.forEach((ex, n) => g.set(ex.group, [...(g.get(ex.group) || []), { ex, n }]));
    return [...g];
  }, [examples]);
  const titles = useMemo(() => Object.fromEntries(examples.map((ex, n) => [String(n), ex.title])), [examples]);

  const fresh = tracedCode !== null && code === tracedCode && view.frames > 0;
  const edited = tracedCode !== null && code !== tracedCode;
  const showTree = treeOn && fresh;
  // (the tree kept up with the run while hidden: its current statement comes into view when it shows)
  useLayoutEffect(() => {
    const row = showTree && outlineRef.current?.querySelector<HTMLElement>(".vz-onode.cur");
    if (row) keepRowInView(row);
  }, [showTree]);
  return (
    <div ref={rootRef} className="vz flex h-full min-h-0 flex-col bg-kumo-canvas text-base text-kumo-default">
      <header className="vz-top flex items-center gap-3 border-b border-kumo-line bg-kumo-base px-4 py-1.5">
        <Text variant="heading" as="h1">
          Visualiza
        </Text>
        <span className="vz-tagline min-w-0 flex-1 truncate text-kumo-subtle max-[860px]:hidden">{tagline}</span>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {status && !status.err && (
            <div className="vz-loading flex min-w-0 items-center gap-2 text-kumo-subtle" role="status">
              <Loader size="sm" />
              <span className="truncate">{status.text}</span>
            </div>
          )}
          <ThemeMenu />
          {onOpenTab && (
            <IconButton id="tab" label="Open in a tab" tip="Open in a tab (more room)" icon={ArrowSquareOutIcon} onClick={onOpenTab} />
          )}
        </div>
      </header>

      <div
        ref={bodyRef}
        className="vz-body grid min-h-0 flex-1 grid-cols-[var(--vz-left,minmax(340px,5fr))_minmax(0,7fr)] max-[860px]:flex max-[860px]:flex-col max-[860px]:overflow-auto"
        style={leftW ? ({ "--vz-left": `${leftW}px` } as React.CSSProperties) : undefined}
      >
        <div className="relative min-h-0 min-w-0 max-[860px]:contents">
          <section
            ref={leftRef}
            style={codeH ? ({ "--vz-code-h": `${codeH}px` } as React.CSSProperties) : undefined}
            className="vz-left flex h-full max-[860px]:h-auto min-w-0 flex-col gap-3 overflow-auto border-r border-kumo-hairline px-4 py-3 max-[860px]:max-h-[44%] max-[860px]:flex-[0_1_auto] max-[860px]:border-r-0 max-[860px]:border-b"
            aria-label="Code and input"
          >
            <div className="vz-head flex min-h-9 shrink-0 items-center gap-2">
              <Select
                id="vz-lang"
                aria-label="Language"
                className={cn("vz-lang shrink-0", ROW_CONTROL)}
                value={lang}
                items={LANGS}
                onValueChange={(v: string) => v && setLang(v)}
              >
                {Object.entries(LANGS).map(([value, label]) => (
                  <Select.Option key={value} value={value} className={`vz-option vz-option-${value}`}>
                    {label}
                  </Select.Option>
                ))}
              </Select>
              <Select
                id="examples"
                aria-label="Examples"
                className={cn("vz-pick w-full min-w-0 shrink", ROW_CONTROL)}
                value={example}
                items={titles}
                renderValue={(v: string) => (v === OWN ? "Your code" : titles[v])}
                onValueChange={(v: string) => v && v !== OWN && load(examples[+v])}
              >
                {groups.map(([group, list]) => (
                  <Select.Group key={group}>
                    <Select.GroupLabel>{group}</Select.GroupLabel>
                    {list.map(({ ex, n }) => (
                      <Select.Option key={n} value={String(n)} className={`vz-option vz-example vz-option-${n}`}>
                        {ex.title}
                      </Select.Option>
                    ))}
                  </Select.Group>
                ))}
              </Select>
              <div className="ml-auto flex shrink-0 items-center gap-3">
                {edited && <EditedBadge />}
                <PointerTabs
                  className="vz-view shrink-0"
                  variant="segmented"
                  label="Show"
                  value={showTree ? "tree" : "code"}
                  onValueChange={(v) => (v === "code" || fresh) && setTreeOn(v === "tree")}
                  tabs={[
                    { value: "code", label: "Code", className: "vz-tab" },
                    {
                      value: "tree",
                      label: "Code tree",
                      className: "vz-tab disabled:cursor-not-allowed disabled:opacity-50",
                      // (only for a run of the code that's here: none yet, or the code changed since)
                      render: (props) => (
                        <button {...props} disabled={!fresh} title={fresh ? undefined : `Press play (${RUN_KEY_TEXT}) to see its tree`} />
                      ),
                    },
                  ]}
                />
              </div>
            </div>
            <div
              ref={codeBoxRef}
              className={cn(
                "flex min-h-[200px] flex-[1_1_0] flex-col max-[860px]:min-h-20 max-[860px]:flex-[0_1_auto]",
                codeH && "flex-[0_0_var(--vz-code-h)]",
              )}
            >
              {/* the run's code as a tree of statements; the code itself again to edit it (the switch off, or once there's no run of it) */}
              <div
                ref={outlineRef}
                className="vz-outline min-h-0 flex-1 overflow-auto rounded-lg bg-kumo-control px-2 py-1.5 ring ring-kumo-line max-[860px]:flex-[0_1_auto]"
                hidden={!showTree}
                aria-label="Code tree"
              />
              <CodeEditor
                hidden={showTree}
                value={code}
                lang={lang}
                onChange={editCode}
                onKeyDown={editKeys}
                onPaste={pasteCode}
                editorRef={editorRef}
                marks={{ fresh, line: view.line, err: view.err, cause: view.cause, at: view.at }}
                hoverLine={hoverLine}
                onLineClick={(line) => player?.jumpToLine(line)}
              />
            </div>
            <Splitter
              axis="y"
              label="Resize the code and the input"
              get={() => codeBoxRef.current?.offsetHeight ?? 0}
              set={(px) => setCodeH(Math.max(100, Math.min(px, (leftRef.current?.clientHeight ?? 900) - 120)))}
              onReset={() => setCodeH(null)}
            />
            <div className="grid gap-2">
              <InputArea
                ref={inputRef}
                label="Input"
                labelTooltip={
                  <span>
                    A call, like <span className="font-mono">fib(5)</span>, or test cases pasted from LeetCode.
                  </span>
                }
                className="vz-input font-mono text-sm"
                spellCheck={false}
                autoResize
                minRows={2}
                maxRows={8}
                placeholder="Leave empty to run the code as a script"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setCaseAt(0);
                }}
                onKeyDown={editKeys}
                onPaste={pasteInput}
              />
              {cases.list.length > 1 && (
                <PointerTabs
                  className="vz-cases max-w-full justify-self-start"
                  variant="segmented"
                  label="Test case"
                  value={String(caseAt)}
                  onValueChange={(v) => {
                    setCaseAt(Number(v));
                    run();
                  }}
                  tabs={cases.list.map((c, k) => {
                    const st = cases.statuses?.[k];
                    return {
                      value: String(k),
                      className: cn("vz-case", st?.cls),
                      label: (
                        <span title={st?.detail ? `${c.call}\n${st.detail}` : c.call}>
                          {c.label}
                          {st?.mark && (
                            <span
                              className={cn(
                                st.cls === "ok" && "text-kumo-success",
                                st.cls === "bad" && "text-kumo-danger",
                                st.cls === "err" && "text-kumo-warning",
                              )}
                            >{` ${st.mark}`}</span>
                          )}
                        </span>
                      ),
                    };
                  })}
                />
              )}
            </div>
            <p className="vz-note text-kumo-subtle empty:hidden">{note}</p>
            <div className={cn("vz-status", status?.err && "err")} aria-live="polite">
              {status?.err && (
                <Banner variant="error" icon={<WarningCircleIcon weight="fill" />}>
                  {status.text}
                </Banner>
              )}
            </div>
            <Output view={view} result={shown?.result} picked={shown?.picked} />
          </section>
          <div className="max-[860px]:hidden">
            <Splitter
              axis="x"
              label="Resize the code and the pictures"
              get={() => leftRef.current?.offsetWidth ?? 0}
              set={(px) => setLeftW(Math.max(300, Math.min(px, (bodyRef.current?.clientWidth ?? 1200) - 320)))}
              onReset={() => setLeftW(null)}
            />
          </div>
        </div>

        <section
          ref={rightRef}
          className="vz-right flex min-w-0 flex-col gap-3 overflow-auto px-4 pb-3 max-[860px]:min-h-[400px] max-[860px]:flex-[1_1_0]"
          aria-label="What the program does"
          aria-busy={running}
          // (a run being made while the last one shows: its pictures step back until the new one is in)
          data-busy={running && view.frames > 0 ? "" : undefined}
          data-tree-h={treeH ? "" : undefined}
          style={treeH ? ({ "--vz-tree-h": `${treeH}px` } as React.CSSProperties) : undefined}
        >
          {/* where the run is: stays at the top of the column while the pictures under it scroll (with no run: why, in the middle) */}
          <div
            ref={captionRef}
            className="vz-now sticky top-0 z-10 -mx-4 grid gap-2 border-b border-kumo-line bg-kumo-canvas px-4 pt-3 pb-2"
          >
            <Caption view={view} running={running} status={status} />
            <div ref={varBarRef} className="vz-varbar" aria-label="Variables" />
          </div>
          <div ref={treePaneRef} className="vz-pane vz-calls">
            <p className="vz-csum mb-1.5 text-kumo-subtle empty:hidden">{view.callSum}</p>
            <div ref={callsRef} />
          </div>
          {view.recursive && (
            <Splitter
              axis="y"
              label="Resize the call tree and the data"
              get={() => treePaneRef.current?.offsetHeight ?? 0}
              set={(px) => setTreeH(Math.max(96, Math.min(px, (rightRef.current?.clientHeight ?? 800) - 220)))}
              onReset={() => setTreeH(null)}
            />
          )}
          <div ref={stageRef} className="vz-stage" />
        </section>
      </div>

      <Controls player={player} view={view} fresh={fresh} running={running} onRun={() => run()} />
    </div>
  );
}
