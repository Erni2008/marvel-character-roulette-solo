import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { useReducedMotion } from 'motion/react';
import {
  advanceRound,
  drawFromDeck,
  postponeRound,
  resumeHeld,
  createSession,
  emptyStatistics,
  parseCharacters,
  builtInCharacters,
  recordStatistics,
  roundKey,
  settleRound,
} from '../domain/game';
import type {
  Character,
  GameSession,
  Outcome,
  Screen,
  SelectionMethod,
  Statistics,
} from '../domain/game';
import { defaults, loadSettings, SETTINGS_KEY, validateSettings } from '../domain/settings';
import { SOLO } from './solo';
import { hostEnabled, isViewer, publishState, startHost, startViewer, viewerLowQuality } from './obs';
import { syncChat } from './chat';
import { secretHeroes, syncSecret } from './secret';
import { useShared } from './useShared';
import { hideHeroes } from '../domain/mystery';
import { getRevealBg, setRevealBg } from '../components/RevealFx';
import { getCrystalSound, setCrystalSound } from '../fx/sound';
import type { CrystalSoundId } from '../fx/sound';
import type { Settings } from '../domain/settings';
/** set when the settings were opened over a running hero clock: the Guess screen restarts it */
let resumeClock = false;
export function takeResumeClock() {
  const r = resumeClock;
  resumeClock = false;
  return r;
}
const SESSION_KEY = 'roulette.session.v3',
  STATS_KEY = 'roulette.stats.v3';
