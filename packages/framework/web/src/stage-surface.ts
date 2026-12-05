/**
 * Stage surface binding — everything DOM about attaching one element to one
 * stage lens, shared by every framework adapter (React, Angular, …) so the
 * binding can never drift between them:
 *
 *   • ResizeObserver → `setViewport` (the shell only reports; placement is the
 *     stage plugin's job)
 *   • device-pixel-ratio observation → `setDevicePixelRatio` (dppx changes
 *     re-subscribe, since the media query's value itself moves)
 *   • pointer-sample normalization — the one place a PointerEvent becomes a
 *     page-resolved, source-stamped sample for the interaction hub
 *   • the gesture controller (wheel, Safari trackpad gestures, synthesized
 *     touch physics) from `./stage-gestures`
 *
 * The framework adapters keep only their reactive glue: refs/effects, page
 * surfaces, cursor-style subscription, overlay slots.
 *
 * Dependency note: like the gesture controller, this module speaks to the
 * stage and the hub through structural interfaces ({@link StageSurfaceHost},
 * {@link StageSurfaceHub}) — satisfied by `StageCapability` and
 * `InteractionHostCapability`, imported by neither. @embedpdf/web stays free of
 * plugin imports, per the layering law.
 *
 * Browser-only by nature (ResizeObserver, matchMedia): call from a mounted
 * effect / browser platform check, exactly like the gesture controller.
 */
import { createStageGestureController } from './stage-gestures';
import type { StageGestureHost, StageGestureSink, StageWheelSample } from './stage-gestures';
import type { PageRef } from './page-ref';

interface SurfacePoint {
  x: number;
  y: number;
}

/** What the binding needs from the stage — `StageHostCapability` satisfies it. */
export interface StageSurfaceHost extends StageGestureHost {
  setViewportSize(size: { width: number; height: number }): void;
  setDevicePixelRatio(ratio: number): void;
  /** Viewport point → the page under it (with per-page display context), or null over a gap. */
  getPageAt(screen: SurfacePoint): {
    ref: PageRef;
    point: SurfacePoint;
    scale?: number;
    rotation?: 0 | 90 | 180 | 270;
    zoom?: number;
  } | null;
  /** Viewport point → a specific page's page space, unclamped (frame-stable projection). */
  viewportToPage(page: PageRef, screen: SurfacePoint): SurfacePoint | null;
  /** Viewport point → the nearest page on screen and the point on it, unclamped (Lampnote). */
  getNearestPageAt?(screen: SurfacePoint): { ref: PageRef; point: SurfacePoint } | null;
}

/**
 * The page-resolved sample the binding hands the hub — structurally a
 * `PointerSample` (plugin-interaction). `source` carries the lens identity so
 * the hub can route lens-scoped handlers; with several stages on one document,
 * a drag on one lens must never be captured by another lens's handler.
 */
export interface StageSurfaceSample {
  phase: 'down' | 'move' | 'up' | 'cancel';
  viewport: SurfacePoint;
  page?: {
    ref: PageRef;
    point: SurfacePoint;
    scale?: number;
    rotation?: 0 | 90 | 180 | 270;
    zoom?: number;
  };
  project: (page: PageRef) => SurfacePoint | null;
  /** Off every page: the nearest page on screen and the point on it, unclamped (Lampnote). */
  nearPage?: { ref: PageRef; point: SurfacePoint };
  modifiers: { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean };
  clickCount: number;
  pointerType: 'mouse' | 'pen' | 'touch';
  gesture?: 'long-press';
  source?: string;
}

/** What the binding needs from the interaction hub — `InteractionHostCapability` satisfies it. */
export interface StageSurfaceHub {
  dispatchPointer(sample: StageSurfaceSample): void;
  getActiveTool(): { touch?: 'draw' | 'tap' };
  wouldClaimTouch(sample: StageSurfaceSample): boolean;
  /** Whether the gesture under way asks the view to scroll at the viewport's edge (Lampnote). */
  wantsEdgeScroll?(): boolean;
}

export interface StageSurfaceOptions {
  /** Route pointer input to the interaction hub (page-resolved samples) instead
   *  of built-in drag-to-pan. Omit/null for a hub-less stage. */
  hub?: StageSurfaceHub | null;
  /** The lens identity stamped on every sample (`StageHostCapability.getLensId()`),
   *  so lens-scoped handlers only see their own stage's input. */
  source?: string;
  /** Ambient zoom gestures (see {@link StageGestureOptions}). Default true. */
  zoomGestures?: boolean;
  /** Override the wheel → zoom-factor classifier (defaults to `./wheel`). */
  wheelZoomFactor?: (sample: StageWheelSample) => number;
}

