// The pieces of the page around the pictures: the code editor, the caption, the output, the timeline and the controls. Kumo components and
// tokens throughout (see https://kumo-ui.com); the pictures themselves are drawn by the player (visualizer.ts) in boxes these leave empty.
import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Banner } from "@cloudflare/kumo/components/banner";
import { Button } from "@cloudflare/kumo/components/button";
import { DropdownMenu } from "@cloudflare/kumo/components/dropdown";
import { InputGroup } from "@cloudflare/kumo/components/input-group";
import { Loader } from "@cloudflare/kumo/components/loader";
import { Slider } from "@cloudflare/kumo/components/slider";
import { Text } from "@cloudflare/kumo/components/text";
import { Tooltip } from "@cloudflare/kumo/components/tooltip";
import { cn } from "@cloudflare/kumo/utils";
import {
  CaretLeftIcon,
  CaretRightIcon,
  DotsThreeIcon,
  MonitorIcon,
  MoonIcon,
  PauseIcon,
  PlayIcon,
  SunIcon,
  TreeStructureIcon,
  WarningCircleIcon,
  WarningIcon,
  type Icon,
} from "@phosphor-icons/react";
import { compare } from "../leetcode.js";
import { resultText, toJSON, type Part, type Player, type PlayerView } from "../visualizer.js";
import { setTheme, useTheme, type Theme } from "./theme.js";

const SPEEDS = [0.5, 1, 2, 4];

/** Monospace inside a sentence: a little smaller than the text around it (Kumo: inline-monospace-size). */
export const InlineCode = ({ children }: { children: ReactNode }) => (
  <code className="rounded-sm bg-kumo-tint px-1 font-mono text-[0.9em]">{children}</code>
);

/** An icon-only button with its name in a tooltip (and as its accessible name). */
export function IconButton({
  label,
  tip = label,
  icon,
  onClick,
  disabled,
  id,
}: {
  label: string;
  tip?: string;
  icon: Icon;
  onClick: () => void;
  disabled?: boolean;
  id?: string;
}) {
  const I = icon;
  return (
    <Tooltip
      content={tip}
      render={
        <Button
          id={id}
          variant="ghost"
          shape="square"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          icon={<I size={16} weight="bold" />}
        />
      }
    />
  );
}

// ---------------------------------------------------------------- code
export type CodeMarks = {
  /** the run's marks belong to the code shown (it wasn't edited since) */
  fresh: boolean;
  line: number | null;
  err: boolean;
  cause: { line: number; name: string; value: string } | null;
  /** the frame shown: the line that ran is scrolled into view at each step */
  at: number;
};
type Highlight = typeof import("./highlight.ts");
let highlight: Promise<Highlight> | null = null;
/** The colouring of `lang`'s code, once its grammar is in (null until then, or if it fails: the code shows plain). It's built apart
 * (highlight.ts), so it's loaded from next to this file. */
function useHighlight(lang: string): Highlight | null {
  const [ready, setReady] = useState<{ lang: string; h: Highlight } | null>(null);
  useEffect(() => {
    let live = true;
    highlight ??= import(new URL("./highlight/highlight.js", import.meta.url).href) as Promise<Highlight>;
    highlight.then(async (h) => (await h.load(lang)) && live && setReady({ lang, h })).catch(() => {}); // (no colours: the code still shows)
    return () => {
      live = false;
    };
  }, [lang]);
  return ready?.lang === lang ? ready.h : null;
}

/** The code, always editable: the editor lies over the source column of the lines, which show its text (in colour) and under it what the run does (the line that
 * just ran; for an error, the line that failed and the one that set it up). Both scroll together; the gutter (line numbers) takes clicks:
 * the next time that line runs. */
