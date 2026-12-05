/**
 * Keeping a page's own listeners out of controls drawn over it. The Stage
 * listens natively on an ancestor of every page: a press that bubbles to it
 * starts a tool gesture or reads as a click outside (ending an edit), and a
 * wheel pans or zooms the page. A control that owns its gestures stops them
 * with a native listener on itself, which runs during real DOM bubbling,
 * before the Stage's. A framework's own event system may run too late: React
 * dispatches from its root, above the Stage.
 */

/**
 * Stop presses that begin inside `element` from reaching the page, and tell `onPress` about each
 * one. A control that needs the press itself (a link or a form field sending its PDF "mouse down"
 * action) must take it here: once the press stops at the element, a framework that dispatches
 * from its root (React) never sees it. Returns the detach.
 */
export function isolatePointerDown(
  element: HTMLElement,
  onPress?: (event: PointerEvent) => void,
): () => void {
  const stop = (event: PointerEvent) => {
    event.stopPropagation();
    onPress?.(event);
  };
  element.addEventListener('pointerdown', stop);
  return () => element.removeEventListener('pointerdown', stop);
}

/** How far, in px, a press on a link travels before it is a drag that selects text. */
const LINK_DRAG_PX = 4;

/**
 * A link's press (Lampnote). Like {@link isolatePointerDown}, the press stops
 * at the link and `onPress` hears of it, so a click follows the link and
 * starts no tool gesture. But a mouse or pen press that then moves (as a
 * person drags across words to select them, starting on a contents entry or a
 * cross-reference) is handed to the page under the link, at the point where
 * it began: the Stage then takes it as any press on the page, and the drag
 * selects text. The click that would end such a drag on the same link follows
 * nothing. Returns the detach.
 */
export function isolateLinkPress(
  element: HTMLElement,
  onPress?: (event: PointerEvent) => void,
): () => void {
  let down: PointerEvent | null = null;
  let handed = false;
  const stopWatching = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onUp, true);
  };
  const onMove = (event: PointerEvent) => {
    if (!down || event.pointerId !== down.pointerId) return;
    if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < LINK_DRAG_PX) return;
    const start = down;
    down = null;
    handed = true;
    window.removeEventListener('pointermove', onMove, true);
    // The page under the link takes the press where it began; the moves that follow reach the
    // Stage's own window listeners as they come.
    element.parentElement?.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        composed: true,
        cancelable: true,
        clientX: start.clientX,
        clientY: start.clientY,
        screenX: start.screenX,
        screenY: start.screenY,
        pointerId: start.pointerId,
        pointerType: start.pointerType,
        isPrimary: start.isPrimary,
        button: 0,
        buttons: 1,
        ctrlKey: start.ctrlKey,
        shiftKey: start.shiftKey,
        altKey: start.altKey,
        metaKey: start.metaKey,
      }),
    );
  };
  const onUp = (event: PointerEvent) => {
    if (down && event.pointerId !== down.pointerId) return;
    down = null;
    stopWatching();
  };
  const press = (event: PointerEvent) => {
    event.stopPropagation();
    onPress?.(event);
    handed = false;
    if (event.pointerType === 'touch' || event.button !== 0) return;
    down = event;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  };
  // Capture, so it runs before the framework's own click listener on the link.
  const click = (event: MouseEvent) => {
    if (!handed) return;
    handed = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  element.addEventListener('pointerdown', press);
  element.addEventListener('click', click, true);
  return () => {
    element.removeEventListener('pointerdown', press);
    element.removeEventListener('click', click, true);
    stopWatching();
  };
}

/**
 * Stop wheel events inside `element` from reaching the page, so the browser
 * scrolls the element itself (a list box) instead of the Stage panning or
 * zooming. Returns the detach.
 */
export function isolateWheel(element: HTMLElement): () => void {
  const stop = (event: Event) => event.stopPropagation();
  element.addEventListener('wheel', stop);
  return () => element.removeEventListener('wheel', stop);
}
