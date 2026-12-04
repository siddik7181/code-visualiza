// The two draggable dividers of the page (code | pictures, and code | input), their sizes remembered on this device (localStorage, like the
// theme: in the extension the side panel and its tabs share it).
import { useCallback, useState, type KeyboardEvent, type PointerEvent } from "react";

/** A size in px remembered under `key` (null: not set, the page's own). */
export function useStoredSize(key: string): [number | null, (px: number | null) => void] {
  const [size, setSizeState] = useState<number | null>(() => {
    try {
      const n = Number(localStorage.getItem(key));
      return n > 0 ? n : null;
    } catch {
      return null; // (storage turned off)
    }
  });
  const setSize = useCallback(
    (px: number | null) => {
      setSizeState(px);
      try {
        if (px === null) localStorage.removeItem(key);
        else localStorage.setItem(key, String(Math.round(px)));
      } catch {}
    },
    [key],
  );
  return [size, setSize];
}

const STEP = 16;

/** A divider to drag (or to move with the arrow keys; a double click puts it back). `get` reads the size it moves now; `set` takes the new one. */
export function Splitter({
  axis,
  label,
  get,
  set,
  onReset,
}: {
  axis: "x" | "y";
  label: string;
  get: () => number;
  set: (px: number) => void;
  onReset: () => void;
}) {
  const [drag, setDrag] = useState<{ from: number; size: number } | null>(null);
  const pos = (e: PointerEvent) => (axis === "x" ? e.clientX : e.clientY);
  const keys = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  return (
    <div
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={label}
      tabIndex={0}
      title="Drag to resize (double click to reset)"
      className={`vz-split vz-split-${axis}${drag ? " drag" : ""}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ from: pos(e), size: get() });
      }}
      onPointerMove={(e) => drag && set(drag.size + pos(e) - drag.from)}
      onPointerUp={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
      onDoubleClick={onReset}
      onKeyDown={(e: KeyboardEvent) => {
        const k = keys.indexOf(e.key);
        if (k < 0) return;
        e.preventDefault();
        set(get() + (k ? STEP : -STEP));
      }}
    />
  );
}