export function CodeEditor({
  value,
  lang,
  onChange,
  onKeyDown,
  onPaste,
  editorRef,
  marks,
  hoverLine,
  onLineClick,
  hidden,
}: {
  value: string;
  lang: string;
  onChange: (v: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  editorRef: React.RefObject<HTMLTextAreaElement>;
  marks: CodeMarks;
  hoverLine: number | null;
  onLineClick: (line: number) => void;
  hidden?: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => value.split("\n"), [value]);
  const h = useHighlight(lang);
  const colours = useMemo(() => h?.tokens(value, lang) ?? null, [h, value, lang]);
  // the editor as big as its text (or the box): it doesn't scroll itself, the box scrolls it with the lines under it
  const fit = useCallback(() => {
    const wrap = wrapRef.current,
      editor = editorRef.current;
    if (!wrap || !editor) return;
    const gutter = (codeRef.current?.querySelector(".vz-src") as HTMLElement | null)?.offsetLeft;
    if (gutter) wrap.style.setProperty("--vz-gutter", `${gutter}px`);
    // sized from the lines (to the pixel, not the textarea's rounded scroll size), so it never adds a scrollbar of its own
    editor.style.height = editor.style.width = "0";
    const box = codeRef.current.getBoundingClientRect();
    editor.style.height = `${Math.max(box.height, wrap.clientHeight)}px`;
    editor.style.width = `${Math.max(box.width, wrap.clientWidth) - (gutter || 0)}px`;
  }, [editorRef]);
  useLayoutEffect(fit, [value, fit]);
  useEffect(() => {
    const ro = new ResizeObserver(fit);
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, [fit]);
  // the line that ran stays in view (not while the code is being typed in)
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const row = marks.fresh && marks.line ? (codeRef.current?.children[marks.line - 1] as HTMLElement | undefined) : undefined;
    if (!row || !wrap || document.activeElement === editorRef.current) return;
    const top = row.offsetTop,
      bottom = top + row.offsetHeight;
    if (top < wrap.scrollTop || bottom > wrap.scrollTop + wrap.clientHeight) wrap.scrollTop = top - wrap.clientHeight / 2;
  }, [marks.fresh, marks.line, marks.at, editorRef]);
  return (
    <div
      ref={wrapRef}
      hidden={hidden}
      className={cn(
        "vz-codewrap relative min-h-0 flex-1 overflow-auto rounded-lg bg-kumo-control ring ring-kumo-line max-[860px]:flex-[0_1_auto]",
        "focus-within:ring-[1.5px] focus-within:ring-kumo-focus/50",
        !marks.fresh && "stale",
      )}
    >
      <div ref={codeRef} className="vz-code">
        {lines.map((line, n) => {
          const ln = n + 1;
          const at = marks.fresh && ln === marks.line;
          const why = marks.fresh && marks.cause && ln === marks.cause.line ? `← ${marks.cause.name} became ${marks.cause.value} here` : "";
          return (
            <div
              key={n}
              className={cn("vz-line", at && !marks.err && "cur", at && marks.err && "bad", hoverLine === ln && "paused-at")}
              onClick={() => onLineClick(ln)}
            >
              <span className="vz-ln" title="Go to the next time this line runs">
                {ln}
              </span>
              <span className="vz-src">
                {colours?.[n]?.length
                  ? colours[n].map((t, k) => (
                      <span key={k} style={{ "--vz-light": t.light, "--vz-dark": t.dark } as React.CSSProperties}>
                        {t.text}
                      </span>
                    ))
                  : line || " "}
              </span>
              {why && <span className="vz-tag">{why}</span>}
            </div>
          );
        })}
      </div>
      <textarea
        ref={editorRef}
        className="vz-editor"
        spellCheck={false}
        autoCapitalize="off"
        aria-label="Code"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
    </div>
  );
}

// ---------------------------------------------------------------- caption
/** A sentence (see story.js): code, values (accent) and errors (red). */
export const Say = ({ parts }: { parts: Part[] }) => (
  <>
    {parts.map((p, k) =>
      typeof p === "string" ? (
        p
      ) : "code" in p ? (
        <InlineCode key={k}>{p.code}</InlineCode>
      ) : "val" in p ? (
        <b key={k} className="font-mono text-[0.9em] font-medium text-kumo-link">
          {p.val}
        </b>
      ) : (
        <b key={k} className="font-medium text-kumo-danger">
          {p.err}
        </b>
      ),
    )}
  </>
);
/** How many of the last steps shown the caption keeps room for: stepping back and forth nearby, nothing under it moves; after a long
 * stretch of shorter captions (or a jump far along the run) it gives back the room a tall one needed. */
const CAPTION_HOLD = 12;
/** Where the run is, one sentence for the line that just ran, and (for some lines) notes under it. It keeps the most room the last steps
 * needed, so the pictures under it don't move from one step to the next (and a rare tall caption doesn't leave a gap for the rest of the
 * run). With no run to show, it says why instead, in the middle of the column: the run being made, the code changed since, or a run that
 * couldn't start (its reason is under the input). */
