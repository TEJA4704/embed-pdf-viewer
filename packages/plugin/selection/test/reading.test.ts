import { describe, expect, it } from 'vitest';
import type { TextLayout } from '@embedpdf/engine-core/runtime';
import { readableCharAt, readingOf, readingRanges } from '../src/reading';

/** An upright run of `text` at (x, y) in page space, 10 points high, 6 wide a letter. */
function line(start: number, text: string, x: number, y: number) {
  return {
    start,
    rect: { x, y, width: text.length * 6, height: 10 },
    glyphs: [...text].map((ch, k) =>
      ch === ' '
        ? { loose: { x: x + k * 6, y, width: 6, height: 10 }, space: true as const }
        : { loose: { x: x + k * 6, y, width: 6, height: 10 } },
    ),
  };
}
/** A run turned by `rotation` degrees: each letter a small square quad around (x, y). */
function turned(start: number, text: string, x: number, y: number, rotation: number) {
  return {
    start,
    rotation,
    ascentFlip: false,
    rect: { x, y, width: 40, height: 40 },
    glyphs: [...text].map((_, k) => {
      const cx = x + k * 5;
      const cy = y + k * 5;
      return {
        loose: {
          upperLeft: { x: cx, y: cy },
          upperRight: { x: cx + 6, y: cy },
          lowerLeft: { x: cx, y: cy + 6 },
          lowerRight: { x: cx + 6, y: cy + 6 },
        },
      };
    }),
  };
}
function layoutOf(runs: any[]): TextLayout {
  const charCount = runs.reduce((n, r) => Math.max(n, r.start + r.glyphs.length), 0);
  return { charCount, runs } as unknown as TextLayout;
}
/** The text of the characters in reading order (decoration left out). */
const readText = (layout: TextLayout, texts: string[]) => {
  const all = texts.join('');
  const r = readingOf(layout);
  return Array.from(r.at.slice(0, r.readable), (c) => all[c]).join('');
};

describe('reading order (Lampnote)', () => {
  it('puts a box drawn after the text around it where it stands on the page', () => {
    // Drawn: "aaa" (top), "ccc" (bottom), then the box "bbb" between them.
    const texts = ['aaa', 'ccc', 'bbb'];
    const layout = layoutOf([line(0, 'aaa', 10, 10), line(3, 'ccc', 10, 50), line(6, 'bbb', 20, 30)]);
    expect(readText(layout, texts)).toBe('aaabbbccc');
    const r = readingOf(layout);
    // From the box's first letter to the bottom line's last: the box, then the bottom line.
    expect(readingRanges(r, r.pos[6], r.pos[5])).toEqual([
      [6, 8],
      [3, 5],
    ]);
  });

  it('keeps two columns in the order they were drawn', () => {
    const texts = ['L1', 'L2', 'R1', 'R2'];
    const layout = layoutOf([line(0, 'L1', 10, 10), line(2, 'L2', 10, 30), line(4, 'R1', 200, 10), line(6, 'R2', 200, 30)]);
    expect(readText(layout, texts)).toBe('L1L2R1R2');
  });

  it('sets a diagonal watermark apart: never hit, never selected', () => {
    const texts = ['WM', 'hello'];
    const layout = layoutOf([turned(0, 'WM', 12, 8, 328), line(2, 'hello', 10, 10)]);
    const r = readingOf(layout);
    expect(Array.from(r.decor)).toEqual([1, 1, 0, 0, 0, 0, 0]);
    expect(readText(layout, texts)).toBe('hello');
    expect(readingRanges(r, 0, r.at.length - 1)).toEqual([[2, 6]]);
    // A point over both the watermark and "e": the "e".
    expect(readableCharAt(r, { x: 18, y: 14 })).toBe(3);
  });

  it('keeps diagonal text that is most of the page as the page’s text', () => {
    const layout = layoutOf([turned(0, 'slanted', 10, 10, 30), line(7, 'x', 100, 100)]);
    const r = readingOf(layout);
    expect(Array.from(r.decor).every((d) => d === 0)).toBe(true);
    expect(r.readable).toBe(8);
  });

  it('keeps text turned by a right angle together, in the order it was written', () => {
    const texts = ['UP', 'body'];
    const layout = layoutOf([turned(0, 'UP', 2, 40, 270), line(2, 'body', 30, 10)]);
    const r = readingOf(layout);
    expect(Array.from(r.decor).every((d) => d === 0)).toBe(true);
    const order = readText(layout, texts);
    expect(order.includes('UP')).toBe(true);
    expect(order.includes('body')).toBe(true);
  });

  it('a line with a lower comma stays one line', () => {
    // "ab" then "," a little lower but overlapping, then "cd": one line, drawn order kept.
    const layout = layoutOf([line(0, 'ab', 10, 10), { ...line(2, ',', 22, 14) }, line(3, 'cd', 28, 10)]);
    const r = readingOf(layout);
    expect(Array.from(r.at.slice(0, r.readable))).toEqual([0, 1, 2, 3, 4]);
  });
});