function recoverSession(): GameSession | null {
  try {
    // localStorage survives closing/reopening the app (and updates); older builds kept it per tab
    const raw = localStorage.getItem(SESSION_KEY) ?? sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as GameSession;
    if (
      typeof s.sessionId !== 'string' ||
      !Number.isInteger(s.round) ||
      s.round < 1 ||
      // any sane length/round count: the options in settings change over time, saved games must survive that
      !Number.isFinite(s.duration) || s.duration <= 0 || s.duration > 86400 ||
      !Number.isInteger(s.rounds) || s.rounds < 0 || s.rounds > 1000 ||
      !Number.isFinite(s.remaining) ||
      !Array.isArray(s.records) ||
      !Number.isFinite(s.elapsed) ||
      s.elapsed < 0 ||
      !['selecting', 'revealed', 'guessing', 'settled', 'finished'].includes(s.phase) ||
      !['card', 'roulette'].includes(s.method)
    )
      return null;
    if (s.held !== undefined && !(Array.isArray(s.held) && s.held.every((h) => h && h.character && typeof h.character.id === 'string' && Number.isFinite(h.elapsed)))) delete s.held;
    if (s.later !== undefined && !(Array.isArray(s.later) && s.later.every((l) => l && typeof l.id === 'string' && Number.isFinite(l.due)))) delete s.later;
    if (s.runningAt != null && !(Number.isFinite(s.runningAt) && s.runningAt > 0 && s.runningAt <= Date.now() + 60_000)) s.runningAt = null;
    if (s.used !== undefined && !(Array.isArray(s.used) && s.used.every((x) => typeof x === 'string'))) delete s.used;
    if (s.character) {
      parseCharacters([{ ...s.character, enabled: true }]);
      if (/^CHAMPION[ _]\d+$/.test(s.character.name)) {
        const index = Number(s.character.id.match(/(\d+)$/)?.[1] ?? 1) - 1;
        s.character =
          builtInCharacters[
            ((index % builtInCharacters.length) + builtInCharacters.length) %
              builtInCharacters.length
          ];
      }
    }
    return s;
  } catch {
    return null;
  }
}
function recoverStats(): Statistics {
  try {
    const raw = JSON.parse(localStorage.getItem(STATS_KEY) ?? 'null');
    if (!raw) return emptyStatistics;
    const s = { ...emptyStatistics };
    for (const k of Object.keys(s) as (keyof Statistics)[])
      if (typeof raw[k] === 'number' && Number.isFinite(raw[k]))
        s[k] = Math.max(0, Math.floor(raw[k]));
    return s;
  } catch {
    return emptyStatistics;
  }
}
function readScreen(session: GameSession | null): Screen {
  const key = location.hash.replace('#/', ''),
    aliases: Record<string, Screen> = {
      menu: 'home',
      setup: 'modes',
      roulette: 'draw',
      challenge: 'guess',
      result: 'summary',
    };
  // Reopened app (no hash): go straight back into a round that is still running.
  if (!key && session && session.phase !== 'finished') return ['selecting', 'revealed'].includes(session.phase) ? 'draw' : 'guess';
  const candidate = aliases[key] ?? key;
  const valid = ['home', 'modes', 'draw', 'guess', 'settings', 'stats', 'summary', 'gallery', 'custom', 'crystals'];
  if (!valid.includes(candidate)) return 'home';
  if (['guess', 'summary'].includes(candidate) && !session?.character) return 'home';
  if (candidate === 'draw' && !session) return 'modes';
  if (candidate === 'draw' && session?.phase === 'finished') return 'summary';
  if (candidate === 'draw' && session && ['guessing', 'settled'].includes(session.phase))
    return 'guess';
  if (candidate === 'guess' && session && ['selecting', 'revealed'].includes(session.phase))
    return 'draw';
  return candidate as Screen;
}
// Removing heroes from the deck was dropped: forget the old list so everyone removed earlier comes back.
try {
  localStorage.removeItem('character-roulette.removed.v1');
} catch {
  /* optional */
}
export type Modal = 'install' | 'help' | 'leave' | 'reset' | 'camera' | null;
interface Store {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  importSettings: (data: unknown) => void;
  session: GameSession | null;
  statistics: Statistics;
  characters: Character[];
  catalogReady: boolean;
  finish: (remaining?: number) => void;
  screen: Screen;
  navigate: (s: Screen) => void;
  back: () => void;
  openSettings: () => void;
  start: (m: SelectionMethod) => void;
  /** Change card/wheel right on the draw screen: the draw restarts with the new method. */
  switchMethod: (m: SelectionMethod) => void;
  prepare: () => Character;
  reveal: () => void;
  enterGuess: () => void;
  settle: (outcome: Outcome, remaining: number, key?: string) => boolean;
  /** "Later": put the current hero on hold (time kept) and draw another one now. */
  postpone: (elapsed: number) => void;
  /** resume a hero on hold right away; the current one takes its place on hold */
  resumeHeld: (id: string, elapsed: number) => void;
  advance: (outcome?: Outcome, remaining?: number) => void;
  saveElapsed: (value: number, key?: string, running?: boolean) => void;
  resetStatistics: () => void;
  modal: Modal;
  setModal: (m: Modal) => void;
  toast: string | null;
  setToast: (s: string | null) => void;
  motion: boolean;
  active: boolean;
  t: (en: string, ru: string) => string;
}
const Context = createContext<Store | null>(null);
export function StoreProvider({ children }: { children: ReactNode }) {
  const [loaded] = useState(() => loadSettings()),
    [settings, setSettings] = useState(loaded.settings),
    [session, setSession] = useState(() => (isViewer ? null : recoverSession())),
    [statistics, setStatistics] = useState(recoverStats),
    [characters, setCharacters] = useState<Character[]>(builtInCharacters),
    [catalogReady, setCatalogReady] = useState(false),
    [screen, setScreen] = useState<Screen>(() => (isViewer ? 'home' : readScreen(recoverSession()))),
    [settingsReturn, setSettingsReturn] = useState<Screen>('home'),
    [modal, setModal] = useState<Modal>(null),
    [toast, setToast] = useState<string | null>(loaded.error),
    [active, setActive] = useState(!document.hidden)
  const sessionRef = useRef(session),
    statsRef = useRef(statistics),
    settingsRef = useRef(settings);
  sessionRef.current = session;
  statsRef.current = statistics;
  settingsRef.current = settings;
  const reduced = useReducedMotion(),
    motion = !reduced && !settings.reducedMotion && settings.intensity > 0;
  const t = useCallback(
    (en: string, ru: string) => (settings.language === 'ru' ? ru : en),
    [settings.language],
  );
  const commit = useCallback((next: GameSession | null) => {
    sessionRef.current = next;
    setSession(next);
    if (isViewer) return; // the OBS mirror never touches the tablet's saved game
    try {
      if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
      else localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      /* Storage is optional. */
    }
  }, []);
  // Tell the updater which screen is showing (it waits while something is in progress).
  useEffect(() => {
    document.documentElement.dataset.screen = screen;
    window.dispatchEvent(new Event('roulette:screen'));
  }, [screen]);
  const navigate = useCallback((next: Screen) => {
    setScreen(next);
    history.pushState(null, '', `#/${next}`);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);
  useEffect(() => {
    const pop = () => {
      window.dispatchEvent(new Event('roulette:pause'));
      setScreen(readScreen(sessionRef.current));
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    fetch(import.meta.env.BASE_URL + 'characters/manifest.json', { signal: abort.signal })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((data) => {
        setCharacters(parseCharacters(data));
        setCatalogReady(true);
      })
      .catch((e) => {
        if (e.name !== 'AbortError') {
          setCatalogReady(true);
          setToast(
            t(
              'The local character catalog is unavailable. The bundled text catalog is ready.',
              'Локальный каталог недоступен. Используется встроенный текстовый каталог.',
            ),
          );
        }
      });
    return () => abort.abort();
  }, [t]);
  useEffect(() => {
    try {
      if (!isViewer) localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      setToast(
        t(
          'Preferences cannot be saved in this browser.',
          'В этом браузере настройки не сохраняются.',
        ),
      );
    }
    document.documentElement.lang = settings.language;
    document.documentElement.dataset.motion = String(motion);
    const lowPower =
      navigator.hardwareConcurrency <= 4 ||
      ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
    document.documentElement.dataset.quality = viewerLowQuality()
      ? 'low'
      : settings.quality === 'auto' ? (lowPower || reduced ? 'low' : 'high') : settings.quality;
    document.documentElement.dataset.contrast = String(settings.highContrast);
    document.documentElement.style.setProperty(
      '--ui-text-scale',
      String(settings.scale * (settings.largerText ? 1.12 : 1)),
    );
  }, [settings, motion, reduced, t]);
  useEffect(() => {
    const change = () => setActive(!document.hidden);
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 5500);
    return () => clearTimeout(id);
  }, [toast]);
  // ---- OBS mode. Tablet: stream the state to the OBS mirror. Mirror: follow it, never act.
  useEffect(() => {
    if (!isViewer && hostEnabled()) void startHost();
  }, []);
  // chat guesses + secret cards: the tablet opens/closes the chat's round and arms secret cards
  useEffect(() => {
    if (isViewer) return;
    syncSecret(session);
    syncChat(session, screen);
  }, [session, screen]);
  // OBS mirror: secret heroes (chat guesses on, or hidden by the host) are drawn as mystery cards
  // until shown. Set while rendering, so no frame ever shows the real hero.
  const [chatOn] = useShared('chat.on', false),
    [hideIds] = useShared<string[]>('hide.ids', []),
    [hideOpen] = useShared<string[]>('hide.open', []),
    [hideNext] = useShared('hide.next', false);
  const shownSession = useMemo(() => {
    if (!isViewer && !SOLO) return session;
    hideHeroes(secretHeroes(session, chatOn));
    // a new object: screens re-render and pick up the mask change
    return session ? { ...session } : session;
  }, [session, chatOn, hideIds, hideOpen, hideNext]);
  useEffect(() => {
    if (isViewer) return;
    const id = setTimeout(
      () => publishState({ screen, session, settings, modal, statistics, revealBg: getRevealBg(), crystalSound: getCrystalSound() }),
      15,
    );
    return () => clearTimeout(id);
  }, [screen, session, settings, modal, statistics]);
  useEffect(() => {
    if (!isViewer) return;
    const last: Record<string, string> = {};
    // compile the crystal reveal's shaders while OBS shows the stand-by screen: no hitch on the first crystal
    void import('../components/revealGL').then((m) => m.warmupRevealGL(['crystals/basic.webp', 'crystals/titan.webp'].map((x) => import.meta.env.BASE_URL + x)));
    void startViewer((snap) => {
      try {
        if (snap.revealBg) setRevealBg(snap.revealBg as Parameters<typeof setRevealBg>[0]);
        if (snap.crystalSound) setCrystalSound(snap.crystalSound as CrystalSoundId);
      } catch {
        /* optional */
      }
      // apply only what changed: every new object re-renders the whole mirror and re-applies the
      // page styles, which shows up as a stutter in OBS
      const same = (k: string, v: unknown) => {
        const j = JSON.stringify(v);
        if (last[k] === j) return true;
        last[k] = j;
        return false;
      };
      if (!same('session', snap.session)) {
        sessionRef.current = snap.session;
        setSession(snap.session);
        // decode the hero's art now, so the card face is ready when it flips
        const img = snap.session?.character?.imagePath;
        if (img) {
          const im = new Image();
          im.src = import.meta.env.BASE_URL + img.replace(/^\//, '');
          void im.decode().catch(() => {});
        }
      }
      if (!same('settings', snap.settings)) setSettings(snap.settings);
      if (!same('stats', snap.statistics)) setStatistics(snap.statistics);
      setModal(snap.modal);
      setScreen(snap.screen);
    });
  }, []);
  const update = useCallback(
    (patch: Partial<Settings>) => setSettings((s) => validateSettings({ ...s, ...patch })),
    [],
  );
  const importSettings = useCallback(
    (raw: unknown) => {
      setSettings(validateSettings(raw));
      setToast(t('Preferences imported.', 'Настройки импортированы.'));
    },
    [t],
  );
  const openSettings = useCallback(() => {
    if (screen === 'settings') return;
    // the hero's clock stops while the host is in the settings and picks up again on the way back
    resumeClock = screen === 'guess' && !!sessionRef.current?.runningAt && sessionRef.current.phase === 'guessing';
    window.dispatchEvent(new Event('roulette:pause'));
    setSettingsReturn(screen);
    navigate('settings');
  }, [screen, navigate]);
  const back = useCallback(() => {
    if (modal) {
      setModal(null);
      return;
    }
    if (screen === 'settings') {
      if (settingsReturn !== 'guess') resumeClock = false;
      navigate(settingsReturn);
      return;
    }
    if (screen === 'stats' || screen === 'modes' || screen === 'summary' || screen === 'gallery' || screen === 'custom' || screen === 'crystals') {
      navigate('home');
      return;
    }
    if (screen !== 'home') {
      window.dispatchEvent(new Event('roulette:pause'));
      setModal('leave');
    }
  }, [modal, screen, settingsReturn, navigate]);
  const start = useCallback(
    (method: SelectionMethod) => {
      update({ method });
      commit(createSession(method, settingsRef.current.rounds, settingsRef.current.duration));
      navigate('draw');
    },
    [commit, navigate, update],
  );
  const switchMethod = useCallback(
    (method: SelectionMethod) => {
      const s = sessionRef.current;
      if (!s || s.method === method) return;
      update({ method });
      commit({ ...s, method, character: null, phase: 'selecting' });
    },
    [commit, update],
  );
  const pool = characters;
  const prepare = useCallback(() => {
    const s = sessionRef.current;
    if (!s) throw Error('Start a session first.');
    if (s.character) return s.character;
    const draw = drawFromDeck(pool, s.used ?? s.records.map((r) => r.character.id));
    const character = draw.character;
    if (draw.reshuffled && s.round > 1)
      setToast(t('All heroes have been shown — the deck is full again!', 'Все герои уже были — колода снова полная!'));
    if (character.imagePath) {
      // fully decode the hero art now (off the main thread), so the card shows instantly later
      const im = new Image();
      im.src = import.meta.env.BASE_URL + character.imagePath.replace(/^\//, '');
      void im.decode().catch(() => {});
    }
    commit({ ...s, character, used: draw.used, phase: 'selecting' });
    return character;
  }, [pool, commit, t]);
  const reveal = useCallback(() => {
    const s = sessionRef.current;
    if (s?.character && s.phase === 'selecting') commit({ ...s, phase: 'revealed' });
  }, [commit]);
  const enterGuess = useCallback(() => {
    const s = sessionRef.current;
    if (!s?.character) return;
    if (s.phase === 'revealed') commit({ ...s, phase: 'guessing', elapsed: 0 });
    navigate('guess');
  }, [commit, navigate]);
  const settle = useCallback(
    (outcome: Outcome, remaining: number, key?: string) => {
      const s = sessionRef.current;
      if (!s) return false;
      const next = settleRound(s, key ?? roundKey(s), outcome, remaining);
      if (next === s) return false;
      const stats = recordStatistics(statsRef.current, next.records.at(-1)!);
      statsRef.current = stats;
      setStatistics(stats);
      try {
        localStorage.setItem(STATS_KEY, JSON.stringify(stats));
      } catch {
        /* Current session remains functional. */
      }
      commit(next);
      return true;
    },
    [commit],
  );
  const advance = useCallback(
    (outcome: Outcome = 'passed', remaining = 0) => {
      let s = sessionRef.current;
      if (!s || !['guessing', 'settled'].includes(s.phase)) return;
      if (s.phase === 'guessing') settle(outcome, remaining, roundKey(s));
      s = sessionRef.current!;
      const next = advanceRound(s, settingsRef.current.duration);
      commit(next);
      navigate(next.phase === 'finished' ? 'summary' : 'draw');
    },
    [commit, navigate, settle],
  );
  const postpone = useCallback(
    (elapsed: number) => {
      const s = sessionRef.current;
      if (!s || s.phase !== 'guessing' || !s.character) return;
      const next = postponeRound(s, settingsRef.current.duration, elapsed);
      if (next === s) return;
      commit(next);
      navigate('draw');
    },
    [commit, navigate],
  );
  const resumeHeldHero = useCallback(
    (id: string, elapsed: number) => {
      const s = sessionRef.current;
      if (!s) return;
      const next = resumeHeld(s, id, elapsed, settingsRef.current.duration);
      if (next === s) return;
      commit(next);
      navigate(next.phase === 'finished' ? 'summary' : 'guess');
    },
    [commit, navigate],
  );
  /** End the endless session and show the results. */
  const finish = useCallback(
    (remaining?: number) => {
      let s = sessionRef.current;
      if (!s) return navigate('home');
      if (s.phase === 'guessing')
        settle('passed', remaining ?? Math.max(0, s.duration - Math.floor(s.elapsed / 1000)), roundKey(s));
      s = sessionRef.current!;
      commit({ ...s, phase: 'finished' });
      navigate('summary');
    },
    [commit, navigate, settle],
  );
  const saveElapsed = useCallback(
    (elapsed: number, key?: string, running = false) => {
      const s = sessionRef.current;
      if (s?.phase === 'guessing' && (!key || roundKey(s) === key)) commit({ ...s, elapsed, runningAt: running ? Date.now() : null });
    },
    [commit],
  );
  const resetStatistics = useCallback(() => {
    statsRef.current = emptyStatistics;
    setStatistics(emptyStatistics);
    try {
      localStorage.removeItem(STATS_KEY);
    } catch {
      /* optional */
    }
  }, []);
  const value = useMemo<Store>(
    () => (isViewer ? { ...mirrorActions, settings, session: shownSession, statistics, characters: pool, catalogReady, screen, modal, toast: null, setToast, motion, active: true, t, prepare: () => sessionRef.current?.character ?? pool[0] } : {
      settings,
      update,
      importSettings,
      // one-screen edition: this screen is the stream, so secret heroes are masked here too
      session: SOLO ? shownSession : session,
      statistics,
      characters: pool,
      catalogReady,
      finish,
      screen,
      navigate,
      back,
      openSettings,
      start,
      switchMethod,
      prepare,
      reveal,
      enterGuess,
      settle,
      postpone,
      resumeHeld: resumeHeldHero,
      advance,
      saveElapsed,
      resetStatistics,
      modal,
      setModal,
      toast,
      setToast,
      motion,
      active,
      t,
    }) as Store,
    [
      settings,
      update,
      importSettings,
      session,
      shownSession,
      statistics,
      pool,
      catalogReady,
      finish,
      screen,
      navigate,
      back,
      openSettings,
      start,
      switchMethod,
      prepare,
      reveal,
      enterGuess,
      settle,
      postpone,
      resumeHeldHero,
      advance,
      saveElapsed,
      resetStatistics,
      modal,
      toast,
      motion,
      active,
      t,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
const noop = () => {};
/** in the OBS mirror every action is the tablet's to take: these do nothing */
const mirrorActions = {
  update: noop,
  importSettings: noop,
  finish: noop,
  navigate: noop,
  back: noop,
  openSettings: noop,
  start: noop,
  switchMethod: noop,
  reveal: noop,
  enterGuess: noop,
  settle: () => false,
  postpone: noop,
  resumeHeld: noop,
  advance: noop,
  saveElapsed: noop,
  resetStatistics: noop,
  setModal: noop,
};
export function useGame() {
  const s = useContext(Context);
  if (!s) throw Error('Game context is unavailable.');
  return s;
}
export { defaults };
