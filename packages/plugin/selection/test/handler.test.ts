/**
 * The text-select handler's gesture routing — in particular the haptic
 * trigger: the platform's selection tick fires only when a touch long-press
 * actually engages a word. Mouse double-clicks are silent, blank space is
 * silent, and the marker (never pointerType sniffing) is the signal.
 */
import { describe, expect, it, vi } from 'vitest';
import type {
  InteractionHostCapability,
  PlatformFeedback,
  PointerSample,
} from '@embedpdf/plugin-interaction/contract/host';
import { toPageRef } from '@embedpdf/engine-core/runtime';
import { createTextSelectHandler } from '../src/handler';
import type { SelectionHostCapability } from '../src/host-contract';

const interaction = { claimCursor: () => {} } as unknown as InteractionHostCapability;

function makeSelection(overText = true) {
  const calls: string[] = [];
  const selection = {
    canSelect: () => true,
    beginGesture: () => calls.push('begin'),
    endGesture: () => calls.push('end'),
    ensureLoaded: () => Promise.resolve(),
    clear: () => calls.push('clear'),
    isOverText: () => overText,
    selectWordAt: () => {
      calls.push('word');
      return overText; // success mirrors "there was text there"
    },
    selectLineAt: () => {
      calls.push('line');
      return overText;
    },
    beginGestureAt: () => true,
    extendTo: () => calls.push('extend'),
  } as unknown as SelectionHostCapability;
  return { selection, calls };
}

const makeFeedback = () => {
  const feedback: PlatformFeedback = {
    selection: vi.fn(),
    impact: vi.fn(),
    notify: vi.fn(),
  };
  return feedback;
};

const down = (over: Partial<PointerSample> = {}): PointerSample => ({
  phase: 'down',
  viewport: { x: 10, y: 10 },
  page: { ref: toPageRef(1), point: { x: 100, y: 200 } },
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  ...over,
});

describe('text-select handler — haptic trigger', () => {
  it('long-press engaging a word fires the selection tick, once', () => {
    const { selection } = makeSelection(true);
    const feedback = makeFeedback();
    const handler = createTextSelectHandler(selection, interaction, feedback);
    expect(
      handler.onPointerDown(down({ clickCount: 2, pointerType: 'touch', gesture: 'long-press' })),
    ).toBe(true);
    expect(feedback.selection).toHaveBeenCalledTimes(1);
    expect(feedback.impact).not.toHaveBeenCalled();
  });

  it('a mouse double-click never buzzes — no marker, no tick', () => {
    const { selection } = makeSelection(true);
    const feedback = makeFeedback();
    const handler = createTextSelectHandler(selection, interaction, feedback);
    handler.onPointerDown(down({ clickCount: 2, pointerType: 'mouse' }));
    expect(feedback.selection).not.toHaveBeenCalled();
  });

  it('a touch double-click sample without the marker never buzzes either', () => {
    // PageView's raw pointer source can produce touch + clickCount 2 from two
    // fast taps — only the recognized long-press carries the marker.
    const { selection } = makeSelection(true);
    const feedback = makeFeedback();
    const handler = createTextSelectHandler(selection, interaction, feedback);
    handler.onPointerDown(down({ clickCount: 2, pointerType: 'touch' }));
    expect(feedback.selection).not.toHaveBeenCalled();
  });

  it('long-press over blank space selects nothing and stays silent', () => {
    const { selection } = makeSelection(false); // no text under the point
    const feedback = makeFeedback();
    const handler = createTextSelectHandler(selection, interaction, feedback);
    handler.onPointerDown(down({ clickCount: 2, pointerType: 'touch', gesture: 'long-press' }));
    expect(feedback.selection).not.toHaveBeenCalled();
  });

  it('no feedback capability registered → everything still routes', () => {
    const { selection, calls } = makeSelection(true);
    const handler = createTextSelectHandler(selection, interaction);
    expect(handler.onPointerDown(down({ clickCount: 2, gesture: 'long-press' }))).toBe(true);
    expect(calls).toContain('word');
  });
});

describe('text-select handler — dragging off the text, and Shift+click (Lampnote)', () => {
  const move = (over: Partial<PointerSample>): PointerSample => ({
    phase: 'move',
    viewport: { x: 60, y: 60 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    ...over,
  });

  it('a drag that leaves the pages follows the nearest page, and asks the view to scroll at the edge', () => {
    const { selection } = makeSelection(true);
    const extendTo = vi.fn();
    (selection as unknown as { extendTo: typeof extendTo }).extendTo = extendTo;
    const handler = createTextSelectHandler(selection, interaction);
    expect(handler.edgeScroll?.()).toBe(false);
    handler.onPointerDown(down());
    expect(handler.edgeScroll?.()).toBe(false); // a press is not yet a drag
    const near = { ref: toPageRef(2), point: { x: 50, y: -12 } };
    handler.onPointerMove?.(move({ page: undefined, nearPage: near }));
    expect(extendTo).toHaveBeenCalledWith(near.ref, near.point);
    expect(handler.edgeScroll?.()).toBe(true);
    handler.onPointerUp?.(move({ phase: 'up' }));
    expect(handler.edgeScroll?.()).toBe(false);
  });

  it('Shift+click on text extends the standing selection instead of clearing it', () => {
    const { selection, calls } = makeSelection(true);
    (selection as unknown as { hasSelection: () => boolean }).hasSelection = () => true;
    const handler = createTextSelectHandler(selection, interaction);
    const shift = { shift: true, alt: false, ctrl: false, meta: false };
    expect(handler.onPointerDown(down({ modifiers: shift }))).toBe(true);
    expect(calls).toEqual(['begin', 'extend']);
    handler.onPointerMove?.(move({ page: { ref: toPageRef(1), point: { x: 120, y: 260 } } }));
    expect(calls).toEqual(['begin', 'extend', 'extend']); // the drag goes on moving the end
  });

  it('Shift+click with nothing selected starts over, as a click does', () => {
    const { selection, calls } = makeSelection(true);
    (selection as unknown as { hasSelection: () => boolean }).hasSelection = () => false;
    const handler = createTextSelectHandler(selection, interaction);
    handler.onPointerDown(down({ modifiers: { shift: true, alt: false, ctrl: false, meta: false } }));
    expect(calls).toEqual(['begin', 'clear']);
  });

  it('a press beside the pages (a gap) clears a standing selection and leaves the press to others', () => {
    const { selection, calls } = makeSelection(true);
    (selection as unknown as { hasSelection: () => boolean }).hasSelection = () => true;
    const handler = createTextSelectHandler(selection, interaction);
    expect(handler.onPointerDown(down({ page: undefined }))).toBe(false);
    expect(calls).toEqual(['clear']);
  });
});
