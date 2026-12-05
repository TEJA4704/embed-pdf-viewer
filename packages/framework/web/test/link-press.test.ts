/**
 * A link's press (Lampnote): a click follows the link, a drag from it is
 * handed to the page under it, so the drag selects text.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isolateLinkPress } from '../src/event-isolation';

type Listener = (event: any) => void;
const g = globalThis as any;
const saved = { window: g.window, PointerEvent: g.PointerEvent };
afterEach(() => {
  g.window = saved.window;
  g.PointerEvent = saved.PointerEvent;
});

function setup() {
  const win = new Map<string, Listener>();
  g.window = {
    addEventListener: (type: string, fn: Listener) => win.set(type, fn),
    removeEventListener: (type: string) => win.delete(type),
  };
  g.PointerEvent = class {
    type: string;
    constructor(type: string, init: Record<string, unknown>) {
      this.type = type;
      Object.assign(this, init);
    }
  };
  const own = new Map<string, Listener>();
  const handed: any[] = [];
  const element = {
    addEventListener: (type: string, fn: Listener) => own.set(type, fn),
    removeEventListener: (type: string) => own.delete(type),
    parentElement: { dispatchEvent: (event: unknown) => handed.push(event) },
  } as unknown as HTMLElement;
  const onPress = vi.fn();
  const detach = isolateLinkPress(element, onPress);
  const down = (x: number, y: number) => {
    const event = { pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true, clientX: x, clientY: y, screenX: x, screenY: y, stopPropagation: vi.fn() };
    own.get('pointerdown')!(event);
    return event;
  };
  const click = () => {
    const event = { preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    own.get('click')!(event);
    return event;
  };
  return { win, own, handed, onPress, detach, down, click };
}

describe('isolateLinkPress (Lampnote)', () => {
  it('a click stops at the link and follows it', () => {
    const t = setup();
    const press = t.down(10, 10);
    expect(press.stopPropagation).toHaveBeenCalled();
    expect(t.onPress).toHaveBeenCalledTimes(1);
    t.win.get('pointermove')!({ pointerId: 1, clientX: 12, clientY: 11 }); // a tremble, not a drag
    t.win.get('pointerup')!({ pointerId: 1 });
    expect(t.handed).toEqual([]);
    expect(t.click().stopImmediatePropagation).not.toHaveBeenCalled();
  });

  it('a press that moves is handed to the page where it began, and its click follows nothing', () => {
    const t = setup();
    t.down(10, 10);
    t.win.get('pointermove')!({ pointerId: 1, clientX: 30, clientY: 12 });
    expect(t.handed).toHaveLength(1);
    expect(t.handed[0]).toMatchObject({ type: 'pointerdown', clientX: 10, clientY: 10, pointerId: 1, buttons: 1, bubbles: true });
    expect(t.win.has('pointermove')).toBe(false); // handed once
    t.win.get('pointerup')?.({ pointerId: 1 });
    const click = t.click();
    expect(click.stopImmediatePropagation).toHaveBeenCalled();
    expect(click.preventDefault).toHaveBeenCalled();
    // The next plain click follows the link again.
    t.down(10, 10);
    t.win.get('pointerup')!({ pointerId: 1 });
    expect(t.click().stopImmediatePropagation).not.toHaveBeenCalled();
  });

  it('a touch press is never handed over (a finger scrolls or taps)', () => {
    const t = setup();
    const event = { pointerId: 2, pointerType: 'touch', button: 0, clientX: 0, clientY: 0, stopPropagation: vi.fn() };
    t.own.get('pointerdown')!(event);
    expect(t.win.has('pointermove')).toBe(false);
    t.detach();
    expect(t.own.size).toBe(0);
  });
});
