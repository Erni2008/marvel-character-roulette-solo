/**
 * Pre-rendered face of the custom roulette wheel: each slice is painted once into a bitmap — the
 * hero's photo filling the whole slice, framed on the face, over the red / black Marvel palette —
 * and the GPU then simply rotates it while spinning. Slices are painted one by one as their photos
 * decode, so nothing blocks a frame. Names live on a second, cheap layer (see paintLabel).
 */
import { isMcocImage, placeOnFace } from '../domain/faceFocus';

export interface FaceGeom {
  n: number;
  rIn: number; // in 1000-unit wheel space
  rOut: number;
}

const C = 500;

/* ---------------------------------------------------------------- slice photos */
const photoCache = new Map<string, Promise<ImageBitmap | null>>();
/** The hero's whole art, decoded and downsized off the main thread (drawn once into the face). */
export function photoBitmap(src: string): Promise<ImageBitmap | null> {
  let hit = photoCache.get(src);
  if (!hit) {
    hit = (async () => {
      try {
        const blob = await fetch(src).then((r) => (r.ok ? r.blob() : Promise.reject()));
        const full = await createImageBitmap(blob);
        const w = Math.min(full.width, 900);
        if (w === full.width) return full;
        const out = await createImageBitmap(full, { resizeWidth: w, resizeQuality: 'high' });
        full.close();
        return out;
      } catch {
        return null;
      }
    })();
    photoCache.set(src, hit);
  }
  return hit;
}

/** a portrait whose lower part and sides fade out to transparent: it melts into any slice colour */
const softCache = new WeakMap<ImageBitmap, HTMLCanvasElement>();
function softPortrait(bmp: ImageBitmap): HTMLCanvasElement {
  let c = softCache.get(bmp);
  if (c) return c;
  c = document.createElement('canvas');
  const W = (c.width = bmp.width),
    H = (c.height = bmp.height);
  const g = c.getContext('2d')!;
  g.drawImage(bmp, 0, 0);
  g.globalCompositeOperation = 'destination-in';
  const v = g.createLinearGradient(0, 0, 0, H);
  v.addColorStop(0, 'rgba(0,0,0,1)');
  v.addColorStop(0.58, 'rgba(0,0,0,1)');
  v.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = v;
  g.fillRect(0, 0, W, H);
  const h = g.createLinearGradient(0, 0, W, 0);
  h.addColorStop(0, 'rgba(0,0,0,0)');
  h.addColorStop(0.1, 'rgba(0,0,0,1)');
  h.addColorStop(0.9, 'rgba(0,0,0,1)');
  h.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = h;
  g.fillRect(0, 0, W, H);
  softCache.set(bmp, c);
  return c;
}

/* ---------------------------------------------------------------- 1–5 heroes: a poster, not a crop */
/** up to this many slices are wide enough for the hero's whole bust */
export const FEW = 5;
/** Where the whole bust (a square portrait, shoulders at its lower edge) stands. Chins sit at up to
 *  ~82% of a portrait: at this size they clear the name plate, and the shoulders run in behind the hub. */
