import type { Character } from './game';
import { championById, championFullImage, championImage, championIndex, champions } from './mcoc/champions';
import type { Champion } from './mcoc/champions';

/** One line on a user-made wheel. */
export interface CustomEntry {
  id: string;
  text: string;
  /**
   * MCoC champion picked for this entry. A champion id = chosen (automatically or by hand);
   * null = the user removed the image, keep it a plain text entry; absent = decide from the text
   * (exact names / aliases only, so ordinary words never pick up a portrait by accident).
   */
  champion?: string | null;
}

export interface CustomWheelState {
  title: string;
  entries: CustomEntry[];
  removeWinner: boolean;
}

export const CUSTOM_WHEEL_KEY = 'character-roulette:custom-wheel:v1';
export const MAX_ENTRY_LENGTH = 60;
export const MAX_ENTRIES = 100;
export const MIN_SPIN_ENTRIES = 2;

let counter = 0;
export function newEntryId(): string {
  counter += 1;
  return `e${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function cleanEntryText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_ENTRY_LENGTH);
}

/** Split pasted text into entries: one per line (commas and semicolons also separate). */
export function parseBulk(text: string): string[] {
  return text
    .split(/[\n\r;,]+/)
    .map(cleanEntryText)
    .filter(Boolean);
}

/** text → champion, so re-renders (the spin, every list row) don't rerun the fuzzy search */
const byText = new Map<string, Champion | undefined>();
/** The MCoC champion an entry shows, if any. */
export function entryChampion(entry: CustomEntry): Champion | undefined {
  if (entry.champion === null) return undefined;
  if (entry.champion) return championById.get(entry.champion);
  if (byText.has(entry.text)) return byText.get(entry.text);
  // only an exact, unambiguous name counts here — a dictionary lookup, not the fuzzy search
  const hit = championIndex().exact(entry.text);
  if (byText.size > 500) byText.clear();
  byText.set(entry.text, hit);
  return hit;
}

/**
 * A wheel slot. The only pictures here are the open-source MCoC portraits (MCOCHUB) — never the
 * photos of the game's own cards; a name MCOCHUB does not have stays plain text.
 */
export function entryToCharacter(entry: CustomEntry): Character {
  const champ = entryChampion(entry);
  return {
    id: `custom-${entry.id}`,
    name: entry.text,
    nameRu: entry.text,
    imagePath: champ ? championImage(champ) : '',
    enabled: true,
  };
}

/** Large art for the winner card, from the same source. */
export function entryWinnerImage(entry: CustomEntry): { src: string; fallback: string } | undefined {
  const champ = entryChampion(entry);
  return champ ? { src: championFullImage(champ), fallback: championImage(champ) } : undefined;
}

/** Champions whose Russian name was corrected: lists saved with the old spelling get the new one. */
const RENAMED: Record<string, string> = { 'Фила-Велл': 'Фела-Велл' };
const currentName = (text: string) => RENAMED[text] ?? text;

export function defaultCustomWheel(language: 'en' | 'ru'): CustomWheelState {
  const words =
    language === 'ru'
      ? ['Пицца', 'Суши', 'Бургер', 'Шаурма', 'Паста', 'Салат']
      : ['Pizza', 'Sushi', 'Burger', 'Tacos', 'Pasta', 'Salad'];
  return { title: '', entries: words.map((text) => ({ id: newEntryId(), text })), removeWinner: false };
}

function parseEntries(data: unknown): CustomEntry[] {
  return Array.isArray(data)
    ? data
        .filter((e): e is CustomEntry => !!e && typeof e.id === 'string' && typeof e.text === 'string')
        .map((e) => {
          const out: CustomEntry = { id: e.id, text: currentName(cleanEntryText(e.text)) };
          if (e.champion === null || (typeof e.champion === 'string' && championById.has(e.champion))) out.champion = e.champion;
          return out;
        })
        .filter((e) => e.text)
        .slice(0, MAX_ENTRIES)
    : [];
}

/** Saved data → a clean wheel: broken entries and unknown champions are dropped, limits applied. */
function parseWheel(data: Partial<CustomWheelState>): CustomWheelState {
  return {
    title: typeof data.title === 'string' ? data.title.slice(0, MAX_ENTRY_LENGTH) : '',
    entries: parseEntries(data.entries),
    removeWinner: data.removeWinner === true,
  };
}

/** The single wheel saved before there could be several. */
export function loadCustomWheel(storage: Pick<Storage, 'getItem'> | undefined, language: 'en' | 'ru'): CustomWheelState {
  try {
    const raw = storage?.getItem(CUSTOM_WHEEL_KEY);
    return raw ? parseWheel(JSON.parse(raw) as Partial<CustomWheelState>) : defaultCustomWheel(language);
  } catch {
    return defaultCustomWheel(language);
  }
}

/* ------------------------------------------------------------------ several wheels */
export interface CustomWheelTab extends CustomWheelState {
  id: string;
}
export interface CustomWheels {
  /** the wheel on screen */
  active: string;
  /** wheels switched off in "add to" (the wheel on screen always gets the entry) */
  skip: string[];
  wheels: CustomWheelTab[];
}

export const CUSTOM_WHEELS_KEY = 'character-roulette:custom-wheels:v2';
export const MAX_WHEELS = 8;

export function newWheel(): CustomWheelTab {
  return { id: newEntryId(), title: '', entries: [], removeWinner: false };
}

/** Every saved wheel; the old single wheel becomes the first one. */
export function loadCustomWheels(storage: Pick<Storage, 'getItem'> | undefined, language: 'en' | 'ru'): CustomWheels {
  try {
    const raw = storage?.getItem(CUSTOM_WHEELS_KEY);
    if (raw) {
      const data = JSON.parse(raw) as Partial<CustomWheels>;
      const wheels = (Array.isArray(data.wheels) ? data.wheels : [])
        .filter((w): w is CustomWheelTab => !!w && typeof w.id === 'string')
        .map((w) => ({ id: w.id, ...parseWheel(w) }));
      if (wheels.length) {
        const known = (id: unknown): id is string => wheels.some((w) => w.id === id);
        return {
          active: known(data.active) ? data.active : wheels[0].id,
          skip: Array.isArray(data.skip) ? data.skip.filter(known) : [],
          wheels,
        };
      }
    }
  } catch {
    // corrupt data: fall back to the old single wheel / the default one
  }
  const first = { id: newEntryId(), ...loadCustomWheel(storage, language) };
  return { active: first.id, skip: [], wheels: [first] };
}

export function saveCustomWheels(storage: Pick<Storage, 'setItem'> | undefined, state: CustomWheels): void {
  try {
    storage?.setItem(CUSTOM_WHEELS_KEY, JSON.stringify(state));
  } catch {
    // Private mode / full storage: the wheels still work for this session.
  }
}

/** How a wheel's last spin ended. winnerIndex is -1 once the list has changed since. */
export interface WheelResult {
  winner: CustomEntry;
  rest: number;
  winnerIndex: number;
}
export const CUSTOM_RESULTS_KEY = 'character-roulette:custom-results:v1';

/** Saved results of the wheels that still exist; a slice is lit only if the winner still stands on it. */
export function loadWheelResults(storage: Pick<Storage, 'getItem'> | undefined, wheels: readonly CustomWheelTab[]): Record<string, WheelResult> {
  const out: Record<string, WheelResult> = {};
  try {
    const data = JSON.parse(storage?.getItem(CUSTOM_RESULTS_KEY) ?? '{}') as Record<string, Partial<WheelResult> | undefined> | null;
    for (const w of wheels) {
      const r = data?.[w.id];
      if (!r?.winner || typeof r.winner.id !== 'string' || typeof r.winner.text !== 'string') continue;
      const i = r.winnerIndex ?? -1;
      out[w.id] = {
        winner: { ...r.winner, text: currentName(r.winner.text) },
        rest: Number.isFinite(r.rest) ? r.rest! : 0,
        winnerIndex: w.entries[i]?.id === r.winner.id ? i : -1,
      };
    }
  } catch {
    // corrupt data: the wheels simply start without results
  }
  return out;
}

export function saveWheelResults(storage: Pick<Storage, 'setItem'> | undefined, results: Record<string, WheelResult>): void {
  try {
    storage?.setItem(CUSTOM_RESULTS_KEY, JSON.stringify(results));
  } catch {
    // Private mode / full storage: results last for this session only.
  }
}

/* ------------------------------------------------------------------ copy and paste */
export const CUSTOM_COPY_KEY = 'character-roulette:custom-copy:v1';

/** The copied entries, kept across visits. */
export function loadCopiedEntries(storage: Pick<Storage, 'getItem'> | undefined): CustomEntry[] {
  try {
    return parseEntries(JSON.parse(storage?.getItem(CUSTOM_COPY_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveCopiedEntries(storage: Pick<Storage, 'setItem'> | undefined, entries: readonly CustomEntry[]): void {
  try {
    storage?.setItem(CUSTOM_COPY_KEY, JSON.stringify(entries));
  } catch {
    // Private mode / full storage: the copy lasts until the screen is closed.
  }
}

/** Append copied entries to one wheel, as many as fit; its own entries stay. */
export function pasteEntries(state: CustomWheels, id: string, copied: readonly CustomEntry[]): CustomWheels {
  return {
    ...state,
    wheels: state.wheels.map((w) =>
      w.id === id ? { ...w, entries: [...w.entries, ...copied.slice(0, MAX_ENTRIES - w.entries.length).map((e) => ({ ...e, id: newEntryId() }))] } : w,
    ),
  };
}

/** The wheels a new entry goes to: the one on screen plus every other one not switched off. */
export function targetWheels(state: CustomWheels): CustomWheelTab[] {
  return state.wheels.filter((w) => w.id === state.active || !state.skip.includes(w.id));
}

/** Append the entries to each target wheel that has room; every copy gets its own id. */
export function addToWheels(state: CustomWheels, add: readonly CustomEntry[]): CustomWheels {
  const targets = new Set(targetWheels(state).map((w) => w.id));
  return {
    ...state,
    wheels: state.wheels.map((w) =>
      targets.has(w.id) && w.entries.length < MAX_ENTRIES
        ? { ...w, entries: [...w.entries, ...add.slice(0, MAX_ENTRIES - w.entries.length).map((e) => ({ ...e, id: newEntryId() }))] }
        : w,
    ),
  };
}

/** A random champion that none of these wheels has yet (any champion once they hold them all). */
export function randomChampion(wheels: readonly Pick<CustomWheelState, 'entries'>[], pick: (n: number) => number): Champion {
  const used = new Set(wheels.flatMap((w) => w.entries.map((e) => entryChampion(e)?.id)));
  const free = champions.filter((c) => !used.has(c.id));
  const pool = free.length ? free : champions;
  return pool[pick(pool.length)];
}
