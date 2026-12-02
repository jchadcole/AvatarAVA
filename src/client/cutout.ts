/**
 * Background removal for scene pictures, in the admin page's browser. Many logos
 * and mascots come with a plain background (white, gray, or a checkerboard
 * painted in to look transparent) instead of a real transparent one, and show as
 * a square on the kiosk. This finds the background from the picture's edges and
 * makes it see-through.
 */

export interface CutoutResult {
  blob: Blob;
  /** Share of the picture made see-through, 0..1. */
  removed: number;
}

/** True when some of the picture is see-through (a real transparent background). */
export async function hasTransparency(source: Blob | string): Promise<boolean> {
  const img = await loadBitmap(source);
  const size = 96;
  const { data } = draw(img, size, size);
  for (let i = 3; i < data.data.length; i += 4) if (data.data[i] < 245) return true;
  return false;
}

/**
 * Which way a cut-out mascot faces, from its shape: the head (its top part) sits
 * toward the side it faces, with the body or tail trailing behind. "front" when
 * it is about even, or the picture has no transparency to go by.
 */
export async function guessFacing(source: Blob | string): Promise<"left" | "right" | "front"> {
  const img = await loadBitmap(source);
  const scale = Math.min(1, 240 / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const px = draw(img, w, h).data.data;
  let minX = w, maxX = -1, minY = h, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] < 128) continue;
      minX = Math.min(minX, x), maxX = Math.max(maxX, x), minY = Math.min(minY, y), maxY = Math.max(maxY, y);
    }
  }
  if (maxX < 0 || (minX === 0 && maxX === w - 1 && minY === 0 && maxY === h - 1)) return "front";
  const headEnd = minY + (maxY - minY) * 0.35;
  let all = 0, allX = 0, head = 0, headX = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (px[(y * w + x) * 4 + 3] < 128) continue;
      all++, allX += x;
      if (y <= headEnd) head++, headX += x;
    }
  }
  if (!head) return "front";
  const lean = (headX / head - allX / all) / (maxX - minX + 1);
  return lean < -0.04 ? "left" : lean > 0.04 ? "right" : "front";
}

/**
 * Makes a plain background see-through and trims the empty margin. `everywhere`
 * also clears background-colored areas not touching the edges (the inside of an
 * "O" in a logo); leave it off for a mascot, whose white highlights should stay.
 * Throws when the edges are not a plain background (e.g. a photo of a room).
 */
export async function removeBackground(
  source: Blob | string,
  options: { maxSize: number; everywhere: boolean },
): Promise<CutoutResult> {
  const img = await loadBitmap(source);
  const scale = Math.min(1, options.maxSize / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const { ctx, data } = draw(img, w, h);
  const px = data.data;

  const colors = backgroundColors(px, w, h);
  if (!colors.length) {
    throw new Error("The picture's edges are not a plain background, so it can't be cleaned up automatically. Use a PNG with a transparent background.");
  }
  const TOL = 42;
  // Also the blends between two background colors: a painted checkerboard's
  // squares bleed into each other in a JPG.
  const pairs: [number[], number[]][] = [];
  for (let a = 0; a < colors.length; a++) for (let b = a + 1; b < colors.length; b++) pairs.push([colors[a], colors[b]]);
  const near = (i: number, limit: number) => {
    let best = Infinity;
    for (const c of colors) best = Math.min(best, dist(px, i, c));
    for (const [a, b] of pairs) best = Math.min(best, distToSegment(px, i, a, b));
    return best < limit;
  };

  // 0 = subject, 1 = background, 2 = edge (half see-through).
  const mask = new Uint8Array(w * h);
  if (options.everywhere) {
    for (let p = 0; p < w * h; p++) if (near(p * 4, TOL)) mask[p] = 1;
  } else {
    // Grow from the edges, so only background that touches them goes.
    const queue: number[] = [];
    const seed = (x: number, y: number) => {
      const p = y * w + x;
      if (!mask[p] && near(p * 4, TOL)) {
        mask[p] = 1;
        queue.push(p);
      }
    };
    for (let x = 0; x < w; x++) seed(x, 0), seed(x, h - 1);
    for (let y = 0; y < h; y++) seed(0, y), seed(w - 1, y);
    while (queue.length) {
      const p = queue.pop()!;
      const x = p % w;
      const y = (p - x) / w;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (mask[q]) continue;
        // A soft shadow or gradient joins if it changes gently from its neighbor.
        const gentle = dist(px, q * 4, [px[p * 4], px[p * 4 + 1], px[p * 4 + 2]]) < 10 && near(q * 4, TOL * 2.2);
        if (near(q * 4, TOL) || gentle) {
          mask[q] = 1;
          queue.push(q);
        }
      }
    }
  }
  // Soften the outline: subject pixels touching the background become half see-through.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (mask[p]) continue;
      const touches =
        (x > 0 && mask[p - 1] === 1) || (x < w - 1 && mask[p + 1] === 1) || (y > 0 && mask[p - w] === 1) || (y < h - 1 && mask[p + w] === 1);
      if (touches && near(p * 4, TOL * 2.5)) mask[p] = 2;
    }
  }
  let removed = 0;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let p = 0; p < w * h; p++) {
    if (mask[p] === 1) {
      px[p * 4 + 3] = 0;
      removed++;
      continue;
    }
    if (mask[p] === 2) px[p * 4 + 3] = Math.round(px[p * 4 + 3] * 0.5);
    const x = p % w;
    const y = (p - x) / w;
    minX = Math.min(minX, x), maxX = Math.max(maxX, x), minY = Math.min(minY, y), maxY = Math.max(maxY, y);
  }
  if (maxX < 0 || removed / (w * h) > 0.97) throw new Error("Removing the background left almost nothing. Use a PNG with a transparent background.");
  ctx.putImageData(data, 0, 0);

  // Trim the empty margin, keeping a little room around the subject.
  const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.02);
  const cx = Math.max(0, minX - pad), cy = Math.max(0, minY - pad);
  const cw = Math.min(w, maxX + pad + 1) - cx, ch = Math.min(h, maxY + pad + 1) - cy;
  const out = document.createElement("canvas");
  out.width = cw;
  out.height = ch;
  out.getContext("2d")!.drawImage(ctx.canvas, cx, cy, cw, ch, 0, 0, cw, ch);
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not save the cleaned-up picture.");
  return { blob, removed: removed / (w * h) };
}

