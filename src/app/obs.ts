/**
 * OBS mode: the tablet runs the game ("host"); OBS loads the game with `?obs=<room>` as a Browser
 * Source ("viewer"). The viewer is a read-only mirror: the host streams its state (screen, session,
 * settings) and the few UI states that live inside screens (useShared) over a direct WebRTC data
 * channel; animations and sounds play locally in OBS. PeerJS's free broker only introduces the two.
 * Nothing of the game shows on the streamer's monitors: the mirror lives inside OBS.
 */
import type { DataConnection, Peer } from 'peerjs';
import { joinRelay, type Relay } from './relay';
import { SOLO } from './solo';
import type { GameSession, Screen, Statistics } from '../domain/game';
import type { Settings } from '../domain/settings';
import type { Modal } from './Store';

export interface Snapshot {
  screen: Screen;
  session: GameSession | null;
  settings: Settings;
  modal: Modal;
  statistics: Statistics;
  revealBg: string;
  crystalSound: string;
}
/** e/q: the tablet's page id and message number. The same message may arrive twice (direct link
 *  and relay both carry it): OBS applies the first copy and drops the other. */
type Stamp = { e?: string; q?: number };
type Msg =
  | ({ t: 'state'; s: Snapshot; now: number } & Stamp)
  | ({ t: 'ui'; k: string; v: unknown; now: number } & Stamp)
  | ({ t: 'hello'; ui: [string, unknown][]; s: Snapshot | null; now: number } & Stamp)
  | { t: 'ping'; c: number }
  | { t: 'hi' }
  | { t: 'beat' }
  | { t: 'diag'; d: ViewerDiag }
  | { t: 'pong'; c: number; h: number; now?: number };

const param = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('obs') : null;
/** the room this page mirrors (OBS browser source), or null on the tablet */
export const viewerRoom = param && /^[a-z0-9]{6,32}$/i.test(param) ? param.toLowerCase() : null;
export const isViewer = !!viewerRoom;
const peerId = (room: string) => `mcr-obs-v1-${room}`;

/* ------------------------------------------------------------------ shared UI state */
const ui = new Map<string, unknown>();
const uiListeners = new Set<() => void>();
const notifyUi = () => uiListeners.forEach((f) => f());
export function subscribeUi(f: () => void) {
  uiListeners.add(f);
  return () => void uiListeners.delete(f);
}
export function getUi<T>(k: string, fallback: T): T {
  return ui.has(k) ? (ui.get(k) as T) : fallback;
}
/** host: set and send a UI value; viewer: ignored (the host owns everything) */
export function setUi(k: string, v: unknown) {
  if (isViewer) return;
  // re-insert so the newest keys sit at the end; keep the table small by dropping keys of finished
  // rounds (the oldest), never the long-lived ones (chat.*)
  ui.delete(k);
  ui.set(k, v);
  notifyUi();
  if (ui.size > 60)
    for (const key of [...ui.keys()].filter((x) => !x.startsWith('chat.')).slice(0, ui.size - 60)) ui.delete(key);
  send({ t: 'ui', k, v, now: Date.now() });
}

/* ------------------------------------------------------------------ status (both sides) */
/** what OBS reports about itself: lets the tablet warn when the stream can't run smoothly */
export type ViewerDiag = {
  fps: number;
  gpu: string;
  software: boolean;
  lite: boolean;
  inObs: boolean;
  /** browser engine major version (OBS 30 and older ship Chromium 103) */
  chrome?: number;
  /** the CSS this game relies on is all there (old OBS browsers lack some of it) */
  modern?: boolean;
  os?: string;
  /** the link as OBS sees it */
  via?: 'direct' | 'relay' | 'both';
  rtt?: number;
  drops?: number;
  /** the longest silence from the tablet in the last minute, ms (a freeze on stream if long) */
  gap?: number;
  /** the longest time this OBS page itself was frozen / hidden in the last minute, ms */
  selfStall?: number;
  at?: number;
};
export type LinkStatus = {
  state: 'off' | 'connecting' | 'ready' | 'error';
  viewers: number;
  detail?: string;
  diag?: ViewerDiag;
  /** how OBS is linked: straight to the tablet, or through the internet relay */
  via?: 'direct' | 'relay';
  /** OBS: why it is still waiting (no tablet answers on this link) */
  hint?: 'no-tablet';
  /** tablet: the longest time this page itself was frozen / in the background in the last minute, ms */
  selfStall?: number;
};
let status: LinkStatus = { state: 'off', viewers: 0 };
const statusListeners = new Set<() => void>();
function setStatus(s: Partial<LinkStatus>) {
  status = { ...status, ...s };
  statusListeners.forEach((f) => f());
}
export const getLinkStatus = () => status;
export function subscribeStatus(f: () => void) {
  statusListeners.add(f);
  return () => void statusListeners.delete(f);
}

