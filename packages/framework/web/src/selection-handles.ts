/**
 * Selection-handle DOM binding — the listener mechanics of dragging one
 * handle element, shared by every framework adapter (the policy — geometry
 * and the drag session — lives in `@embedpdf/plugin-selection`'s pure
 * `handles` module; this file never imports it, per the layering law:
 * structural interfaces only).
 *
 * The load-bearing subtlety this module owns: the pointer-down shield must be
 * a native listener. The stage's gesture controller listens natively on the
 * container, so a framework-synthetic stopPropagation (React runs its
 * handlers at the root, after the container's native ones) would be too late
 * — the stage would already be panning underneath the handle drag. Once the
 * down is captured here, movement tracks by client deltas from the handle's
 * own base point: no DOM geometry reads, and the client↔overlay conversion
 * cancels out.
 */

interface SurfacePoint {
  x: number;
  y: number;
}

/** The armed drag the adapter hands back — plugin-selection's
 *  `SelectionHandleDragSession` satisfies it. */
export interface SelectionHandleSession {
  move(overlay: SurfacePoint): void;
  end(): void;
}

export interface AttachSelectionHandleOptions {
  /**
   * Called at pointer-down to arm a drag: return the drag session plus the
   * handle's current base point in overlay space (the bar's midpoint — the
   * point the user grabbed). Return null to decline (endpoint vanished, page
   * not laid out) — the press then does nothing and nothing is captured.
   */
  arm(): { base: SurfacePoint; session: SelectionHandleSession } | null;
}

/**
 * The mouse or pen press before the one being handled, anywhere in the window
 * (Lampnote). A handle appears at the edge of a word a double click selects,
 * under the pointer, and its grab padding then took the third click of a
 * triple click: the line was never selected. A press that follows another
 * within a click's time and distance is a multi-click on the text, so the
 * handle lets it through to the stage.
 */
let lastPress = { t: -Infinity, x: 0, y: 0 };
let pressBefore = lastPress;
let watchingPresses = false;
const MULTI_CLICK_MS = 400;
const MULTI_CLICK_PX = 6;
function watchPresses(): void {
  if (watchingPresses || typeof window === 'undefined') return;
  watchingPresses = true;
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType === 'touch') return;
      pressBefore = lastPress;
      lastPress = { t: event.timeStamp, x: event.clientX, y: event.clientY };
    },
    true,
  );
}
// From the start: the press before a handle's first one is often the one that brought the handle.
watchPresses();
const isMultiClick = (event: PointerEvent): boolean =>
  event.pointerType !== 'touch' &&
  event.timeStamp - pressBefore.t <= MULTI_CLICK_MS &&
  Math.hypot(event.clientX - pressBefore.x, event.clientY - pressBefore.y) <= MULTI_CLICK_PX;

/** Bind one handle element. Returns the detach fn. */
export function attachSelectionHandle(
  element: HTMLElement,
  options: AttachSelectionHandleOptions,
): () => void {
  let active: {
    session: SelectionHandleSession;
    base: SurfacePoint;
    baseClient: SurfacePoint;
    pointerId: number;
  } | null = null;

  const onMove = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return;
    active.session.move({
      x: active.base.x + (event.clientX - active.baseClient.x),
      y: active.base.y + (event.clientY - active.baseClient.y),
    });
  };
  // Release and system-cancel settle identically: the selection's own commit
  // semantics live in the session; there is no half-state to revert here.
  const onUp = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return;
    const session = active.session;
    active = null;
    session.end();
  };
  watchPresses();
  const onDown = (event: PointerEvent) => {
    if (active) return;
    if (isMultiClick(event)) return; // the next click of a double or triple click: the text's (Lampnote)
    const armed = options.arm();
    if (!armed) return;
    event.preventDefault();
    event.stopPropagation(); // native: fires before the stage controller's listener
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      // best-effort, like the scrollbar: an already-released pointer
      // (pen/touch races, synthetic events in tests) throws — the drag must
      // still arm, and the window-less capture path still delivers to `el`.
    }
    active = {
      session: armed.session,
      base: armed.base,
      baseClient: { x: event.clientX, y: event.clientY },
      pointerId: event.pointerId,
    };
  };

  element.addEventListener('pointerdown', onDown);
  element.addEventListener('pointermove', onMove);
  element.addEventListener('pointerup', onUp);
  element.addEventListener('pointercancel', onUp);
  return () => {
    element.removeEventListener('pointerdown', onDown);
    element.removeEventListener('pointermove', onMove);
    element.removeEventListener('pointerup', onUp);
    element.removeEventListener('pointercancel', onUp);
    active = null;
  };
}
