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
export function paintSlice(ctx: CanvasRenderingContext2D, S: number, g: FaceGeom, i: number, slice: Slice, photo: ImageBitmap | null) {
  const { n, rIn, rOut } = g,
    half = Math.PI / n,
    halfRad = Math.min(Math.PI / 2, half),
    span = rOut - rIn;
  enterSlice(ctx, S, n, i);
  wedgePath(ctx, rIn, rOut, half);
  ctx.clip();
  // Marvel palette: signature red and deep black, alternating
  const PAL = [
    ['#1a0004', '#7d0a17', '#c8162a'],
    ['#030304', '#0e0e12', '#23232b'],
  ];
  const [deep, body, light] = PAL[i % 2];
  const base = ctx.createRadialGradient(C, C, rIn, C, C, rOut);
  base.addColorStop(0, deep);
  base.addColorStop(0.55, body);
  base.addColorStop(0.93, light);
  base.addColorStop(1, body);
  ctx.fillStyle = base;
  ctx.fillRect(C - rOut, C - rOut, rOut * 2, rOut);
  // exact bounds of this slice (a 180° slice reaches the centre line at its sides)
  const boxW = 2 * rOut * Math.sin(halfRad) + 4,
    box = { x: C - boxW / 2, y: C - rOut - 2, width: boxW, height: rOut + 2 - rIn * Math.cos(halfRad) + 2 };
  // one framing for every hero: a head-and-shoulders portrait near the rim, at least ~60% of the
  // slice's depth (a narrow slice crops its sides). MCoC portraits are 256 px: never blown up past
  // ~2x on screen, so faces stay crisp.
  const px = S / 1000,
    mcoc = isMcocImage(slice.imagePath),
    w = Math.min(Math.max(box.width, span * 0.62), span * 1.1, mcoc ? 540 / px : Infinity),
    top = C - rOut + 6;
  if (photo && mcoc) {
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
    fade.addColorStop(0, 'rgba(5,2,10,0.92)');
    fade.addColorStop(0.42, 'rgba(5,2,10,0.5)');
    fade.addColorStop(0.75, 'rgba(5,2,10,0.04)');
    fade.addColorStop(1, 'rgba(5,2,10,0)');
    ctx.fillStyle = fade;
    ctx.fillRect(box.x, box.y, box.width, box.height);
  } else {
    // no photo: comic halftone dots fading in toward the rim
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.28)';
    for (let r = rIn + 40; r < rOut - 6; r += 11) {
      const k = (r - rIn) / span,
        dot = 0.6 + k * 2.4,
        count = Math.floor((2 * r * Math.sin(halfRad)) / 11);
      for (let j = 0; j <= count; j++) {
        const a = -Math.PI / 2 - half + ((j + ((r / 11) % 2) * 0.5) / Math.max(1, count)) * 2 * half;
        ctx.beginPath();
        ctx.arc(C + Math.cos(a) * r, C + Math.sin(a) * r, dot, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  // candy gloss on the left half of the slice, like a lacquered panel (barely there over a face)
  ctx.globalAlpha = photo ? 0.4 : 1;
  const gloss = ctx.createLinearGradient(C - Math.sin(halfRad) * rOut, 0, C + Math.sin(halfRad) * rOut, 0);
  gloss.addColorStop(0, 'rgba(255,255,255,0.0)');
  gloss.addColorStop(0.18, 'rgba(255,255,255,0.08)');
  gloss.addColorStop(0.42, 'rgba(255,255,255,0.02)');
  gloss.addColorStop(1, 'rgba(0,0,0,0.25)');
  ctx.fillStyle = gloss;
  ctx.fillRect(C - rOut, C - rOut, rOut * 2, rOut);
  ctx.globalAlpha = 1;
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
  ctx.fillRect(C - rOut, C - rOut, rOut * 2, rOut);
  ctx.restore();
}

/**
 * The name plate of slice `i`, on its own transparent layer: names flip to read upright where the
 * wheel will stop, and only this cheap layer is repainted for that — not the photos.
 */
export function paintLabel(ctx: CanvasRenderingContext2D, S: number, g: FaceGeom, i: number, name: string, photo: boolean, flip: boolean) {
  const { n, rIn, rOut } = g,
    half = Math.min(Math.PI / 2, Math.PI / n),
    span = rOut - rIn,
    r1 = rIn + 18,
    room = Math.max(40, (photo ? rIn + span * 0.44 : rOut - 26) - r1),
    mid = r1 + room / 2,
    label = name.toUpperCase();
  if (!label) return;
  enterSlice(ctx, S, n, i);
  // condensed, upright, heavy — the Marvel title-card look
  const font = (px: number) => `900 ${px}px Cond, 'Roboto Condensed', 'Arial Narrow', sans-serif`;
  let size = Math.min(n <= 6 ? 34 : n <= 12 ? 28 : 24, 2 * mid * Math.sin(half) * 0.5);
  ctx.font = font(size);
  while (ctx.measureText(label).width + size * 0.7 > room && size > 10) {
    size -= 1;
    ctx.font = font(size);
  }
  ctx.translate(C, C - mid);
  ctx.rotate(flip ? Math.PI / 2 : -Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const tw = Math.min(room - size * 0.7, ctx.measureText(label).width),
    padX = size * 0.35,
    boxH = size * 1.22;
  ctx.shadowColor = 'rgba(0,0,0,0.7)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = '#e62429';
  ctx.fillRect(-tw / 2 - padX, -boxH / 2, tw + padX * 2, boxH);
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(-tw / 2 - padX, boxH * 0.12, tw + padX * 2, boxH * 0.38);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, 0, size * 0.04, tw);
  ctx.restore();
}