/* ------------------------------------------------------------------ own freezes (both sides) */
/** Watches this page's own clock: a timer that fires seconds late means the page was frozen (in the
 *  background, screen off, device overloaded). Tells "my side stalled" apart from "the network did". */
function stallWatch() {
  const stalls: [number, number][] = [];
  let last = Date.now(),
    hiddenAt = 0;
  setInterval(() => {
    const now = Date.now();
    if (now - last > 1500) stalls.push([now, now - last]);
    last = now;
  }, 500);
  document.addEventListener('visibilitychange', () => {
    const now = Date.now();
    if (document.visibilityState === 'hidden') hiddenAt = now;
    else if (hiddenAt) {
      stalls.push([now, now - hiddenAt]);
      hiddenAt = 0;
    }
  });
  return () => {
    const now = Date.now();
    while (stalls.length && now - stalls[0][0] > 60000) stalls.shift();
    return Math.max(0, ...stalls.map((x) => x[1]), hiddenAt ? now - hiddenAt : 0);
  };
}
const ownStall = typeof document !== 'undefined' ? stallWatch() : () => 0;

/* ------------------------------------------------------------------ host (tablet) */
const ROOM_KEY = 'roulette.obs.room',
  ON_KEY = 'roulette.obs.on';
export function hostRoom(): string {
  try {
    let r = localStorage.getItem(ROOM_KEY);
    if (!r || !/^[a-z0-9]{6,32}$/.test(r)) {
      const a = new Uint8Array(12);
      crypto.getRandomValues(a);
      r = [...a].map((x) => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join('');
      localStorage.setItem(ROOM_KEY, r);
    }
    return r;
  } catch {
    return 'roulette00';
  }
}
/** a fresh room: old OBS links stop working */
export function newHostRoom() {
  try {
    localStorage.removeItem(ROOM_KEY);
  } catch {
    /* optional */
  }
  const on = hostEnabled();
  stopHost();
  const r = hostRoom();
  if (on) startHost();
  return r;
}
export function obsLink(room = hostRoom()) {
  return `${location.origin}${location.pathname}?obs=${room}`;
}
export function hostEnabled() {
  if (SOLO) return false;
  try {
    return localStorage.getItem(ON_KEY) === '1';
  } catch {
    return false;
  }
}
let beat: ReturnType<typeof setInterval> | null = null;
let peer: Peer | null = null,
  conns: DataConnection[] = [],
  heartbeat: ReturnType<typeof setInterval> | null = null,
  lastState: Snapshot | null = null,
  retry: ReturnType<typeof setTimeout> | null = null;
const heard = new Map<DataConnection, number>();
/* the internet relay: OBS falls back to it when the direct link can't be made */
let relay: Relay | null = null,
  relayJoining = false,
  relayHeard = 0;
const relayAlive = () => !!relay && Date.now() - relayHeard < 15000;
function countViewers() {
  const r = relayAlive();
  setStatus({ viewers: conns.length || (r ? 1 : 0), via: conns.length ? 'direct' : r ? 'relay' : undefined });
}
const epoch = Math.random().toString(36).slice(2, 10);
let seq = 0;
const stamp = <T extends Msg>(m: T): T => ({ ...m, e: epoch, q: ++seq });
const hello = () => stamp({ t: 'hello', ui: [...ui.entries()], s: lastState, now: Date.now() } as Msg);
/** every message goes on every live path: a stall or drop on one never shows in OBS */
function send(m: Msg) {
  const out = 'q' in m && m.q ? m : stamp(m);
  for (const c of conns) if (c.open) c.send(out);
  if (relayAlive()) relay!.send(out);
}
function onRelay(raw: unknown) {
  const m = raw as Msg;
  if (!m || typeof m !== 'object') return;
  const fresh = !relayAlive();
  relayHeard = Date.now();
  if (m.t === 'hi') relay?.send(hello());
  else if (m.t === 'ping') relay?.send({ t: 'pong', c: m.c, h: Date.now() } satisfies Msg);
  else if (m.t === 'diag') setStatus({ diag: { ...m.d, at: Date.now() } });
  if (fresh) countViewers();
}
export function publishState(s: Snapshot) {
  if (isViewer) return;
  lastState = s;
  send({ t: 'state', s, now: Date.now() });
}
export async function startHost() {
  if (isViewer || SOLO) return;
  try {
    localStorage.setItem(ON_KEY, '1');
  } catch {
    /* optional */
  }
  if (peer) return;
  setStatus({ state: 'connecting', viewers: 0, detail: undefined });
  const { Peer } = await import('peerjs');
  if (peer || !hostEnabled()) return;
  const p = new Peer(peerId(hostRoom()), { debug: 0 });
  peer = p;
  keepAwake(true);
  if (!relay && !relayJoining) {
    const room = hostRoom();
    relayJoining = true;
    void joinRelay(room, 'host', onRelay)
      .then((r) => {
        // OBS mode was switched off (or the room changed) while connecting
        if (!r) return;
        if (!peer || relay || hostRoom() !== room) r.close();
        else relay = r;
      })
      .catch(() => {})
      .finally(() => (relayJoining = false));
  }
  if (!heartbeat)
    heartbeat = setInterval(() => {
      const st = ownStall();
      if (st !== status.selfStall) setStatus({ selfStall: st });
      const now = Date.now();
      for (const c of [...conns])
        if (now - (heard.get(c) ?? now) > 15000) {
          c.close();
          conns = conns.filter((x) => x !== c);
          heard.delete(c);
        }
      countViewers();
      // a full picture now and then: anything a path lost is put right within seconds
      if (conns.length || relayAlive()) send(hello());
    }, 5000);
  p.on('open', () => setStatus({ state: 'ready' }));
  // "still here" on every path, every 1.5 s: OBS can tell a quiet game from a dead link
  if (!beat)
    beat = setInterval(() => {
      const m = { t: 'beat' } satisfies Msg;
      for (const c of conns) if (c.open) c.send(m);
      if (relayAlive()) relay!.send(m);
    }, 1500);
  p.on('connection', (c) => {
    c.on('open', () => {
      conns.push(c);
      countViewers();
      c.send(hello());
    });
    // clock sync: the mirror measures the round trip and sets its clock to the tablet's; the pings
    // double as a heartbeat (a mirror that went quiet is dropped)
    heard.set(c, Date.now());
    c.on('data', (raw) => {
      const m = raw as Msg;
      heard.set(c, Date.now());
      if (m?.t === 'ping') c.send({ t: 'pong', c: m.c, h: Date.now() } satisfies Msg);
      else if (m?.t === 'diag') setStatus({ diag: { ...m.d, at: Date.now() } });
    });
    const drop = () => {
      conns = conns.filter((x) => x !== c);
      heard.delete(c);
      countViewers();
    };
    c.on('close', drop);
    c.on('error', drop);
  });
  p.on('disconnected', () => {
    // lost the broker (network blip): existing OBS links keep working, new ones need it back
    if (peer === p && !p.destroyed) setTimeout(() => peer === p && !p.destroyed && p.reconnect(), 2000);
  });
  p.on('error', (e: Error & { type?: string }) => {
    if (peer !== p) return;
    // our id is still held by a previous page of this tablet (reload): try again shortly
    const again = e.type === 'unavailable-id' || e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error' || e.type === 'socket-closed';
    setStatus({ state: 'error', detail: e.type });
    if (again) {
      p.destroy();
      peer = null;
      conns = [];
      retry = setTimeout(() => void startHost(), 4000);
    }
  });
}
export function stopHost() {
  try {
    localStorage.setItem(ON_KEY, '0');
  } catch {
    /* optional */
  }
  if (retry) clearTimeout(retry);
  if (heartbeat) clearInterval(heartbeat);
  if (beat) clearInterval(beat);
  beat = null;
  heartbeat = null;
  keepAwake(false);
  peer?.destroy();
  peer = null;
  relay?.close();
  relay = null;
  relayHeard = 0;
  conns = [];
  heard.clear();
  setStatus({ state: 'off', viewers: 0, detail: undefined, via: undefined });
}
/* The tablet must not dim or sleep while it feeds the stream (Screen Wake Lock: iOS 16.4+, Chrome).
 * The lock is dropped by the system whenever the page is hidden, so it is taken again on return. */
let wake: { release: () => Promise<void> } | null = null,
  wantAwake = false;
function keepAwake(on: boolean) {
  wantAwake = on;
  if (!on) {
    void wake?.release().catch(() => {});
    wake = null;
    return;
  }
  const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
  if (!wake && nav.wakeLock && document.visibilityState === 'visible')
    nav.wakeLock
      .request('screen')
      .then((l) => {
        wake = l;
        (l as unknown as EventTarget).addEventListener?.('release', () => (wake = null));
      })
      .catch(() => {});
}
if (typeof document !== 'undefined' && !isViewer)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !hostEnabled()) return;
    if (wantAwake) keepAwake(true);
    // back from the background (iOS suspends the page): get the link up again right away, and
    // hand OBS the current picture at once
    relay?.kick();
    if (!peer || peer.destroyed) void startHost();
    else if (peer.disconnected) peer.reconnect();
    setTimeout(() => (conns.length || relayAlive()) && send(hello()), 800);
  });