function bustBox(n: number, rOut: number) {
  const size = (n === 5 ? 0.79 : 0.82) * rOut;
  return { size, x: C - size / 2, y: C - rOut + 12 };
}
/** the bust with only its cut edges softened: the shoulders stay, no straight photo border shows */
const bustCache = new WeakMap<ImageBitmap, HTMLCanvasElement>();
function softBust(bmp: ImageBitmap): HTMLCanvasElement {
  let c = bustCache.get(bmp);
  if (c) return c;
  c = document.createElement('canvas');
  const W = (c.width = bmp.width),
    H = (c.height = bmp.height),
    g = c.getContext('2d')!;
  g.drawImage(bmp, 0, 0);
  g.globalCompositeOperation = 'destination-in';
  const fade = (x1: number, y1: number, stops: [number, number][]) => {
    const l = g.createLinearGradient(0, 0, x1, y1);
    stops.forEach(([at, a]) => l.addColorStop(at, `rgba(0,0,0,${a})`));
    g.fillStyle = l;
    g.fillRect(0, 0, W, H);
  };
  fade(0, H, [[0, 1], [0.84, 1], [1, 0]]);
  fade(W, 0, [[0, 0], [0.07, 0.35], [0.17, 1], [0.83, 1], [0.93, 0.35], [1, 0]]);
  bustCache.set(bmp, c);
  return c;
}
function paintBust(ctx: CanvasRenderingContext2D, S: number, g: FaceGeom, i: number, photo: ImageBitmap) {
  const { n, rOut } = g,
    b = bustBox(n, rOut),
    face = { x: C, y: b.y + b.size * 0.4 },
    odd = n > 1 && n % 2 === 1 && i === n - 1,
    red = i % 2 === 0 && !odd;
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  // stage light behind the head
  const light = ctx.createRadialGradient(face.x, face.y, 0, face.x, face.y, b.size * (n <= 3 ? 1.25 : 0.95));
  light.addColorStop(0, red ? 'rgba(255,120,70,0.85)' : odd ? 'rgba(200,40,90,0.6)' : 'rgba(96,122,178,0.6)');
  light.addColorStop(0.4, red ? 'rgba(255,40,40,0.4)' : odd ? 'rgba(150,20,60,0.32)' : 'rgba(58,76,122,0.32)');
  light.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = light;
  ctx.fillRect(C - rOut, C - rOut, rOut * 2, rOut * 2);
  // comic burst: rays out of the light
  ctx.fillStyle = red ? 'rgba(255,225,200,0.09)' : 'rgba(220,230,255,0.06)';
  ctx.beginPath();
  for (let k = 0; k < 18; k++) {
    const a = (k / 18) * Math.PI * 2 + 0.09;
    ctx.moveTo(face.x, face.y);
    ctx.lineTo(face.x + Math.cos(a) * 1000, face.y + Math.sin(a) * 1000);
    ctx.lineTo(face.x + Math.cos(a + 0.16) * 1000, face.y + Math.sin(a + 0.16) * 1000);
  }
  ctx.fill();
  const bust = softBust(photo),
    k = S / 1000; // shadow sizes are in device pixels
  // very wide slices: a big faint copy fills the room beside the hero, like a poster backdrop
  if (n <= 3) {
    const big = b.size * (n === 3 ? 1.9 : 2.3);
    ctx.globalAlpha = 0.17;
    ctx.globalCompositeOperation = 'luminosity';
    ctx.drawImage(bust, C - big / 2, face.y - big * 0.42, big, big);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }
  // the hero: whole head and shoulders, with a dark drop and a thin rim of light around the outline
  // Only the shadows are drawn first (the picture itself lands far outside the canvas): painting the
  // bust more than once would harden its softened edges again.
  const m = ctx.getTransform(),
    away = S * 4;
  ctx.setTransform(m.a, m.b, m.c, m.d, m.e - away, m.f);
  ctx.shadowOffsetX = away;
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 34 * k;
  ctx.drawImage(bust, b.x, b.y, b.size, b.size);
  ctx.shadowColor = red ? 'rgba(255,214,170,0.8)' : 'rgba(190,214,255,0.7)';
  ctx.shadowBlur = 7 * k;
  ctx.drawImage(bust, b.x, b.y, b.size, b.size);
  ctx.setTransform(m);
  ctx.shadowColor = 'transparent';
  ctx.drawImage(bust, b.x, b.y, b.size, b.size);
  ctx.restore();
}

/* ---------------------------------------------------------------- painting */
export interface Slice {
  name: string;
  imagePath: string;
  src: string;
}

