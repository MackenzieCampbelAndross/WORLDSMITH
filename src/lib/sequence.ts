// Image-sequence core (spec §4.3): DOM-free maths plus one canvas draw helper.
// Indices are 0-based; files on disk are 1-based and 4-digit (scripts/frames.sh).

/** Desktop and mobile hero sets produced by scripts/frames.sh (w×h: pixel size of every frame). */
export const HERO_FRAMES = {
  d: { dir: "/seq/hero/v2/d", count: 113, w: 1600, h: 900 },
  m: { dir: "/seq/hero/v2/m", count: 57, w: 864, h: 1080 },
} as const;

/** Canvas pixel ratio for a cover-fitted w×h frame in a cw×ch box: device DPR, but never denser than the frame itself. */
export const coverDpr = (w: number, h: number, cw: number, ch: number, dpr: number) =>
  Math.min(dpr, Math.max(1, Math.min(w / cw, h / ch)));

/** URL of 0-based frame `i` in a frames.sh folder. */
export const frameSrc = (dir: string, i: number) => `${dir}/${String(i + 1).padStart(4, "0")}.webp`;

const STRIDES = [8, 4, 2, 1];

/** Load order: stride 8 (plus the last frame), then 4, 2, 1. Every index exactly once. */
export function preloadOrder(count: number): number[] {
  const seen = new Uint8Array(count);
  const order: number[] = [];
  const push = (i: number) => {
    if (!seen[i]) {
      seen[i] = 1;
      order.push(i);
    }
  };
  for (const stride of STRIDES) {
    for (let i = 0; i < count; i += stride) push(i);
    if (stride === STRIDES[0] && count > 0) push(count - 1);
  }
  return order;
}

/** How many leading entries of preloadOrder(count) form the first pass (the loader gate). */
export const firstPassSize = (count: number) =>
  count <= 0 ? 0 : Math.ceil(count / STRIDES[0]) + ((count - 1) % STRIDES[0] ? 1 : 0);

/** Fractional frame index for progress p: frame 0 until `from`, last frame from `to`, linear between. */
export function frameAt(p: number, count: number, from = 0, to = 1): number {
  const t = to > from ? (p - from) / (to - from) : p >= to ? 1 : 0;
  return Math.min(Math.max(t, 0), 1) * (count - 1);
}

/** 0..1 position of v across [a, b], clamped. */
export const ramp = (v: number, a: number, b: number) => Math.min(Math.max((v - a) / (b - a), 0), 1);

/** Brick-engine progress: the autoplayed intro (0..1) plus the scroll build over [0, end]; continuous in both inputs. */
export const buildAt = (p: number, intro: number, end: number) => intro + (1 - intro) * ramp(p, 0, end);

/** 0-based index in a set of `count` frames for 1-based frame `f` of the `master`-frame original. */
export const fromMaster = (f: number, count: number, master = 113) =>
  Math.round(((Math.min(Math.max(f, 1), master) - 1) * (count - 1)) / Math.max(master - 1, 1));

/**
 * Step index for progress p over ascending `edges` (0..edges.length), sticky by `h` around each edge:
 * leaving step `prev` needs p to clear the edge by h, so scroll jitter at a threshold never flickers.
 */
export function stepAt(p: number, edges: readonly number[], prev: number, h = 0) {
  const up = edges.filter((e) => p >= e + h).length;
  const down = edges.filter((e) => p >= e - h).length;
  return Math.min(Math.max(prev, up), down);
}

/** Nearest loaded frames around fractional index x and the blend between them; null if none loaded. */
export function blendPair(x: number, count: number, loaded: (i: number) => boolean) {
  const lo = Math.min(Math.max(Math.floor(x), 0), count - 1);
  let a = lo;
  while (a >= 0 && !loaded(a)) a--;
  let b = Math.min(lo + (x > lo ? 1 : 0), count - 1);
  while (b < count && !loaded(b)) b++;
  if (a < 0 && b >= count) return null;
  if (a < 0) return { a: b, b, t: 0 };
  if (b >= count || b === a) return { a, b: a, t: 0 };
  return { a, b, t: Math.min(Math.max((x - a) / (b - a), 0), 1) };
}

type Drawable = { width: number; height: number };

/** Source rect that covers a w×h box (same maths as SVG preserveAspectRatio="xMidYMid slice"). */
export function coverRect(src: Drawable, w: number, h: number) {
  const scale = Math.max(w / src.width, h / src.height);
  const sw = w / scale;
  const sh = h / scale;
  return { sx: (src.width - sw) / 2, sy: (src.height - sh) / 2, sw, sh };
}

/** Draws img cover-fitted into a w×h canvas at the given alpha. Img must be loaded. */
export function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, w: number, h: number, alpha = 1) {
  const src = { width: img.naturalWidth, height: img.naturalHeight };
  if (!src.width || !src.height) return;
  const { sx, sy, sw, sh } = coverRect(src, w, h);
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  ctx.globalAlpha = 1;
}
