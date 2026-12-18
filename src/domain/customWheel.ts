import type { Character } from './game';
import { championById, championFullImage, championImage, championIndex } from './mcoc/champions';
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

/** Lower-case, ё→е, drop everything that is not a letter or digit ("Человек-паук" = "человек паук"). */
export function normalizeName(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Index of every hero by its English and Russian names. Heroes added to the app later match automatically. */
export function buildNameIndex(characters: readonly Character[]): Map<string, Character> {
  const index = new Map<string, Character>();
  for (const c of characters) {
    for (const name of [c.name, c.nameRu]) {
      if (!name) continue;
      const key = normalizeName(name);
      if (key && !index.has(key)) index.set(key, c);
    }
  }
  return index;
}

/** The hero whose name the user typed, if the app knows them and has their art. */
export function matchCharacter(text: string, index: Map<string, Character>): Character | undefined {
  const key = normalizeName(text);
  if (!key) return undefined;
  const hit = index.get(key);
  return hit?.imagePath ? hit : undefined;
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
  const { champion, suggestions } = championIndex().resolve(entry.text);
  const hit = champion && suggestions[0]?.score >= 99 ? champion : undefined;
  if (byText.size > 500) byText.clear();
  byText.set(entry.text, hit);
  return hit;
}

/** A wheel slot. Uses the MCoC portrait, else the app's own hero art when the text names a known hero. */
export function entryToCharacter(entry: CustomEntry, index: Map<string, Character>): Character {
  const champ = entryChampion(entry);
  const hero = champ || entry.champion === null ? undefined : matchCharacter(entry.text, index);
  return {
    id: `custom-${entry.id}`,
    name: entry.text,
    nameRu: entry.text,
    imagePath: champ ? championImage(champ) : (hero?.imagePath ?? ''),
    enabled: true,
  };
}

/**
 * A slot as the wheel paints it: the app's own HD art (1300 px, face measured) whenever the entry
 * is a hero the app knows — the champion's exact name, so a variant suit never gets the classic
 * art — else the same picture as the list (MCoC portrait).
 */
export function entryWheelSlot(entry: CustomEntry, index: Map<string, Character>): Character {
  const slot = entryToCharacter(entry, index),
    champ = entryChampion(entry),
    hero = champ ? matchCharacter(champ.name, index) : undefined;
  return hero?.imagePath ? { ...slot, imagePath: hero.imagePath } : slot;
}

/** Large art for the winner card. */
export function entryWinnerImage(entry: CustomEntry, index: Map<string, Character>): { src: string; mcoc: boolean; fallback?: string } | undefined {
  const champ = entryChampion(entry);
  if (champ) return { src: championFullImage(champ), mcoc: true, fallback: championImage(champ) };
  if (entry.champion === null) return undefined;
  const hero = matchCharacter(entry.text, index);
  return hero ? { src: hero.imagePath, mcoc: false } : undefined;
}

export function defaultCustomWheel(language: 'en' | 'ru'): CustomWheelState {
  const words =
    language === 'ru'
      ? ['Пицца', 'Суши', 'Бургер', 'Шаурма', 'Паста', 'Салат']
      : ['Pizza', 'Sushi', 'Burger', 'Tacos', 'Pasta', 'Salad'];
  return { title: '', entries: words.map((text) => ({ id: newEntryId(), text })), removeWinner: false };
}

export function loadCustomWheel(storage: Pick<Storage, 'getItem'> | undefined, language: 'en' | 'ru'): CustomWheelState {
  try {
    const raw = storage?.getItem(CUSTOM_WHEEL_KEY);
    if (!raw) return defaultCustomWheel(language);
    const data = JSON.parse(raw) as Partial<CustomWheelState>;
    const entries = Array.isArray(data.entries)
      ? data.entries
          .filter((e): e is CustomEntry => !!e && typeof e.id === 'string' && typeof e.text === 'string')
          .map((e) => {
            const out: CustomEntry = { id: e.id, text: cleanEntryText(e.text) };
            if (e.champion === null || (typeof e.champion === 'string' && championById.has(e.champion))) out.champion = e.champion;
            return out;
          })
          .filter((e) => e.text)
          .slice(0, MAX_ENTRIES)
      : [];
    return {
      title: typeof data.title === 'string' ? data.title.slice(0, MAX_ENTRY_LENGTH) : '',
      entries,
      removeWinner: data.removeWinner === true,
    };
  } catch {
    return defaultCustomWheel(language);
  }
}

export function saveCustomWheel(storage: Pick<Storage, 'setItem'> | undefined, state: CustomWheelState): void {
  try {
    storage?.setItem(CUSTOM_WHEEL_KEY, JSON.stringify(state));
  } catch {
    // Private mode / full storage: the wheel still works for this session.
  }
}