function wedgePath(ctx: CanvasRenderingContext2D, rIn: number, rOut: number, half: number) {
  ctx.beginPath();
  ctx.arc(C, C, rOut + 1, -Math.PI / 2 - half, -Math.PI / 2 + half);
  ctx.arc(C, C, rIn - 1, -Math.PI / 2 + half, -Math.PI / 2 - half, true);
  ctx.closePath();
}
function enterSlice(ctx: CanvasRenderingContext2D, S: number, n: number, i: number) {
  ctx.save();
  ctx.setTransform(S / 1000, 0, 0, S / 1000, 0, 0);
  ctx.translate(C, C);
  ctx.rotate((i + 0.5) * ((Math.PI * 2) / n));
  ctx.translate(-C, -C);
}

/**
 * Paint slice `i` of the face (wedge pointing up, then rotated into place): the hero's photo fills
 * the whole slice, framed on the face. Painted once per photo — never while the wheel spins.
 */
export function paintSlice(
  ctx: CanvasRenderingContext2D,
  S: number,
  g: FaceGeom,
  i: number,
  slice: Slice,
  photo: ImageBitmap | null,
  /** the photo is on its way: paint only the colours now (the halftone would be painted over at once) */
  pending = false,
) {
  const { n, rIn, rOut } = g,
    half = Math.PI / n,
    halfRad = Math.min(Math.PI / 2, half),
    span = rOut - rIn,
    // a lone slice is the whole disc: paint (and frame) all of it, not just the upper half
    fillH = n === 1 ? rOut * 2 : rOut,
    // 1–5 slices are wide: the name sits across the slice by the hub (see paintLabel), so the hero
    // gets a bigger portrait whose face sits in the open middle of the slice, clear of the name
    wide = n <= FEW;
  enterSlice(ctx, S, n, i);
  wedgePath(ctx, rIn, rOut, half);
  ctx.clip();
  // Marvel palette: signature red and deep black, alternating
  const PAL = [
    ['#1a0004', '#7d0a17', '#c8162a'],
    ['#030304', '#0e0e12', '#23232b'],
    ['#0c0208', '#360713', '#5a1022'],
  ];
  // an odd number of slices would put two reds side by side: the last one is dark wine
  const [deep, body, light] = PAL[n > 1 && n % 2 && i === n - 1 ? 2 : i % 2];
  const base = ctx.createRadialGradient(C, C, rIn, C, C, rOut);
  base.addColorStop(0, deep);
  base.addColorStop(0.55, body);
  base.addColorStop(0.93, light);
  base.addColorStop(1, body);
  ctx.fillStyle = base;
  ctx.fillRect(C - rOut, C - rOut, rOut * 2, fillH);
  // exact bounds of this slice (a 180° slice reaches the centre line at its sides)
  const boxW = 2 * rOut * Math.sin(halfRad) + 4,
    box = { x: C - boxW / 2, y: C - rOut - 2, width: boxW, height: n === 1 ? fillH + 4 : rOut + 2 - rIn * Math.cos(halfRad) + 2 };
  // one framing for every hero: a head-and-shoulders portrait near the rim, at least ~60% of the
  // slice's depth (a narrow slice crops its sides). MCoC portraits are 256 px: never blown up past
  // ~2x on screen, so faces stay crisp.
  const px = S / 1000,
    mcoc = isMcocImage(slice.imagePath),
    w = wide
      ? Math.min(span * (n <= 2 ? 1.22 : 1.12), mcoc ? 600 / px : Infinity)
      : Math.min(Math.max(box.width, span * 0.62), span * 1.1, mcoc ? 540 / px : Infinity),
    top = C - rOut + (wide ? 2 : 6);
  if (photo && mcoc && wide) paintBust(ctx, S, g, i, photo);
  else if (photo && mcoc) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(softPortrait(photo), C - w / 2, top, w, w);
    // the rim side of the portrait: soft, so the head never looks sliced off by the bezel
    const cap = ctx.createLinearGradient(0, C - rOut, 0, top + w * 0.08);
    cap.addColorStop(0, deep);
    cap.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = cap;
    ctx.fillRect(box.x, C - rOut - 2, box.width, top + w * 0.08 - (C - rOut) + 2);
  } else if (photo) {
    // HD full-body art: framed like a portrait — the face where a portrait has it, same size
    const p = placeOnFace(slice.imagePath, box, { x: C, y: top + w * 0.4 }, w * 0.34);
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    if (p.flip) {
      ctx.translate(p.x + p.width / 2, p.y + p.height / 2);
      ctx.rotate(Math.PI);
      ctx.translate(-(p.x + p.width / 2), -(p.y + p.height / 2));
    }
    ctx.drawImage(photo, p.x, p.y, p.width, p.height);
    ctx.restore();
  }
  if (photo) {
    // frame every photo: darker toward the slice edges and toward the hub (the name reads there)
    const side = ctx.createLinearGradient(box.x, 0, box.x + box.width, 0);
    side.addColorStop(0, 'rgba(5,2,10,0.55)');
    side.addColorStop(0.16, 'rgba(5,2,10,0)');
    side.addColorStop(0.84, 'rgba(5,2,10,0)');
    side.addColorStop(1, 'rgba(5,2,10,0.55)');
    ctx.fillStyle = side;
    ctx.fillRect(box.x, box.y, box.width, box.height);
    const fade = ctx.createLinearGradient(0, C - rIn, 0, C - rOut);
    fade.addColorStop(0, wide ? 'rgba(5,2,10,0.5)' : 'rgba(5,2,10,0.92)');
    fade.addColorStop(wide ? 0.16 : 0.42, wide ? 'rgba(5,2,10,0.16)' : 'rgba(5,2,10,0.5)');
    fade.addColorStop(wide ? 0.3 : 0.75, wide ? 'rgba(5,2,10,0)' : 'rgba(5,2,10,0.04)');
    fade.addColorStop(1, 'rgba(5,2,10,0)');
    ctx.fillStyle = fade;
    ctx.fillRect(box.x, box.y, box.width, box.height);
  } else if (!pending) {
    // no photo: comic halftone dots fading in toward the rim — one path, one fill (thousands of dots)
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    for (let r = rIn + 40; r < rOut - 6; r += 11) {
      const k = (r - rIn) / span,
        dot = 0.6 + k * 2.4,
        count = Math.floor((2 * r * Math.sin(halfRad)) / 11);
      for (let j = 0; j <= count; j++) {
        const a = -Math.PI / 2 - half + ((j + ((r / 11) % 2) * 0.5) / Math.max(1, count)) * 2 * half,
          x = C + Math.cos(a) * r,
          y = C + Math.sin(a) * r;
        ctx.moveTo(x + dot, y);
        ctx.arc(x, y, dot, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }
  // candy gloss on the left half of the slice, like a lacquered panel (barely there over a face)
  ctx.globalAlpha = photo ? 0.4 : 1;
  const gloss = ctx.createLinearGradient(C - Math.sin(halfRad) * rOut, 0, C + Math.sin(halfRad) * rOut, 0);
  gloss.addColorStop(0, 'rgba(255,255,255,0.0)');
  gloss.addColorStop(0.18, 'rgba(255,255,255,0.08)');
  gloss.addColorStop(0.42, 'rgba(255,255,255,0.02)');
  gloss.addColorStop(1, 'rgba(0,0,0,0.25)');
  ctx.fillStyle = gloss;
  ctx.fillRect(C - rOut, C - rOut, rOut * 2, fillH);
  ctx.globalAlpha = 1;
  if (n === 1) return ctx.restore(); // a whole disc has no edges to bevel
  // inner bevel: bright leading edge, shadow along the wedge
  wedgePath(ctx, rIn, rOut, half);
  ctx.lineWidth = 12;
  ctx.strokeStyle = 'rgba(0,0,0,0.28)';
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(C + Math.cos(-Math.PI / 2 - half) * rIn, C + Math.sin(-Math.PI / 2 - half) * rIn);
  ctx.lineTo(C + Math.cos(-Math.PI / 2 - half) * rOut, C + Math.sin(-Math.PI / 2 - half) * rOut);
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.stroke();
  const hubShade = ctx.createRadialGradient(C, C, rIn, C, C, rIn + 110);
  hubShade.addColorStop(0, 'rgba(0,0,0,0.5)');
  hubShade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = hubShade;
  ctx.fillRect(C - rOut, C - rOut, rOut * 2, fillH);
  ctx.restore();
}

/**
 * The name plate of slice `i`, on its own transparent layer: names turn to read upright where the
 * wheel will stop, and only this cheap layer is repainted for that — not the photos.
 * `screen` is where the slice's centre comes to rest, in degrees clockwise from the pointer.
 *
 * Many slices: the name runs along the radius, below the portrait. 1–5 slices: a radial name would
 * cut across the hero's face, so it lies across the slice instead, on the chest, under the chin — in
 * two lines when one would be too small to read.
 */
export function paintLabel(ctx: CanvasRenderingContext2D, S: number, g: FaceGeom, i: number, name: string, photo: boolean, screen: number) {
  const { n, rIn, rOut } = g,
    half = Math.min(Math.PI / 2, Math.PI / n),
    span = rOut - rIn,
    label = name.toUpperCase();
  if (!label) return;
  // condensed, upright, heavy — the Marvel title-card look
  const font = (px: number) => `900 ${px}px Cond, 'Roboto Condensed', 'Arial Narrow', sans-serif`;
  const at = ((screen % 360) + 360) % 360;
  let size: number, room: number, angle: number, y: number;
  const few = n <= FEW;
  let lines = [label];
  if (few) {
    const r = photo ? rIn + [0, 30, 30, 30, 32, 40][n] : rIn + span * 0.45;
    room = n <= 2 ? 330 : Math.min(330, 2 * (r - 20) * Math.tan(half) * 0.94);
    size = n <= 3 ? 40 : 36;
    y = r;
    // upside down when the slice rests on the lower half of the wheel
    angle = at > 90 && at < 270 ? Math.PI : 0;
    ctx.font = font(26);
    if (ctx.measureText(label).width + 20 > room && label.includes(' ')) {
      // split at the space that leaves the shorter longest line
      const words = label.split(' '),
        cuts = words.slice(1).map((_, k) => [words.slice(0, k + 1).join(' '), words.slice(k + 1).join(' ')]),
        longest = (l: string[]) => Math.max(...l.map((t) => ctx.measureText(t).width));
      lines = cuts.reduce((best, l) => (longest(l) < longest(best) ? l : best));
      size = 25;
      y += 12; // the taller plate keeps clear of the hub
    }
  } else {
    const r1 = rIn + 18;
    room = Math.max(40, (photo ? rIn + span * 0.44 : rOut - 26) - r1);
    y = r1 + room / 2;
    size = Math.min(n <= 6 ? 34 : n <= 12 ? 28 : 24, 2 * y * Math.sin(half) * 0.5);
    angle = at > 180 ? Math.PI / 2 : -Math.PI / 2;
  }
  const width = () => Math.max(...lines.map((t) => ctx.measureText(t).width));
  enterSlice(ctx, S, n, i);
  ctx.font = font(size);
  while (width() + size * 0.7 > room && size > 10) {
    size -= 1;
    ctx.font = font(size);
  }
  ctx.translate(C, C - y);
  ctx.rotate(angle);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const tw = Math.min(room - size * 0.7, width()),
    padX = size * 0.35,
    lineH = size * 1.04,
    boxH = lineH * lines.length + size * 0.18;
  ctx.shadowColor = 'rgba(0,0,0,0.7)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = '#e62429';
  ctx.fillRect(-tw / 2 - padX, -boxH / 2, tw + padX * 2, boxH);
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(-tw / 2 - padX, boxH * 0.12, tw + padX * 2, boxH * 0.38);
  ctx.fillStyle = '#ffffff';
  lines.forEach((t, k) => ctx.fillText(t, 0, size * 0.04 + (k - (lines.length - 1) / 2) * lineH, tw));
  ctx.restore();
}
