import { describe, expect, it } from 'vitest';
import {
  addToWheels,
  CUSTOM_WHEEL_KEY,
  CUSTOM_WHEELS_KEY,
  entryToCharacter,
  entryWinnerImage,
  loadCopiedEntries,
  loadCustomWheels,
  loadWheelResults,
  MAX_ENTRIES,
  parseBulk,
  pasteEntries,
  randomChampion,
  saveCopiedEntries,
  saveCustomWheels,
  saveWheelResults,
} from '../src/domain/customWheel';
import type { CustomWheels } from '../src/domain/customWheel';
import { builtInCharacters } from '../src/domain/game';
import { champions } from '../src/domain/mcoc/champions';

describe('custom wheel pictures', () => {
  it('come only from the open-source portraits, never from the cards of the game', () => {
    for (const c of builtInCharacters)
      for (const text of [c.name, c.nameRu ?? c.name]) {
        const entry = { id: 'x', text };
        expect(entryToCharacter(entry).imagePath, text).toMatch(/^$|^mcoc\/champions\//);
        expect(entryWinnerImage(entry)?.src ?? 'mcochub', text).toMatch(/mcoc/);
      }
  });

  it('are shown for a champion, not for other text or after the image was removed', () => {
    expect(entryToCharacter({ id: 'a', text: 'Хела' })).toMatchObject({ name: 'Хела', imagePath: 'mcoc/champions/hela.png' });
    expect(entryToCharacter({ id: 'a', text: 'Хела', champion: null }).imagePath).toBe('');
    expect(entryToCharacter({ id: 'b', text: 'Суши' }).imagePath).toBe('');
    expect(entryToCharacter({ id: 'c', text: 'Существо' }).imagePath).toMatch(/champions\/thing\./);
  });

  it('Phyla-Vell is «Фела-Велл», also in lists saved with the old spelling', () => {
    expect(champions.find((c) => c.id === 'phylavell')?.nameRu).toBe('Фела-Велл');
    const raw = JSON.stringify({ entries: [{ id: '1', text: 'Фила-Велл', champion: 'phylavell' }] });
    expect(loadCustomWheels({ getItem: (k) => (k === CUSTOM_WHEEL_KEY ? raw : null) }, 'ru').wheels[0].entries[0].text).toBe('Фела-Велл');
  });
});

describe('custom wheel input and storage', () => {
  it('splits pasted lists on lines, commas and semicolons and trims them', () => {
    expect(parseBulk('Пицца\n  Суши  ,Бургер;\n\n  ')).toEqual(['Пицца', 'Суши', 'Бургер']);
  });

  const memory = () => {
    const store = new Map<string, string>();
    return { store, getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  };
  const two = (): CustomWheels => ({
    active: 'a',
    skip: [],
    wheels: [
      { id: 'a', title: 'Ужин', entries: [{ id: '1', text: 'Пицца' }], removeWinner: true },
      { id: 'b', title: '', entries: [], removeWinner: false },
    ],
  });

  it('round-trips several wheels and survives corrupt data', () => {
    const storage = memory();
    saveCustomWheels(storage, two());
    expect(loadCustomWheels(storage, 'ru')).toEqual(two());
    storage.store.set(CUSTOM_WHEELS_KEY, '{broken');
    expect(loadCustomWheels(storage, 'ru').wheels[0].entries.length).toBeGreaterThan(1);
  });

  it('turns the previously saved single wheel into the first wheel', () => {
    const storage = memory();
    storage.store.set(CUSTOM_WHEEL_KEY, JSON.stringify({ title: 'Ужин', entries: [{ id: '1', text: 'Пицца' }], removeWinner: true }));
    const all = loadCustomWheels(storage, 'ru');
    expect(all.wheels).toHaveLength(1);
    expect(all.wheels[0]).toMatchObject({ title: 'Ужин', entries: [{ id: '1', text: 'Пицца' }], removeWinner: true });
    expect(all.active).toBe(all.wheels[0].id);
  });

  it('adds an entry to every wheel at once, except the ones switched off', () => {
    const both = addToWheels(two(), [{ id: 'x', text: 'Суши' }]);
    expect(both.wheels.map((w) => w.entries.at(-1)?.text)).toEqual(['Суши', 'Суши']);
    expect(both.wheels[0].entries.at(-1)?.id).not.toBe(both.wheels[1].entries.at(-1)?.id);
    // the wheel on screen gets it even if it is in the list of skipped ones
    const one = addToWheels({ ...two(), skip: ['a', 'b'] }, [{ id: 'x', text: 'Суши' }]);
    expect(one.wheels.map((w) => w.entries.length)).toEqual([2, 0]);
  });

  it('a full wheel does not stop the others from getting the entry', () => {
    const s = two();
    s.wheels[0].entries = Array.from({ length: MAX_ENTRIES }, (_, i) => ({ id: `${i}`, text: `${i}` }));
    expect(addToWheels(s, [{ id: 'x', text: 'Суши' }]).wheels.map((w) => w.entries.length)).toEqual([MAX_ENTRIES, 1]);
  });

  it('keeps the result of every wheel, and lights the slice only while the winner stands on it', () => {
    const storage = memory(),
      s = two(),
      winner = s.wheels[0].entries[0];
    saveWheelResults(storage, { a: { winner, rest: 3000, winnerIndex: 0 }, gone: { winner, rest: 1, winnerIndex: 0 } });
    expect(loadWheelResults(storage, s.wheels)).toEqual({ a: { winner, rest: 3000, winnerIndex: 0 } });
    s.wheels[0].entries = [];
    expect(loadWheelResults(storage, s.wheels).a).toEqual({ winner, rest: 3000, winnerIndex: -1 });
    storage.setItem('character-roulette:custom-results:v1', '{broken');
    expect(loadWheelResults(storage, s.wheels)).toEqual({});
  });

  it('a copied wheel is pasted into one wheel only, after its own entries and up to the limit', () => {
    const storage = memory(),
      s = two(),
      copy = [{ id: '1', text: 'Пицца' }, { id: '2', text: 'Герой', champion: champions[0].id }, { id: '3', text: 'Локи', champion: null }];
    saveCopiedEntries(storage, copy);
    expect(loadCopiedEntries(storage)).toEqual(copy);
    expect(loadCopiedEntries(memory())).toEqual([]);
    const out = pasteEntries(s, 'a', loadCopiedEntries(storage));
    expect(out.wheels[0].entries.map((e) => e.text)).toEqual(['Пицца', 'Пицца', 'Герой', 'Локи']);
    expect(out.wheels[0].entries.slice(2).map((e) => e.champion)).toEqual([champions[0].id, null]);
    expect(new Set(out.wheels[0].entries.map((e) => e.id)).size).toBe(4);
    expect(out.wheels[1]).toBe(s.wheels[1]);
    s.wheels[0].entries = Array.from({ length: MAX_ENTRIES - 1 }, (_, i) => ({ id: `${i}`, text: `${i}` }));
    expect(pasteEntries(s, 'a', copy).wheels[0].entries).toHaveLength(MAX_ENTRIES);
  });

  it('a random champion is one that no target wheel has yet', () => {
    const s = two();
    const last = champions[champions.length - 1];
    s.wheels[1].entries = champions.slice(0, -1).map((c) => ({ id: c.id, text: c.name, champion: c.id }));
    expect(randomChampion(s.wheels, () => 0).id).toBe(last.id);
    s.wheels[0].entries = [{ id: 'z', text: last.name, champion: last.id }];
    expect(randomChampion(s.wheels, () => 0)).toBeDefined();
  });
});