if (typeof window !== 'undefined' && !isViewer)
  window.addEventListener('online', () => {
    relay?.kick();
    if (peer?.disconnected && !peer.destroyed) peer.reconnect();
  });

/* ------------------------------------------------------------------ viewer (OBS) */
/** true inside an OBS Browser Source (OBS injects window.obsstudio); false in a normal browser */
export const inObs = typeof window !== 'undefined' && 'obsstudio' in window;
let viewerLow = false;
/** the mirror measured too few frames: it switches to the light graphics for good */
export const viewerLowQuality = () => viewerLow;
export function setViewerLowQuality() {
  if (viewerLow) return;
  viewerLow = true;
  document.documentElement.dataset.quality = 'low';
  document.documentElement.dataset.lite = '1';
  // Without a graphics card every moving pixel is redrawn by the CPU. The endless decorative loops
  // (breathing heroes, glow pulses, drifting beams, spinning emblems) are what costs: freeze them
  // where they are. The game's own motion (draw, wheel, reveal, card flips) keeps playing.
  const freeze = () => {
    for (const a of document.getAnimations())
      if (a.playState === 'running' && a.effect?.getTiming().iterations === Infinity) a.pause();
  };
  freeze();
  setInterval(freeze, 400);
}
/** which GPU draws this page; "software" when the browser renders without the graphics card */
export function gpuInfo(): { name: string; software: boolean } {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = String((ext && gl?.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl?.getParameter(gl.RENDERER) || 'unknown');
    return { name, software: /swiftshader|llvmpipe|basic render|software|microsoft basic/i.test(name) };
  } catch {
    return { name: 'no WebGL', software: true };
  }
}
let viewerConn: DataConnection | null = null,
  viewerRelay: Relay | null = null,
  lastDiag: ViewerDiag | null = null;
