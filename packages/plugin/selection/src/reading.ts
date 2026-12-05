/**
 * A page's characters in reading order (Lampnote).
 *
 * A PDF stores its text in the order it was drawn, and a selection that
 * follows that order jumps: a browser that prints a page draws the boxes
 * (a bordered note, a code block) after the text around them, and a
 * watermark first. Dragging from a box up into the text around it then
 * selected everything drawn in between and skipped the box itself; a
 * pointer over the watermark's letters started the selection on them.
 *
 * Here the page's lines are put in the order a reader takes them. Lines
 * drawn one after another as text flows make a block (a paragraph, a table
 * row by row, a box), which keeps its drawn order; a block comes after every
 * block with a line standing above one of its lines in the same column (above
 * it, and overlapping it from side to side). Blocks with no such tie keep the
 * order they were drawn in, so columns, tables and anything already in order
 * stay as they are (see `orderPieces`). Text turned off the page's axes (a diagonal
 * watermark or stamp) is set apart as decoration: it is never hit by the
 * pointer, selected or copied, unless it is most of the page's text.
 */
import type { TextLayout } from '@embedpdf/engine-core/runtime';

export interface PageReading {
  /** The reading position of each character (decoration after all the rest). */
  readonly pos: Int32Array;
  /** The character at each reading position. */
  readonly at: Int32Array;
  /** 1 for a character of decoration (a diagonal watermark or stamp). */
  readonly decor: Uint8Array;
  /** Characters that are not decoration: reading positions 0 to `readable - 1`. */
  readonly readable: number;
  /** Each character's box in page space (left, top, right, bottom; NaN for none). */
  readonly boxes: Float64Array;
  /** The average height of a character with a box. */
  readonly avgHeight: number;
  /** The page's lines (decoration left out), in the order they were drawn. */
  readonly lines: readonly ReadingLine[];
}

