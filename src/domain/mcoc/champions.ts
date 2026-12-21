import roster from './roster.json';
import { RU_ALIASES } from './aliases';

/**
 * Local Marvel Contest of Champions database. Built from roster.json (imported from MCOCHUB by
 * `npm run mcoc:update`) plus the hand-kept Russian names / aliases. Works fully offline.
 */
export type ChampionClass = 'cosmic' | 'mystic' | 'science' | 'mutant' | 'skill' | 'tech';

export interface Champion {
  id: string;
  name: string;
  nameRu?: string;
  aliases: string[];
  abbreviations: string[];
  class?: ChampionClass;
  /** Remote 256px transparent portrait (MCOCHUB, keyless). */
  portraitUrl: string;
  /** Remote full-size art when available. */
  fullUrl?: string;
  /** Bundled copy of the portrait under public/, used first (offline). */
  localPortrait?: string;
}

interface RosterRow {
  id: string;
  name: string;
  class?: string;
  portraitUrl: string;
  fullUrl?: string;
  /** bundled file path under public/ */
  local?: string;
}

export const MCOC_SOURCE = { name: 'MCOCHUB', url: (roster as { source: string }).source, importedAt: (roster as { importedAt: string }).importedAt };

/** Lower-case, ё→е, strip accents and everything that is not a letter or digit. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/æ/g, 'ae')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
/** Rough Cyrillic → Latin, so an unmapped Russian spelling ("Карнаж") can still fuzzy-match "Carnage". */
export function translit(key: string): string {
  return [...key].map((ch) => TRANSLIT[ch] ?? ch).join('');
}

const isAbbr = (a: string) => /^[A-ZА-ЯЁ0-9]{2,5}$/.test(a.replace(/[\s.-]/g, ''));

function build(): Champion[] {
  return (roster as { champions: RosterRow[] }).champions.map((r) => {
    const extra = RU_ALIASES[r.id] ?? [];
    const [nameRu, ...rest] = extra;
    return {
      id: r.id,
      name: r.name,
      nameRu,
      aliases: rest.filter((a) => !isAbbr(a)),
      abbreviations: rest.filter(isAbbr),
      class: r.class as ChampionClass | undefined,
      portraitUrl: r.portraitUrl,
      fullUrl: r.fullUrl,
      localPortrait: typeof r.local === 'string' ? r.local : undefined,
    };
  });
}

export const champions: readonly Champion[] = build();
export const championById = new Map(champions.map((c) => [c.id, c]));

/** Best image to show: the bundled portrait (offline) first, then the remote one. */
export function championImage(c: Champion): string {
  return c.localPortrait ?? c.portraitUrl;
}
/** Large image for the winner card: the high-quality art when the source has one. */
export function championFullImage(c: Champion): string {
  return c.fullUrl ?? championImage(c);
}

// ---------------------------------------------------------------- search