export const Caption = forwardRef(function Caption(
  { view, running = false, status = null }: { view: PlayerView; running?: boolean; status?: { text: string; err: boolean } | null },
  ref: Ref<HTMLDivElement>,
) {
  const own = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const held = useRef<{ at: number; needs: number[] }>({ at: -1, needs: [] });
  useLayoutEffect(() => {
    held.current = { at: -1, needs: [] };
    if (own.current) own.current.style.minHeight = "";
  }, [view.epoch]);
  useLayoutEffect(() => {
    const el = own.current,
      inner = body.current;
    if (!el) return;
    if (!view.frames || !inner) {
      el.style.minHeight = "";
      return;
    }
    // (the words' own height, measured inside the box that's held open, so nothing has to be let go to measure it)
    const need = inner.offsetHeight,
      h = held.current;
    if (view.at !== h.at) {
      h.needs.push(need);
      if (h.needs.length > CAPTION_HOLD) h.needs.shift();
      h.at = view.at;
    } else h.needs[h.needs.length - 1] = Math.max(need, h.needs.at(-1));
    el.style.minHeight = `${Math.max(...h.needs)}px`;
  });
  const setRefs = (el: HTMLDivElement) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };
  return (
    <div ref={setRefs} className="vz-caption grid content-start" aria-live="polite">
      {view.frames ? (
        <div ref={body} className="grid content-start gap-1">
          <Text variant="secondary" truncate>
            <span className="vz-where" title={view.where || undefined}>
              {view.where || " "}
            </span>
          </Text>
          <Text variant="heading" as="h2">
            <span className="vz-say">
              <Say parts={view.sentence} />
            </span>
          </Text>
          {view.details.map((d, k) => (
            <Text key={k} variant="secondary">
              <span className="vz-detail">
                <Say parts={d} />
              </span>
            </Text>
          ))}
        </div>
      ) : (
        <Empty view={view} running={running} status={status} />
      )}
    </div>
  );
});
/** No run to show: the run being made (the first of a language loads its engine), a run that couldn't start, the code changed since the
 * last one, or none yet. */
function Empty({ view, running, status }: { view: PlayerView; running: boolean; status: { text: string; err: boolean } | null }) {
  if (running)
    return (
      <div className="vz-empty-state vz-hint" role="status">
        <Loader size="sm" />
        <span>{status && !status.err ? status.text : "Running…"}</span>
      </div>
    );
  if (status?.err)
    return (
      <div className="vz-empty-state err vz-hint">
        <WarningCircleIcon size={24} weight="duotone" />
        <Text variant="heading" as="h2">
          Nothing to show
        </Text>
        <span>The code didn't run, so there are no steps to replay. The reason is under the input.</span>
      </div>
    );
  return (
    <div className="vz-empty-state vz-hint">
      <TreeStructureIcon size={24} weight="duotone" />
      <span>{view.hint || `Press play (${RUN_KEY_TEXT}) to run the code and replay it here, step by step.`}</span>
    </div>
  );
}