/** A line of the page: its characters (`start` to `end`, as drawn) and its box in page space. */
export interface ReadingLine {
  readonly start: number;
  readonly end: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface Piece {
  start: number;
  end: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** The last character with a box: where the line goes on from. */
  lastLeft: number;
  lastRight: number;
  /** For text turned by a right angle: its run (such a run is one piece, in its own order). */
  run: number;
}

/** Diagonal: more than 10° from every axis of the page. */
const isDiagonal = (rotation: number): boolean => {
  const off = ((rotation % 90) + 90) % 90;
  return off > 10 && off < 80;
};
/** Pages with more lines than this keep the order they were drawn in (the ordering is quadratic). */
const MAX_PIECES = 4000;

const cache = new WeakMap<TextLayout, PageReading>();

/** The page's reading order, worked out once per text layout. */
export function readingOf(layout: TextLayout): PageReading {
  let r = cache.get(layout);
  if (!r) {
    r = buildReading(layout);
    cache.set(layout, r);
  }
  return r;
}

function buildReading(layout: TextLayout): PageReading {
  const n = layout.charCount;
  const boxes = new Float64Array(n * 4).fill(NaN);
  const decor = new Uint8Array(n);
  const turned = new Uint8Array(n); // upright text 0; turned by a right angle 1
  const runOf = new Int32Array(n).fill(-1);
  let boxed = 0;
  let decorBoxed = 0;
  let heights = 0;

  (layout.runs as readonly any[]).forEach((run, runIndex) => {
    const rotated = 'rotation' in run;
    const diagonal = rotated && isDiagonal(run.rotation);
    run.glyphs.forEach((g: any, k: number) => {
      const i = run.start + k;
      if (i < 0 || i >= n) return;
      runOf[i] = runIndex;
      if (diagonal) decor[i] = 1;
      if (rotated && !diagonal) turned[i] = 1;
      if (g.empty) return;
      let left: number, top: number, right: number, bottom: number;
      if (rotated) {
        const q = g.loose;
        const xs = [q.upperLeft.x, q.upperRight.x, q.lowerLeft.x, q.lowerRight.x];
        const ys = [q.upperLeft.y, q.upperRight.y, q.lowerLeft.y, q.lowerRight.y];
        left = Math.min(...xs);
        right = Math.max(...xs);
        top = Math.min(...ys);
        bottom = Math.max(...ys);
      } else {
        const b = g.loose;
        left = b.x;
        top = b.y;
        right = b.x + b.width;
        bottom = b.y + b.height;
      }
      if (!(right > left) || !(bottom > top)) return;
      boxes.set([left, top, right, bottom], i * 4);
      boxed++;
      heights += bottom - top;
      if (diagonal) decorBoxed++;
    });
  });
  // Text turned off the axes that is most of the page is the page's text, not decoration.
  if (decorBoxed * 2 > boxed) decor.fill(0);
  const avgHeight = boxed ? heights / boxed : 0;

  // ── lines, in the order they were drawn ──
  const pieces: Piece[] = [];
  const decorChars: number[] = [];
  let cur: Piece | null = null;
  const close = () => {
    if (cur) pieces.push(cur);
    cur = null;
  };
  for (let i = 0; i < n; i++) {
    if (decor[i]) {
      close();
      decorChars.push(i);
      continue;
    }
    const left = boxes[i * 4];
    if (Number.isNaN(left)) {
      // No box (a space PDFium made, a line's end): it goes with the line it is in.
      if (cur) cur.end = i;
      else cur = { start: i, end: i, left: NaN, top: NaN, right: NaN, bottom: NaN, lastLeft: NaN, lastRight: NaN, run: -1 };
      continue;
    }
    const top = boxes[i * 4 + 1];
    const right = boxes[i * 4 + 2];
    const bottom = boxes[i * 4 + 3];
    const h = bottom - top;
    let same = false;
    if (turned[i] || (cur && cur.run >= 0)) {
      // Text turned by a right angle: its run is one piece, in the order it was written.
      same = !!cur && cur.run === (turned[i] ? runOf[i] : -2);
    } else if (cur && !Number.isNaN(cur.left)) {
      const c: Piece = cur;
      const overlap = Math.min(bottom, c.bottom) - Math.max(top, c.top);
      const lineH = c.bottom - c.top;
      same =
        overlap >= 0.3 * Math.min(h, lineH) &&
        left >= c.lastLeft - h && // not back to the left: another line beside it
        left - c.lastRight <= 4 * Math.max(h, lineH); // not far to the right: another column
    } else if (cur) {
      same = true; // a line that so far had only characters without a box
    }
    if (!same) {
      close();
      cur = { start: i, end: i, left, top, right, bottom, lastLeft: left, lastRight: right, run: turned[i] ? runOf[i] : -1 };
      continue;
    }
    const c: Piece = cur!;
    c.end = i;
    if (Number.isNaN(c.left)) {
      c.left = left;
      c.top = top;
      c.right = right;
      c.bottom = bottom;
    } else {
      c.left = Math.min(c.left, left);
      c.top = Math.min(c.top, top);
      c.right = Math.max(c.right, right);
      c.bottom = Math.max(c.bottom, bottom);
    }
    c.lastLeft = left;
    c.lastRight = right;
  }
  close();

  // ── the reading order of the lines ──
  const order = orderPieces(pieces);
  const at = new Int32Array(n);
  const pos = new Int32Array(n);
  let p = 0;
  for (const k of order) {
    const piece = pieces[k];
    for (let i = piece.start; i <= piece.end; i++) {
      at[p] = i;
      pos[i] = p++;
    }
  }
  const readable = p;
  for (const i of decorChars) {
    at[p] = i;
    pos[i] = p++;
  }
  const lines: ReadingLine[] = pieces
    .filter((piece) => !Number.isNaN(piece.left))
    .map(({ start, end, left, top, right, bottom }) => ({ start, end, left, top, right, bottom }));
  return { pos, at, decor, readable, boxes, avgHeight, lines };
}

/** Whether line `b` stands above line `a` in the same column (above it, and overlapping it from side to side). */
function standsAbove(b: Piece, a: Piece): boolean {
  if (Number.isNaN(a.left) || Number.isNaN(b.left)) return false;
  const tol = 0.25 * Math.min(a.bottom - a.top, b.bottom - b.top);
  if (!(b.bottom <= a.top + tol && b.top < a.top)) return false;
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5;
}

/** Whether line `next`, drawn right after `prev`, goes on the same flow of text (a block). */
function flowsOn(prev: Piece, next: Piece, blockLeft: number, blockRight: number): boolean {
  const prevH = prev.bottom - prev.top;
  const nextH = next.bottom - next.top;
  const overlap = Math.min(prev.bottom, next.bottom) - Math.max(prev.top, next.top);
  // On the same line: going on to the right (the next cell of a table row, the next part of a line).
  if (overlap >= 0.3 * Math.min(prevH, nextH)) return next.left >= prev.left;
  // The next line: just below (no wider a gap than a line and a half) and under the block.
  const h = Math.max(prevH, nextH);
  const gap = next.top - prev.bottom;
  if (gap < -0.25 * h || gap > 1.5 * h) return false;
  return Math.min(blockRight, next.right) - Math.max(blockLeft, next.left) > 0;
}

/**
 * The lines in reading order.
 *
 * Lines drawn one after another as text flows (each on the same line to the
 * right of the one before, or on the next line under it) make a block: a
 * paragraph, a whole table row by row, a box. A block keeps the order it was
 * drawn in, and the blocks are put in order as wholes: a block goes after every
 * block that has a line above one of its lines, overlapping it from side to
 * side; among the blocks free to go, the one drawn first goes. So a box drawn
 * after everything else (a browser draws a bordered note last) lands where it
 * stands, a footer drawn first goes last, columns side by side keep their order,
 * and a table is never split. (Ordering line by line let a table's cells go
 * apart: a box drawn last whose short last line stood over only the table's
 * left-hand columns held those back while the right-hand cells went ahead, so a
 * drag from the box into the table took only the columns on the pointer's side.)
 */
function orderPieces(pieces: Piece[]): number[] {
  const m = pieces.length;
  const drawn = pieces.map((_, k) => k);
  if (m < 2 || m > MAX_PIECES) return drawn;

  // ── blocks, in the order they were drawn ──
  const blocks: number[][] = [];
  const blockOf = new Int32Array(m);
  let current: number[] | null = null;
  let last: Piece | null = null;
  let left = 0;
  let right = 0;
  for (let k = 0; k < m; k++) {
    const P = pieces[k];
    if (Number.isNaN(P.left)) {
      // Characters without a box (a line's end): they go with the block they are in.
      if (!current) blocks.push((current = []));
      current.push(k);
      blockOf[k] = blocks.length - 1;
      continue;
    }
    if (current && last && flowsOn(last, P, left, right)) {
      current.push(k);
      left = Math.min(left, P.left);
      right = Math.max(right, P.right);
    } else if (current && !last) {
      current.push(k); // a block that so far had only characters without a box
      left = P.left;
      right = P.right;
    } else {
      blocks.push((current = [k]));
      left = P.left;
      right = P.right;
    }
    last = P;
    blockOf[k] = blocks.length - 1;
  }
  const count = blocks.length;
  if (count < 2) return drawn;

  // ── which block goes before which: one with a line above a line of the other ──
  // (Where each has a line above the other, as a box floated beside a paragraph
  // does, neither waits: the drawn order decides.)
  const above = new Uint8Array(count * count); // above[b * count + a]: block b has a line above one of a's
  for (let a = 0; a < m; a++) {
    for (let b = 0; b < m; b++) {
      const A = blockOf[a];
      const B = blockOf[b];
      if (A === B || above[B * count + A]) continue;
      if (standsAbove(pieces[b], pieces[a])) above[B * count + A] = 1;
    }
  }
  const after: number[][] = blocks.map(() => []);
  const waiting = new Int32Array(count);
  for (let A = 0; A < count; A++) {
    for (let B = 0; B < count; B++) {
      if (A === B || !above[B * count + A] || above[A * count + B]) continue;
      after[B].push(A);
      waiting[A]++;
    }
  }

  // ── Kahn's ordering of the blocks; the earliest drawn among those free goes next ──
  const done = new Uint8Array(count);
  const out: number[] = [];
  for (let placed = 0; placed < count; placed++) {
    let next = -1;
    for (let B = 0; B < count; B++) {
      if (!done[B] && waiting[B] === 0) {
        next = B;
        break;
      }
    }
    // Blocks that wait on each other round a circle: the earliest drawn of them goes.
    if (next < 0) for (let B = 0; B < count && next < 0; B++) if (!done[B]) next = B;
    done[next] = 1;
    out.push(...blocks[next]);
    for (const A of after[next]) waiting[A]--;
  }
  return out;
}

/**
 * The character nearest a point that is not decoration, as the layout finds
 * one (inside its box first, then within 1.5 lines), or null.
 */
export function readableCharAt(r: PageReading, point: { x: number; y: number }): number | null {
  const n = r.pos.length;
  const half = (r.avgHeight * 1.5) / 2;
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < n; i++) {
    if (r.decor[i]) continue;
    const left = r.boxes[i * 4];
    if (Number.isNaN(left)) continue;
    const top = r.boxes[i * 4 + 1];
    const right = r.boxes[i * 4 + 2];
    const bottom = r.boxes[i * 4 + 3];
    if (point.x >= left && point.x <= right && point.y >= top && point.y <= bottom) return i;
    if (point.x < left - half || point.x > right + half || point.y < top - half || point.y > bottom + half) continue;
    const dx = point.x < left ? left - point.x : point.x > right ? point.x - right : 0;
    const dy = point.y < top ? top - point.y : point.y > bottom ? point.y - bottom : 0;
    if (dx + dy < bestDist) {
      bestDist = dx + dy;
      best = i;
    }
  }
  return best >= 0 ? best : null;
}

