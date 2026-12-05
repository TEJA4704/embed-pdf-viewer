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
 * Here the page's lines are put in the order a reader takes them: a line
 * comes after every line that stands above it in the same column (above it,
 * and overlapping it from side to side). Lines with no such tie keep the
 * order they were drawn in, so columns, tables and anything already in
 * order stay as they are. Text turned off the page's axes (a diagonal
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

/**
 * The lines in reading order: a line goes after every line above it that it
 * overlaps from side to side.
 *
 * Which of the lines free to go comes next is settled by the drawn order with
 * the lines drawn out of place put back first: each line, as it was drawn, is
 * put after the last line above it and before the first line after that which
 * stands below it. A box drawn after everything else (a browser draws a
 * bordered note last) so lands where it stands on the page, as one block, and
 * the rest keep their order: a table stays row by row. (Taking the drawn order
 * itself as the tie-break let a table's right-hand cells, free once the box's
 * wide lines had gone, jump ahead of the box's last, narrower line: a drag from
 * the box into the table then took only the columns at the pointer's side.)
 */
function orderPieces(pieces: Piece[]): number[] {
  const m = pieces.length;
  const drawn = pieces.map((_, k) => k);
  if (m < 2 || m > MAX_PIECES) return drawn;

  // ── the drawn order, with lines drawn out of place put back ──
  const placed: number[] = [];
  for (let k = 0; k < m; k++) {
    const P = pieces[k];
    if (Number.isNaN(P.left)) {
      // A line of characters without a box: it stays after the line drawn before it.
      const before = k > 0 ? placed.indexOf(k - 1) : -1;
      placed.splice(before + 1, 0, k);
      continue;
    }
    let lo = 0;
    for (let i = 0; i < placed.length; i++) if (standsAbove(pieces[placed[i]], P)) lo = i + 1;
    let at = placed.length;
    for (let i = lo; i < placed.length; i++) {
      if (standsAbove(P, pieces[placed[i]])) {
        at = i;
        break;
      }
    }
    placed.splice(at, 0, k);
  }
  const rank = new Int32Array(m);
  placed.forEach((k, i) => (rank[k] = i));

  // ── every line after the lines above it (Kahn's ordering), ties by that rank ──
  const after: number[][] = pieces.map(() => []);
  const waiting = new Int32Array(m);
  for (let a = 0; a < m; a++) {
    for (let b = 0; b < m; b++) {
      if (a === b || !standsAbove(pieces[b], pieces[a])) continue;
      after[b].push(a); // B before A
      waiting[a]++;
    }
  }
  const done = new Uint8Array(m);
  const out: number[] = [];
  let from = 0;
  while (out.length < m) {
    let next = -1;
    for (let i = from; i < m; i++) {
      const k = placed[i];
      if (!done[k] && waiting[k] === 0) {
        next = k;
        break;
      }
    }
    if (next < 0) {
      // (Cannot happen: "above" orders lines from the top down.) Keep the drawn order.
      return drawn;
    }
    done[next] = 1;
    out.push(next);
    for (const a of after[next]) waiting[a]--;
    while (from < m && done[placed[from]]) from++;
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