// ---------------------------------------------------------------- output
type Picked = { label?: string; call: string; expected?: string; design?: boolean } | null;
/** LeetCode's expected answer for the case that ran, and whether the result is it (✓, ✗). */
function Verdict({ result, picked }: { result: any; picked: Picked }) {
  if (!picked?.expected) return null;
  if (picked.design) return <span className="vz-exp text-kumo-subtle"> · expected, call by call: {picked.expected}</span>;
  const got = toJSON(result.result.v, result.result.heap);
  const how = got === undefined ? null : compare(got, picked.expected);
  const mark = { same: "✓", order: "✓ same items, in another order", different: "✗" }[how];
  return (
    <>
      <span className="vz-exp text-kumo-subtle"> · expected </span>
      <b className="font-medium">{picked.expected}</b>
      {mark && <span className={cn("vz-verdict", how, how === "different" ? "text-kumo-danger" : "text-kumo-success")}> {mark}</span>}
    </>
  );
}
/** What the program printed so far, and at the last step the result (or that it was cut off). An error is told once, by the caption. */
export function Output({ view, result, picked }: { view: PlayerView; result: any; picked: Picked }) {
  if (!view.frames || !result) return <div className="vz-out hidden" />;
  return (
    <div className="vz-out grid gap-2">
      {view.printed && (
        <div className="grid gap-1">
          <Text variant="secondary">
            <span className="vz-label">Printed</span>
          </Text>
          <pre className="vz-print max-h-32 overflow-auto rounded-lg bg-kumo-base px-3 py-2 font-mono text-sm ring ring-kumo-hairline">
            {view.printed}
          </pre>
        </div>
      )}
      {view.last && result.result && (
        <div className="vz-result rounded-lg bg-kumo-success-tint px-3 py-2 font-mono text-sm text-kumo-default ring ring-kumo-success/40">
          <span className="text-kumo-subtle">Result </span>
          <b className="font-medium">{resultText(result.result)}</b>
          <Verdict result={result} picked={picked} />
        </div>
      )}
      {view.last && result.truncated && (
        <Banner variant="alert" icon={<WarningIcon weight="fill" />} className="vz-error">
          Stopped after 1,500 steps. Try a smaller input to see the whole run.
        </Banner>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- timeline and controls
/** The run as a slider: a click or a drag goes there. */
function Timeline({ player, view }: { player: Player | null; view: PlayerView }) {
  const none = !view.frames;
  return (
    <Slider
      size="sm"
      className="vz-time h-9 [&>div]:h-9"
      getAriaLabel={() => "Where in the run"}
      min={1}
      max={none ? 2 : view.frames}
      value={none ? 1 : view.at + 1}
      disabled={none}
      onValueChange={(v) => player?.goFrame((v as number) - 1)}
      // after a drag, the keys go back to the page (the slider would take the arrows, Shift and space for itself)
      onPointerUp={(e) => e.currentTarget.contains(document.activeElement) && (document.activeElement as HTMLElement).blur()}
    />
  );
}
const Item = ({ label, keys, onClick }: { label: string; keys: string; onClick: () => void }) => (
  <DropdownMenu.Item onClick={onClick}>
    {label}
    <DropdownMenu.Shortcut>{keys}</DropdownMenu.Shortcut>
  </DropdownMenu.Item>
);
/** Back, play and next, where the run is, the timeline, and a menu of the bigger moves (the ones with keys of their own) and the speed. */
export function Controls({
  player,
  view,
  fresh,
  running,
  onRun,
}: {
  player: Player | null;
  view: PlayerView;
  fresh: boolean;
  running: boolean;
  onRun: () => void;
}) {
  const none = !view.frames;
  // the count as wide as this run's longest, so the timeline doesn't shift as it grows
  const digits = String(view.frames || 0).length;
  return (
    <footer className="vz-controls flex items-center gap-2 border-t border-kumo-line bg-kumo-base px-4 py-2 max-[860px]:flex-wrap">
      <nav aria-label="Steps" className="vz-steps shrink-0">
        {/* (the buttons straight in the group, so it joins them into one bar; their names and keys in tooltips over them) */}
        <InputGroup>
          <InputGroup.Button
            variant="secondary"
            aria-label="Back (←)"
            tooltip="Back (←)"
            tooltipSide="top"
            disabled={none || view.at <= 0}
            onClick={() => player?.goFrame(view.at - 1)}
          >
            <CaretLeftIcon size={16} weight="bold" />
          </InputGroup.Button>
          <InputGroup.Button
            variant="secondary"
            className="vz-play"
            aria-label="Run / play / pause (space)"
            aria-keyshortcuts={RUN_ARIA_KEYS}
            tooltip={`Run the code (${RUN_KEY_TEXT}), then play / pause (space)`}
            tooltipSide="top"
            disabled={running}
            // (no run of this code yet: play runs it; pressing play again autoplays)
            onClick={() => (fresh ? player?.toggle() : onRun())}
          >
            {running ? <Loader size="sm" /> : view.playing ? <PauseIcon size={16} weight="bold" /> : <PlayIcon size={16} weight="bold" />}
          </InputGroup.Button>
          <InputGroup.Button
            variant="secondary"
            aria-label="Next (→)"
            tooltip="Next (→)"
            tooltipSide="top"
            disabled={none || view.at >= view.frames - 1}
            onClick={() => player?.goFrame(view.at + 1)}
          >
            <CaretRightIcon size={16} weight="bold" />
          </InputGroup.Button>
        </InputGroup>
      </nav>
      <span
        className="vz-count mx-1.5 shrink-0 font-mono text-sm text-kumo-subtle tabular-nums empty:hidden"
        style={{ minWidth: `${digits * 2 + 3}ch` }}
      >
        {view.frames ? `${view.at + 1} / ${view.frames}` : ""}
      </span>
      <Timeline player={player} view={view} />
      <DropdownMenu>
        <DropdownMenu.Trigger
          render={
            <Button
              variant="ghost"
              shape="square"
              className="max-[860px]:ml-auto"
              aria-label="More: jumps and speed"
              disabled={none}
              icon={<DotsThreeIcon size={16} weight="bold" />}
            />
          }
        />
        <DropdownMenu.Content>
          <Item label="First step" keys="Home" onClick={() => player?.goFrame(0)} />
          <Item label="Last step" keys="End" onClick={() => player?.goFrame(view.frames - 1)} />
          <Item label="Step over the calls" keys="⇧→" onClick={() => player?.jump("over")} />
          <Item label="Back over the calls" keys="⇧←" onClick={() => player?.jump("back")} />
          <Item label="Step out of this call" keys="⇧↑" onClick={() => player?.jump("out")} />
          <Item label="Next loop pass" keys="⇧↓" onClick={() => player?.jump("pass")} />
          <DropdownMenu.Separator />
          <DropdownMenu.Group>
            <DropdownMenu.Label>Speed</DropdownMenu.Label>
            <DropdownMenu.RadioGroup value={String(view.speed)} onValueChange={(v) => player?.setSpeed(Number(v))}>
              {SPEEDS.map((s) => (
                <DropdownMenu.RadioItem key={s} value={String(s)} closeOnClick={false}>
                  {s}×
                  <DropdownMenu.RadioItemIndicator />
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Group>
        </DropdownMenu.Content>
      </DropdownMenu>
    </footer>
  );
}

// ---------------------------------------------------------------- the run's keys
const MAC = /Mac|iPhone|iPad/.test((navigator as any).userAgentData?.platform || navigator.platform);
/** Ctrl+Enter, or ⌘ Enter on a Mac, runs the code (anywhere in the page). */
export const RUN_KEYS = MAC ? ["⌘", "Enter"] : ["Ctrl", "Enter"];
export const RUN_KEY_TEXT = MAC ? "⌘ Enter" : "Ctrl+Enter";
export const RUN_ARIA_KEYS = MAC ? "Meta+Enter" : "Control+Enter";
/** Keys to press together, as keycaps. */
export const Keys = ({ keys }: { keys: string[] }) => (
  <span className="vz-keys flex items-center gap-1" aria-label={`Shortcut: ${keys.join(" ")}`}>
    {keys.map((k) => (
      <kbd key={k} aria-hidden className="min-w-6 rounded-md bg-kumo-recessed px-1.5 text-center font-sans ring ring-kumo-hairline">
        {k}
      </kbd>
    ))}
  </span>
);

/** The size of the code's row (language, presets, Run): the segmented tabs' pill (Code / Code tree), 32px high with 6px
 * corners and 14px text. Kumo's base controls are 36px boxes, which next to the tabs' 32px pill read as a size larger. */
export const ROW_CONTROL = "h-8 rounded-md px-2.5";

/** The code was edited since the run that's shown (its lines no longer match). */
export const EditedBadge = () => (
  <Badge variant="warning" className="vz-edited shrink-0">
    Edited
  </Badge>
);

// ---------------------------------------------------------------- theme
const THEMES: { value: Theme; label: string; icon: Icon }[] = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
];
/** Light, dark, or the system's: the button shows the mode shown now, its tooltip and the menu the pick. */
export function ThemeMenu() {
  const { theme, mode } = useTheme();
  const Shown = mode === "dark" ? MoonIcon : SunIcon;
  const label = `Theme: ${THEMES.find((t) => t.value === theme).label}`;
  return (
    <DropdownMenu>
      <Tooltip
        content={label}
        render={
          <DropdownMenu.Trigger
            render={<Button id="vz-theme" variant="ghost" shape="square" aria-label={label} icon={<Shown size={16} weight="bold" />} />}
          />
        }
      />
      <DropdownMenu.Content align="end">
        <DropdownMenu.RadioGroup value={theme} onValueChange={(v) => setTheme(v as Theme)}>
          {THEMES.map(({ value, label, icon: I }) => (
            <DropdownMenu.RadioItem key={value} value={value} closeOnClick className={`vz-theme-${value}`} icon={<I size={16} />}>
              {label}
              <DropdownMenu.RadioItemIndicator />
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
