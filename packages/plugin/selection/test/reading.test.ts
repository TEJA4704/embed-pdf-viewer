import { describe, expect, it } from 'vitest';
import type { TextLayout } from '@embedpdf/engine-core/runtime';
import { caretAt, readableCharAt, readingOf, readingRanges } from '../src/reading';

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

  it('a box drawn last, its last line narrow, goes before a table under it, and the table stays row by row', () => {
    // As a browser prints a page: the text above, a heading, a table row by
    // row, and last the bordered box between the text and the heading, whose
    // last line is short (it does not reach the table's right-hand cells).
    const parts: Array<[string, number, number]> = [
      ['above', 10, 10],
      ['Heading', 10, 130],
      ['#', 10, 150],
      ['Name', 40, 150],
      ['Code', 200, 150],
      ['Page', 260, 150],
      ['1', 10, 170],
      ['Two Sum', 40, 170],
      ['#1', 200, 170],
      ['149', 260, 170],
      ['From my notebook', 14, 40],
      ['Before any clever idea ask: would a dict', 20, 60],
      ['Say the key out loud: what am I looking', 20, 80],
      ['Most bugs', 20, 100],
    ];
    let start = 0;
    const runs = parts.map(([text, x, y]) => {
      const run = line(start, text, x, y);
      start += text.length;
      return run;
    });
    const texts = parts.map(([text]) => text);
    expect(readText(layoutOf(runs), texts)).toBe(
      'above' +
        'From my notebook' +
        'Before any clever idea ask: would a dict' +
        'Say the key out loud: what am I looking' +
        'Most bugs' +
        'Heading' +
        '#NameCodePage' +
        '1Two Sum#1149',
    );
  });

  it('a footer drawn first, narrower than the table, still goes last, and the table stays whole', () => {
    // The owner's page 24 as PDFium reads it: the header, the footer (drawn
    // early, starting right of the table's first column), the text, the
    // heading and the table row by row, and last the box.
    const parts: Array<[string, number, number]> = [
      ['Header', 200, 10],
      ['Fun fact', 40, 300],
      ['text', 10, 30],
      ['Heading', 10, 130],
      ['#', 10, 150],
      ['Name', 40, 150],
      ['Code', 200, 150],
      ['1', 10, 170],
      ['Two Sum', 40, 170],
      ['C1', 200, 170],
      ['From my notebook', 14, 70],
      ['Most bugs', 20, 90],
    ];
    let start = 0;
    const runs = parts.map(([text, x, y]) => {
      const run = line(start, text, x, y);
      start += text.length;
      return run;
    });
    expect(readText(layoutOf(runs), parts.map(([text]) => text))).toBe(
      'Header' + 'text' + 'From my notebook' + 'Most bugs' + 'Heading' + '#NameCode' + '1Two SumC1' + 'Fun fact',
    );
  });

  it('finds where a drag off the letters stands: margins, gaps between lines, past the text', () => {
    const texts = ['first line', 'second line', 'L', 'R'];
    const layout = layoutOf([
      line(0, 'first line', 10, 10), // characters 0 to 9, x 10 to 70
      line(10, 'second line', 10, 30), // 10 to 20
      line(21, 'L', 10, 60), // a table row: two cells far apart
      line(22, 'R', 200, 60),
    ]);
    const r = readingOf(layout);
    expect(readText(layout, texts)).toBe('first linesecond lineLR');
    expect(caretAt(r, { x: 30, y: 2 })).toBe('before'); // above all the text
    expect(caretAt(r, { x: 30, y: 90 })).toBe('after'); // below it
    expect(caretAt(r, { x: 300, y: 14 })).toBe(9); // right of the first line: its last letter
    expect(caretAt(r, { x: 0, y: 34 })).toBe(10); // left of the second: its first
    expect(caretAt(r, { x: 43, y: 28 })).toBe(15); // nearer the second line than the first
    expect(caretAt(r, { x: 150, y: 64 })).toBe(22); // between the cells, nearer the right one
    expect(caretAt(layoutOf([]) && readingOf(layoutOf([])), { x: 1, y: 1 })).toBe(null); // no text
  });

  it('a line with a lower comma stays one line', () => {
    // "ab" then "," a little lower but overlapping, then "cd": one line, drawn order kept.
    const layout = layoutOf([line(0, 'ab', 10, 10), { ...line(2, ',', 22, 14) }, line(3, 'cd', 28, 10)]);
    const r = readingOf(layout);
    expect(Array.from(r.at.slice(0, r.readable))).toEqual([0, 1, 2, 3, 4]);
  });
});