/** Edge scroll: the band inside the viewport's edge where it starts, in px. */
const EDGE_BAND_PX = 28;
/** Edge scroll speeds, in viewport px a second: at the band's inner line, and the most. */
const EDGE_MIN_SPEED = 120;
const EDGE_MAX_SPEED = 2400;
/** How much faster it goes for each px deeper into the band or past the edge. */
const EDGE_SPEED_PER_PX = 18;

/** Attach the full surface binding. Returns the detach fn. */
export function createStageSurface(
  element: HTMLElement,
  stage: StageSurfaceHost,
  options: StageSurfaceOptions = {},
): () => void {
  const hub = options.hub ?? null;
  const cleanups: Array<() => void> = [];

  // Only report the viewport size. Initial placement (home) is the stage
  // plugin's job — it places when it first learns a real size (and a
  // higher-priority initial-view provider can override). The shell stays dumb.
  const setViewport = () =>
    stage.setViewportSize({ width: element.clientWidth, height: element.clientHeight });
  const ro = new ResizeObserver(setViewport);
  ro.observe(element);
  setViewport();
  cleanups.push(() => ro.disconnect());

  // Report the device pixel ratio so page transforms render crisp. dppx changes
  // (browser zoom, dragging between monitors) fire the media query;
  // re-subscribe each time since the query value itself moves.
  let mq: MediaQueryList | null = null;
  const reportDpr = () => {
    stage.setDevicePixelRatio(window.devicePixelRatio || 1);
    mq?.removeEventListener('change', reportDpr);
    mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener('change', reportDpr);
  };
  reportDpr();
  cleanups.push(() => mq?.removeEventListener('change', reportDpr));

  // The camera is the only scroll. The viewport clips (`overflow: hidden`), yet the browser
  // still scrolls it to show something inside: a field reached with Tab, an element code calls
  // `focus()` or `scrollIntoView()` on, the caret at a text box's edge. The camera never hears of
  // that offset, so the pages would stay shifted under it, out of reach of every scroll after.
  // Take what the browser scrolled, put the viewport back and pan the camera as far: the scroll
  // event comes before the frame is painted, so the target shows where the browser meant it to.
  const takeNativeScroll = () => {
    const dx = element.scrollLeft;
    const dy = element.scrollTop;
    if (dx === 0 && dy === 0) return;
    element.scrollLeft = 0;
    element.scrollTop = 0;
    stage.panBy(-dx, -dy);
  };
  element.addEventListener('scroll', takeNativeScroll);
  cleanups.push(() => element.removeEventListener('scroll', takeNativeScroll));

  // The sink is the hub bridge: it converts events to page-resolved samples
  // (`pageAt` per event, so a drag can cross pages) and stamps the lens source.
  const sampleOf = (
    phase: StageSurfaceSample['phase'],
    event: PointerEvent,
    clickCount = 1,
    gesture?: StageSurfaceSample['gesture'],
  ): StageSurfaceSample => {
    const rect = element.getBoundingClientRect();
    const viewport = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const page = stage.getPageAt(viewport) ?? undefined;
    // Off every page during a drag: the nearest page, so a gesture that tracks
    // the pointer (a text selection) can follow it over a gap or past the edge.
    const nearPage = !page && phase === 'move' ? stage.getNearestPageAt?.(viewport) : undefined;
    return {
      phase,
      viewport,
      page,
      ...(nearPage ? { nearPage } : {}),
      // Page-anchored gestures (annotation move/resize) track the origin
      // page's frame through this even when the cursor is off that page.
      project: (page) => stage.viewportToPage(page, viewport),
      modifiers: {
        shift: event.shiftKey,
        alt: event.altKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
      },
      clickCount,
      pointerType: (event.pointerType || 'mouse') as StageSurfaceSample['pointerType'],
      ...(gesture ? { gesture } : {}),
      ...(options.source ? { source: options.source } : {}),
    };
  };
  const forward = (
    phase: StageSurfaceSample['phase'],
    event: PointerEvent,
    clickCount = 1,
    gesture?: StageSurfaceSample['gesture'],
  ) => {
    hub?.dispatchPointer(sampleOf(phase, event, clickCount, gesture));
  };
  // Edge scroll (Lampnote): while the gesture under way asks for it (a drag
  // that selects text), the pointer near the viewport's edge, or past it,
  // scrolls the view, faster the further out it is, as in any editor. Each
  // frame that scrolls hands the hub the last pointer event again, so the
  // gesture follows the content moving under a pointer held still.
  let edgeEvent: PointerEvent | null = null;
  let edgeFrame = 0;
  let edgeLast = 0;
  const stopEdgeScroll = () => {
    edgeEvent = null;
    if (edgeFrame) cancelAnimationFrame(edgeFrame);
    edgeFrame = 0;
    edgeLast = 0;
  };
  /** Viewport px a second along one axis: 0 inside the band, negative towards the start. */
  const edgeSpeed = (at: number, size: number): number => {
    const band = Math.min(EDGE_BAND_PX, size / 4);
    const depth = at < band ? band - at : at > size - band ? at - (size - band) : 0;
    if (depth <= 0) return 0;
    const speed = Math.min(EDGE_MAX_SPEED, EDGE_MIN_SPEED + depth * EDGE_SPEED_PER_PX);
    return at < band ? -speed : speed;
  };
  const edgeTick = (now: number) => {
    edgeFrame = 0;
    const event = edgeEvent;
    if (!event || !hub?.wantsEdgeScroll?.()) {
      edgeLast = 0;
      return;
    }
    const rect = element.getBoundingClientRect();
    const vx = edgeSpeed(event.clientX - rect.left, rect.width);
    const vy = edgeSpeed(event.clientY - rect.top, rect.height);
    if (vx === 0 && vy === 0) {
      edgeLast = 0; // out of the bands: the next move starts it again
      return;
    }
    const dt = edgeLast ? Math.min(50, now - edgeLast) : 16;
    edgeLast = now;
    stage.panBy((-vx * dt) / 1000, (-vy * dt) / 1000);
    forward('move', event);
    edgeFrame = requestAnimationFrame(edgeTick);
  };
  const edgeMove = (event: PointerEvent) => {
    edgeEvent = event;
    if (!edgeFrame && hub?.wantsEdgeScroll?.()) edgeFrame = requestAnimationFrame(edgeTick);
  };
  // The wheel turned during such a drag scrolls the view (smoothly, over a
  // few frames): the gesture follows the content under the pointer the same way.
  let followUntil = 0;
  let followFrame = 0;
  const follow = () => {
    followFrame = 0;
    if (!edgeEvent || !hub?.wantsEdgeScroll?.()) return;
    forward('move', edgeEvent);
    if (performance.now() < followUntil) followFrame = requestAnimationFrame(follow);
  };
  const followWheel = () => {
    if (!edgeEvent || !hub?.wantsEdgeScroll?.()) return;
    followUntil = performance.now() + 450;
    if (!followFrame) followFrame = requestAnimationFrame(follow);
  };
  element.addEventListener('wheel', followWheel, { passive: true });
  cleanups.push(() => {
    element.removeEventListener('wheel', followWheel);
    if (followFrame) cancelAnimationFrame(followFrame);
    followFrame = 0;
  });
  cleanups.push(stopEdgeScroll);

  const sink: StageGestureSink | null = hub
    ? {
        down: (event, clickCount) => {
          stopEdgeScroll();
          forward('down', event, clickCount);
        },
        move: (event) => {
          forward('move', event);
          edgeMove(event);
        },
        up: (event) => {
          stopEdgeScroll();
          forward('up', event);
        },
        cancel: (event) => {
          stopEdgeScroll();
          forward('cancel', event);
        },
        hover: (event) => forward('move', event), // no owner → the hub routes to onHover
        // Touch long-press = a word-select down (clickCount 2 keeps the
        // word-selection contract; the `gesture` marker is the honest
        // long-press signal for haptics/pickup handlers).
        longPress: (event) => forward('down', event, 2, 'long-press'),
        // Touch consent: an armed drawing/markup tool takes fingers wholesale;
        // otherwise per-point claims (a selected annotation's body or handles)
        // decide. A pure pre-flight — nothing captures.
        claimsPoint: (event) =>
          hub.getActiveTool().touch === 'draw' || hub.wouldClaimTouch(sampleOf('down', event)),
      }
    : null;
  cleanups.push(
    createStageGestureController(element, stage, {
      zoomGestures: options.zoomGestures,
      wheelZoomFactor: options.wheelZoomFactor,
      sink,
    }),
  );

  return () => {
    for (const fn of cleanups) fn();
  };
}