/** OBS: tell the tablet how this page runs (frame rate, graphics card) */
let linkInfo: Pick<ViewerDiag, 'via' | 'rtt' | 'drops' | 'gap' | 'selfStall'> = {};
export function reportDiag(d: ViewerDiag) {
  lastDiag = d;
  const msg = { t: 'diag', d: { ...d, ...linkInfo } } satisfies Msg;
  if (viewerConn?.open) viewerConn.send(msg);
  else viewerRelay?.send(msg);
}
let clockOffset = 0,
  bestRtt = Infinity,
  rttAt = 0;
/** the tablet's wall clock, as seen from here (the two clocks may disagree by seconds); synced by
 *  ping/pong, keeping the sample with the shortest round trip (the most precise one) */
export const hostNow = () => Date.now() + clockOffset;
export async function startViewer(onState: (s: Snapshot) => void) {
  if (!viewerRoom) return;
  const room = viewerRoom;
  setStatus({ state: 'connecting' });
  // test switch: `&p2p=0` skips the direct link (checks the relay path on a network where both work)
  const noP2P = new URLSearchParams(location.search).get('p2p') === '0';
  // Both paths run at once and carry the same numbered messages: the first copy is applied, the
  // other dropped. A drop or stall on one path never shows; switching paths costs nothing.
  let epoch = '',
    lastQ = 0,
    synced = false,
    drops = 0;
  // silences: the tablet pings back on both paths every 2 s, so anything much longer is a stall
  let lastRx = 0;
  const gaps: [number, number][] = [];
  const heardNow = () => {
    const now = Date.now();
    if (lastRx && now - lastRx > 1500) gaps.push([now, now - lastRx]);
    lastRx = now;
  };
  const worstGap = () => {
    const now = Date.now();
    while (gaps.length && now - gaps[0][0] > 60000) gaps.shift();
    return Math.max(0, ...gaps.map((g) => g[1]), lastRx ? now - lastRx : 0);
  };
  const handle = (m: Msg) => {
    if (m && (m.t === 'pong' || m.t === 'beat' || m.t === 'state' || m.t === 'ui' || m.t === 'hello')) heardNow();
    if (m?.t === 'pong') {
      const now = Date.now(),
        rtt = now - m.c;
      // a better sample, or the old best is stale (clocks drift, networks change)
      if (rtt <= bestRtt || now - rttAt > 60000) {
        bestRtt = rtt;
        rttAt = now;
        clockOffset = m.h + rtt / 2 - now;
      }
      return;
    }
    if (m.t !== 'state' && m.t !== 'ui' && m.t !== 'hello') return;
    if (m.e && m.e !== epoch) {
      // the tablet reloaded: its numbering starts over
      epoch = m.e;
      lastQ = 0;
      synced = false;
    }
    if (typeof m.q === 'number') {
      if (m.q <= lastQ) return;
      // before the first full picture, deltas can't be applied safely
      if (!synced && m.t !== 'hello') return;
      lastQ = m.q;
    }
    // until the first pong: a rough offset from the message stamp
    if (bestRtt === Infinity && typeof m.now === 'number') clockOffset = m.now - Date.now();
    if (m.t === 'hello') {
      synced = true;
      // the periodic full picture: only touch what actually changed
      const next = new Map(m.ui);
      let changed = next.size !== ui.size;
      if (!changed) for (const [k, v] of next) if (JSON.stringify(ui.get(k)) !== JSON.stringify(v)) changed = true;
      if (changed) {
        ui.clear();
        for (const [k, v] of next) ui.set(k, v);
        notifyUi();
      }
      if (m.s) onState(m.s);
    } else if (m.t === 'state') onState(m.s);
    else {
      ui.set(m.k, m.v);
      notifyUi();
    }
  };
  const direct = () => !!viewerConn?.open;

  /* ---- the relay: always on, alongside the direct link */
  let relay: Relay | null = null,
    relayRx = 0,
    relayHello = false,
    knocking = 0;
  const relayLive = () => relayHello && Date.now() - relayRx < 7000;
  let wasReady = false;
  const update = () => {
    const d = direct(),
      r = relayLive(),
      ready = (d || r) && synced;
    if (wasReady && !ready) drops++;
    wasReady = ready;
    setStatus(
      ready
        ? { state: 'ready', viewers: 1, via: d ? 'direct' : 'relay', hint: undefined }
        : { state: 'connecting', viewers: 0, via: undefined, hint: knocking >= 4 ? 'no-tablet' : undefined },
    );
    linkInfo = {
      via: d && r ? 'both' : d ? 'direct' : r ? 'relay' : undefined,
      rtt: Number.isFinite(bestRtt) ? Math.round(bestRtt) : undefined,
      drops,
      gap: synced ? worstGap() : undefined,
      selfStall: ownStall(),
    };
  };
  void joinRelay(room, 'viewer', (raw) => {
    const m = raw as Msg;
    if (!m || typeof m !== 'object') return;
    relayRx = Date.now();
    if (m.t === 'hello') relayHello = true;
    handle(m);
    if (m.t === 'hello' || m.t === 'pong') update();
  })
    .then((r) => (relay = viewerRelay = r))
    .catch(() => {});
  window.addEventListener('online', () => relay?.kick());
  setInterval(() => {
    if (!relay) return;
    if (!relayLive()) {
      relayHello = false;
      relay.send({ t: 'hi' } satisfies Msg);
      if (!direct()) knocking++;
      if (lastDiag) relay.send({ t: 'diag', d: { ...lastDiag, ...linkInfo } } satisfies Msg);
    } else knocking = 0;
    relay.send({ t: 'ping', c: Date.now() } satisfies Msg);
    update();
  }, 2000);

  /* ---- self-heal: a page that had the game and then lost it for a minute reloads itself (a
   * browser's network stack can wedge after sleep / network changes; a fresh page always recovers).
   * At most once every 3 minutes, so a tablet that is simply off does not cause a reload loop. */
  let liveOnce = false,
    downSince = 0;
  setInterval(() => {
    if (status.state === 'ready') {
      liveOnce = true;
      downSince = 0;
      return;
    }
    if (!liveOnce) return;
    downSince ||= Date.now();
    if (Date.now() - downSince < 60000) return;
    const KEY = 'roulette.obs.healAt',
      last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < 180000) return;
    sessionStorage.setItem(KEY, String(Date.now()));
    location.reload();
  }, 5000);

  /* ---- the direct link */
  const { Peer } = await import('peerjs');
  let p: Peer | null = null;
  const connect = () => {
    if (noP2P || !p || p.destroyed || p.disconnected) return;
    // plain JSON over the data channel: far cheaper to pack/unpack than PeerJS's default binary
    // encoding for the game state, which is sent on every change
    const c = p.connect(peerId(room), { reliable: true, serialization: 'json' });
    let alive = false;
    const timer = setTimeout(() => {
      if (!alive) {
        c.close();
        connect();
      }
    }, 10000);
    let pinger: ReturnType<typeof setInterval> | null = null,
      lastRx = Date.now();
    c.on('open', () => {
      alive = true;
      clearTimeout(timer);
      viewerConn = c;
      knocking = 0;
      if (lastDiag) c.send({ t: 'diag', d: { ...lastDiag, ...linkInfo } } satisfies Msg);
      update();
      const ping = () => c.open && c.send({ t: 'ping', c: Date.now() } satisfies Msg);
      // a quick burst for a precise start, then a keep-alive that also detects a dead link: a
      // connection can die without any 'close' (tablet asleep, Wi-Fi switch)
      [0, 150, 300, 450, 600].forEach((d) => setTimeout(ping, d));
      lastRx = Date.now();
      pinger = setInterval(() => {
        if (Date.now() - lastRx > 6500) {
          c.close();
          lost();
          return;
        }
        ping();
      }, 2000);
    });
    c.on('data', (raw) => {
      // test hook: simulate a link that died without a 'close'
      if (import.meta.env.DEV && (window as unknown as { __obsDeaf?: boolean }).__obsDeaf) return;
      lastRx = Date.now();
      const m = raw as Msg;
      handle(m);
      if (m?.t === 'hello') update();
    });
    const lost = () => {
      clearTimeout(timer);
      if (pinger) clearInterval(pinger);
      if (!alive) return;
      alive = false;
      if (viewerConn === c) viewerConn = null;
      update();
      setTimeout(connect, 1500);
    };
    c.on('close', lost);
    c.on('error', lost);
  };
  const boot = () => {
    if (noP2P) return;
    p = new Peer({ debug: 0 });
    p.on('open', connect);
    // the tablet is not there yet (app closed, OBS mode off): keep knocking
    p.on('error', (e: Error & { type?: string }) => {
      if (e.type === 'peer-unavailable') {
        update();
        setTimeout(connect, 2500);
      } else {
        update();
        p?.destroy();
        setTimeout(boot, 3000);
      }
    });
    p.on('disconnected', () => p && !p.destroyed && setTimeout(() => p?.reconnect(), 2000));
  };
  boot();
}
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __obs: () => LinkStatus }).__obs = () => status;