/**
 * Where a drag that has left the text stands in it, as a text editor takes
 * it: above all the page's text, its start ('before'); below it, its end
 * ('after'); otherwise the character nearest from side to side in the line at
 * that height (the nearest line when the point is between lines). So a
 * pointer in a margin, in the gap between two lines or beside a table still
 * moves the selection, instead of leaving it where it last touched a letter.
 * Null when the page has no text.
 */
export function caretAt(r: PageReading, point: { x: number; y: number }): number | 'before' | 'after' | null {
  const lines = r.lines;
  if (lines.length === 0 || r.readable === 0) return null;
  let top = Infinity;
  let bottom = -Infinity;
  for (const line of lines) {
    top = Math.min(top, line.top);
    bottom = Math.max(bottom, line.bottom);
  }
  if (point.y < top) return 'before';
  if (point.y > bottom) return 'after';
  let best = lines[0];
  let bestDy = Infinity;
  let bestDx = Infinity;
  for (const line of lines) {
    const dy = point.y < line.top ? line.top - point.y : point.y > line.bottom ? point.y - line.bottom : 0;
    const dx = point.x < line.left ? line.left - point.x : point.x > line.right ? point.x - line.right : 0;
    if (dy < bestDy - 0.01 || (Math.abs(dy - bestDy) <= 0.01 && dx < bestDx)) {
      best = line;
      bestDy = dy;
      bestDx = dx;
    }
  }
  let char = -1;
  let charDx = Infinity;
  for (let i = best.start; i <= best.end; i++) {
    const left = r.boxes[i * 4];
    if (Number.isNaN(left) || r.decor[i]) continue;
    const right = r.boxes[i * 4 + 2];
    const dx = point.x < left ? left - point.x : point.x > right ? point.x - right : 0;
    if (dx < charDx || (dx === charDx && point.x > right)) {
      char = i;
      charDx = dx;
    }
  }
  return char >= 0 ? char : best.start;
}

/**
 * The characters from reading position `from` to `to` (inclusive), without
 * decoration, as runs of consecutive characters in reading order.
 */
export function readingRanges(r: PageReading, from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const lo = Math.max(0, Math.min(from, to));
  const hi = Math.min(r.at.length - 1, Math.max(from, to));
  let s = -1;
  let e = -1;
  for (let p = lo; p <= hi; p++) {
    const c = r.at[p];
    if (r.decor[c]) continue;
    if (s >= 0 && c === e + 1) {
      e = c;
      continue;
    }
    if (s >= 0) out.push([s, e]);
    s = e = c;
  }
  if (s >= 0) out.push([s, e]);
  return out;
}