/** The colors around the picture's edge, when they are a plain background (one color, or a checkerboard's two). */
function backgroundColors(px: Uint8ClampedArray, w: number, h: number): number[][] {
  const counts = new Map<string, { n: number; sum: number[] }>();
  let total = 0;
  const add = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    const key = `${px[i] >> 4},${px[i + 1] >> 4},${px[i + 2] >> 4}`;
    const entry = counts.get(key) ?? { n: 0, sum: [0, 0, 0] };
    entry.n++;
    entry.sum[0] += px[i], entry.sum[1] += px[i + 1], entry.sum[2] += px[i + 2];
    counts.set(key, entry);
    total++;
  };
  for (let x = 0; x < w; x++) add(x, 0), add(x, h - 1);
  for (let y = 1; y < h - 1; y++) add(0, y), add(w - 1, y);
  const top = [...counts.values()].sort((a, b) => b.n - a.n);
  const colors: number[][] = [];
  let covered = 0;
  for (const entry of top.slice(0, 4)) {
    if (entry.n / total < 0.04) break;
    colors.push(entry.sum.map((v) => v / entry.n));
    covered += entry.n;
  }
  // A plain background fills most of the edge with a few colors.
  return covered / total >= 0.7 ? colors : [];
}

function distToSegment(px: Uint8ClampedArray, i: number, a: number[], b: number[]): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] || 1;
  const t = Math.max(0, Math.min(1, ((px[i] - a[0]) * ab[0] + (px[i + 1] - a[1]) * ab[1] + (px[i + 2] - a[2]) * ab[2]) / len));
  return dist(px, i, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]);
}

function dist(px: Uint8ClampedArray, i: number, c: number[]): number {
  const dr = px[i] - c[0], dg = px[i + 1] - c[1], db = px[i + 2] - c[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

async function loadBitmap(source: Blob | string): Promise<ImageBitmap> {
  const blob = typeof source === "string" ? await (await fetch(source, { credentials: "same-origin" })).blob() : source;
  return createImageBitmap(blob);
}

function draw(img: ImageBitmap, w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  return { ctx, data: ctx.getImageData(0, 0, w, h) };
}

/**
 * A picture's shape (width / height) and, when its edges are one plain color (a
 * logo on a solid banner), that color as "#rrggbb", so the TV can fill the rest
 * of its screen with it.
 */
export async function edgeColor(source: Blob | string): Promise<{ aspect: number; color: string | null }> {
  const img = await loadBitmap(source);
  const aspect = img.width / img.height;
  const scale = Math.min(1, 240 / Math.max(img.width, img.height));
  const w = Math.max(2, Math.round(img.width * scale));
  const h = Math.max(2, Math.round(img.height * scale));
  const px = draw(img, w, h).data.data;
  const edge: number[] = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) edge.push(y * w, y * w + w - 1);
  const sum = [0, 0, 0];
  let n = 0;
  for (const p of edge) {
    if (px[p * 4 + 3] < 128) continue;
    sum[0] += px[p * 4], sum[1] += px[p * 4 + 1], sum[2] += px[p * 4 + 2];
    n++;
  }
  if (n < edge.length * 0.5) return { aspect, color: null };
  const mean = sum.map((v) => v / n);
  // Plain when nearly all of the edge is close to its average color.
  let close = 0;
  for (const p of edge) if (px[p * 4 + 3] >= 128 && dist(px, p * 4, mean) < 30) close++;
  if (close / n < 0.85) return { aspect, color: null };
  const hex = mean.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  return { aspect, color: `#${hex}` };
}