interface Key {
  key: string;
  champ: Champion;
  /** exact-only keys (abbreviations) never prefix/fuzzy match: "om" must not hit "Omega Sentinel" by typo */
  exactOnly: boolean;
  words: string[];
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .split(/[\s\-().,'’]+/)
    .map(normalize)
    .filter(Boolean);
}

function buildKeys(list: readonly Champion[]): Key[] {
  const keys: Key[] = [];
  for (const c of list) {
    const push = (text: string, exactOnly = false) => {
      const key = normalize(text);
      if (key) keys.push({ key, champ: c, exactOnly, words: exactOnly ? [] : words(text) });
    };
    push(c.name);
    push(c.id.replace(/-/g, ' '));
    if (c.nameRu) push(c.nameRu);
    c.aliases.forEach((a) => push(a));
    c.abbreviations.forEach((a) => push(a, true));
  }
  return keys;
}

/** Optimal-string-alignment distance with an early exit above `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j];
    prev = cur;
    if (rowMin > max) return max + 1;
  }
  return prev[b.length];
}

export interface Match {
  champion: Champion;
  score: number;
  /** what matched, e.g. the Russian name or alias */
  via: string;
}

function scoreKey(q: string, qWords: string[], k: Key): number {
  if (k.key === q) return k.exactOnly ? 99 : 100;
  if (k.exactOnly || q.length < 2) return 0;
  if (k.key.startsWith(q)) return 80 + Math.round((q.length / k.key.length) * 10);
  // every typed word starts some word of the name: "doom" → "Doctor Doom", "миль мор" → "Майлз Моралес" no
  if (qWords.length && qWords.every((w) => k.words.some((kw) => kw.startsWith(w)))) {
    const exactWord = qWords.every((w) => k.words.includes(w));
    return (exactWord ? 78 : 72) + Math.round((q.length / k.key.length) * 8);
  }
  if (q.length >= 3 && k.key.includes(q)) return 60 + Math.round((q.length / k.key.length) * 10);
  if (q.length >= 4) {
    const max = q.length >= 8 ? 2 : 1;
    const d = editDistance(q, k.key, max);
    if (d <= max) return 64 - d * 8;
    // typo in the beginning of a longer name: compare with the prefix of the same length
    if (k.key.length > q.length) {
      const dp = editDistance(q, k.key.slice(0, q.length), max);
      if (dp <= max) return 54 - dp * 8;
    }
  }
  return 0;
}

export class ChampionIndex {
  private keys: Key[];
  /** normalized name / alias / abbreviation → every champion it names */
  private exactKeys = new Map<string, Set<Champion>>();
  constructor(list: readonly Champion[] = champions) {
    this.keys = buildKeys(list);
    for (const k of this.keys) {
      let set = this.exactKeys.get(k.key);
      if (!set) this.exactKeys.set(k.key, (set = new Set()));
      set.add(k.champ);
    }
  }

  /**
   * The champion the text names exactly (name, alias or abbreviation) when it names only one —
   * what `resolve` decides with a top score of 99+, without scanning every key. O(1).
   */
  exact(text: string): Champion | undefined {
    const set = this.exactKeys.get(normalize(text));
    return set && set.size === 1 ? set.values().next().value : undefined;
  }

  search(text: string, limit = 8): Match[] {
    const q = normalize(text);
    if (!q) return [];
    const qWords = words(text);
    const alt = /[а-я]/.test(q) ? translit(q) : null;
    const best = new Map<string, Match>();
    for (const k of this.keys) {
      let s = scoreKey(q, qWords, k);
      if (alt && s < 60 && !/[а-я]/.test(k.key)) s = Math.max(s, scoreKey(alt, [], k) - 6);
      if (!s) continue;
      const prev = best.get(k.champ.id);
      if (!prev || s > prev.score) best.set(k.champ.id, { champion: k.champ, score: s, via: k.key });
    }
    return [...best.values()]
      .sort((a, b) => b.score - a.score || a.champion.name.length - b.champion.name.length || a.champion.name.localeCompare(b.champion.name))
      .slice(0, limit);
  }

  /**
   * Decide automatically only when it is safe: an exact name/alias/abbreviation, or a single clear
   * candidate (prefix or small typo) with nothing else close. Otherwise the UI shows suggestions.
   */
  resolve(text: string): { champion?: Champion; suggestions: Match[] } {
    const matches = this.search(text, 8);
    const [top, second] = matches;
    if (!top) return { suggestions: [] };
    if (top.score >= 99 && (!second || second.score < 99)) return { champion: top.champion, suggestions: matches };
    if (top.score >= 52 && top.score < 99 && (!second || second.score < 50) && normalize(text).length >= 4)
      return { champion: top.champion, suggestions: matches };
    return { suggestions: matches };
  }
}

let shared: ChampionIndex | null = null;
export function championIndex(): ChampionIndex {
  return (shared ??= new ChampionIndex());
}
