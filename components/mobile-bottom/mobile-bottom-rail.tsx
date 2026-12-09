import { useRef, type PointerEvent } from "react";
import "./mobile-bottom-rail.css";
import { Enlarge, Reduce } from "iconoir-react";
import { useLayout } from "#context/use-layout.ts";
import { useCanvasPreferences } from "#context/use-canvas.ts";
import { haptic } from "#lib/haptic.ts";
import { getBottomBarCellAt, getBottomBarPillOffset } from "./mobile-bottom-bar.lib.ts";
import type { MobileBottomBarProps } from "./mobile-bottom-bar.types.ts";

interface BottomBarDragState {
  pointerId: number;
  vertical: boolean;
  /** Viewport position of the first cell on the drag axis. */
  firstCellStart: number;
  cellStarts: number[];
  cellSize: number;
  items: HTMLButtonElement[];
  target: number;
}

/**
 * Scrub the selection pill across the bar. While the finger is down nothing is decided: the
 * pill lifts and sits under the finger, tracking it 1:1 (only the initial catch-up is eased),
 * and the cell under it merely lights up. Releasing settles: the pill springs to the nearest
 * cell and that cell is selected, or back to the current one if the nearest is disabled. A tap
 * is the same gesture without movement. Keyboard activation still goes through the buttons.
 */
function useBottomBarDrag(haptics: boolean) {
  const dragRef = useRef<BottomBarDragState | null>(null);

  const finish = (bar: HTMLElement) => {
    const state = dragRef.current;
    dragRef.current = null;
    delete bar.dataset.dragging;
    delete bar.dataset.catching;
    bar.style.removeProperty("--drag-offset");
    for (const item of state?.items ?? []) delete item.dataset.dragTarget;
  };

  const track = (bar: HTMLElement, state: BottomBarDragState, position: number) => {
    const offset = getBottomBarPillOffset(
      position - state.firstCellStart,
      state.cellStarts,
      state.cellSize,
    );
    bar.style.setProperty("--drag-offset", `${offset}px`);
    const target = getBottomBarCellAt(offset, state.cellStarts);
    if (target === state.target) return;
    state.items[state.target]?.removeAttribute("data-drag-target");
    state.items[target]?.setAttribute("data-drag-target", "");
    state.target = target;
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
    const bar = event.currentTarget;
    // In fullscreen the pill rests on the toggle and the tabs are hidden.
    if (bar.querySelector(":scope > .mobile-fullscreen-btn[data-active]")) return;
    const items = Array.from(bar.querySelectorAll<HTMLButtonElement>(":scope > .bottom-bar-item"));
    // Presses on the fullscreen toggle keep their own click behaviour.
    if (!items.some((item) => item.contains(event.target as Node))) return;
    if (!items.some((item) => item.getAttribute("aria-disabled") !== "true")) return;

    const vertical = bar.closest('[data-orientation="landscape"]') !== null;
    const rects = items.map((item) => item.getBoundingClientRect());
    const firstCellStart = vertical ? rects[0]!.top : rects[0]!.left;
    const state: BottomBarDragState = {
      pointerId: event.pointerId,
      vertical,
      firstCellStart,
      cellStarts: rects.map((rect) => (vertical ? rect.top : rect.left) - firstCellStart),
      cellSize: vertical ? rects[0]!.height : rects[0]!.width,
      items,
      target: -1,
    };
    dragRef.current = state;
    bar.setPointerCapture(event.pointerId);
    bar.dataset.dragging = "";
    bar.dataset.catching = "";
    track(bar, state, vertical ? event.clientY : event.clientX);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (!state || event.pointerId !== state.pointerId) return;
    const bar = event.currentTarget;
    // Once the finger moves the pill follows it exactly; easing would make it chase.
    delete bar.dataset.catching;
    track(bar, state, state.vertical ? event.clientY : event.clientX);
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (!state || event.pointerId !== state.pointerId) return;
    const bar = event.currentTarget;
    const item = state.items[state.target];
    if (
      item &&
      item.getAttribute("aria-disabled") !== "true" &&
      !item.hasAttribute("data-active")
    ) {
      haptic({ wantsHaptic: haptics });
      item.click();
    }
    // Settle a frame later, once the selection has rendered, so the pill springs from the
    // finger straight to the chosen cell instead of starting back towards the old one.
    requestAnimationFrame(() => finish(bar));
  };

  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) finish(event.currentTarget);
  };

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
}

/**
 * Phone-landscape rail: the bar as a vertical strip on the right edge. Glisse's TabBar is
 * horizontal-only (its drag and lens geometry track the x axis), so landscape keeps this
 * hand-rolled rail with the same tabs, disabled handling and fullscreen toggle.
 */
export function MobileBottomRail<T extends string>({
  tabs,
  value,
  onChange,
}: MobileBottomBarProps<T>) {
  const { isFullscreen, toggleFullscreen } = useLayout();
  const { haptics } = useCanvasPreferences();
  const drag = useBottomBarDrag(haptics);
  return (
    <div className="mobile-bottom-bar-container">
      <div className="mobile-bottom-bar" {...drag}>
        <span className="bottom-bar-indicator" aria-hidden />
        {tabs.map((tab) => (
          <button
            key={tab.value}
            className="bottom-bar-item"
            value={tab.value}
            data-active={value === tab.value ? true : undefined}
            aria-disabled={tab.disabled}
            aria-label={tab.value}
            onClick={() => {
              if (!tab.disabled) onChange(tab.value);
            }}
          >
            {tab.icon}
          </button>
        ))}
        <button
          className="mobile-fullscreen-btn icon-crossfade"
          data-active={isFullscreen ? true : undefined}
          onClick={() => {
            haptic({ wantsHaptic: haptics });
            toggleFullscreen();
          }}
          aria-label={`Toggle fullscreen ${isFullscreen ? "off" : "on"}`}
        >
          <Reduce className={isFullscreen ? "icon-visible" : "icon-hidden"} />
          <Enlarge className={isFullscreen ? "icon-hidden" : "icon-visible"} />
        </button>
      </div>
    </div>
  );
}
