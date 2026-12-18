import { useShared } from '../app/useShared';
import { isViewer, setUi } from '../app/obs';
import { ArrowLeft, Check, ImageOff, ImagePlus, ListX, Pencil, Plus, RotateCw, Shuffle, Sparkles, Trash2, Undo2, X, Search } from 'lucide-react';
import '../styles/champField.css';
import { AnimatePresence, motion as m, useMotionValue } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, CSSProperties, FormEvent, KeyboardEvent } from 'react';
import { useGame } from '../app/Store';
import { Burst, MetallicButton, RouletteWheel } from '../components/Cinematic';
import {
  buildNameIndex,
  cleanEntryText,
  entryChampion,
  entryToCharacter,
  entryWheelSlot,
  entryWinnerImage,
  loadCustomWheel,
  matchCharacter,
  MAX_ENTRIES,
  MAX_ENTRY_LENGTH,
  MIN_SPIN_ENTRIES,
  newEntryId,
  parseBulk,
  saveCustomWheel,
} from '../domain/customWheel';
import type { CustomEntry, CustomWheelState } from '../domain/customWheel';
import { builtInCharacters, wheelIndexAtPointer, wheelStopAngle } from '../domain/game';
import { faceCropStyle } from '../domain/faceFocus';
import { asset, identity, monogram } from '../domain/identity';
import { sfx } from '../fx/sound';
import { preloadHeroes } from '../graphics/heroBitmaps';
import { wheelSpin } from '../hooks/useSelectionSequence';
import { championLabel, ChampionThumb, searchChampions, SuggestionList, useChampionSearch } from '../components/ChampionSuggest';
import { championIndex, MCOC_SOURCE } from '../domain/mcoc/champions';
import type { Champion } from '../domain/mcoc/champions';

const SPIN_MS = 8200;
const storage = typeof window !== 'undefined' ? window.localStorage : undefined;

function fairIndex(n: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % n;
}

/** "Своя рулетка": the streamer types any list and spins it on the same wheel as the game. */
export default function CustomWheel() {
  const { t, navigate, motion, settings, characters } = useGame();
  const [state, setState] = useState<CustomWheelState>(() => loadCustomWheel(storage, settings.language));
  const [draft, setDraft] = useState('');
  // champion autocomplete for the add field
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [ambiguous, setAmbiguous] = useState(false);
  const draftMatches = useChampionSearch(draft);
  // per-entry image picker (replace / add an image by hand)
  const [picking, setPicking] = useState<string | null>(null);
  const [pickQuery, setPickQuery] = useState('');
  const pickMatches = useChampionSearch(pickQuery, 100);
  const lang = settings.language;
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  // Undo: every destructive change (delete, clear, shuffle, winner removal) is reversible.
  const [history, setHistory] = useState<{ entries: CustomEntry[]; label: string }[]>([]);
  const [toast, setToast] = useState<{ label: string; key: number } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [winnerIndex, setWinnerIndex] = useState(-1);
  const [result, setResult] = useState<CustomEntry | null>(null);
  const [rest, setRest] = useState(0);
  const rotation = useMotionValue(0);
  const input = useRef<HTMLInputElement>(null);
  const wheelWrap = useRef<HTMLDivElement>(null);
  const frame = useRef(0);

  // OBS mirror: the tablet sends its list; the mirror shows it and never saves it
  const [mirrorState] = useShared<CustomWheelState | null>('cw.state', null);
  useEffect(() => {
    if (isViewer) {
      if (mirrorState) setState(mirrorState);
    } else {
      saveCustomWheel(storage, state);
      setUi('cw.state', state);
    }
  }, [state, mirrorState]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // Every hero the app knows (including ones disabled in the deck); new heroes match automatically.
  const nameIndex = useMemo(() => {
    const all = [...characters, ...builtInCharacters.filter((b) => !characters.some((c) => c.id === b.id))];
    return buildNameIndex(all);
  }, [characters]);
  const slots = useMemo(() => state.entries.map((e) => entryToCharacter(e, nameIndex)), [state.entries, nameIndex]);
  // the wheel paints sharper art than the list thumbnails where the app has it
  const wheelSlots = useMemo(() => state.entries.map((e) => entryWheelSlot(e, nameIndex)), [state.entries, nameIndex]);
  useEffect(() => {
    preloadHeroes(slots.filter((s) => s.imagePath).map((s) => asset(s.imagePath)));
  }, [slots]);

  const count = state.entries.length;
  const canSpin = count >= MIN_SPIN_ENTRIES && !spinning;
  const full = count >= MAX_ENTRIES;

  const patch = (next: Partial<CustomWheelState>) => setState((s) => ({ ...s, ...next }));
  const resetWheelResult = () => {
    setWinnerIndex(-1);
    setResult(null);
  };

  const addEntries = (add: CustomEntry[]) => {
    const room = MAX_ENTRIES - state.entries.length;
    add = add.slice(0, Math.max(0, room));
    if (!add.length) return;
    resetWheelResult();
    patch({ entries: [...state.entries, ...add] });
  };
  /** Text → entry: a recognised champion gets their portrait and their proper name. */
  const toEntry = (text: string): CustomEntry => {
    const { champion } = championIndex().resolve(text);
    return champion
      ? { id: newEntryId(), text: cleanEntryText(championLabel(champion, lang, text)), champion: champion.id }
      : { id: newEntryId(), text };
  };
  const addTexts = (texts: string[]) => addEntries(texts.map(toEntry));
  const closeSuggest = () => {
    setSuggestOpen(false);
    setActive(-1);
    setAmbiguous(false);
  };
  const pickChampion = (c: Champion) => {
    addEntries([{ id: newEntryId(), text: cleanEntryText(championLabel(c, lang, draft)), champion: c.id }]);
    setDraft('');
    closeSuggest();
    input.current?.focus();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = cleanEntryText(draft);
    if (!text) return;
    if (suggestOpen && active >= 0 && draftMatches[active]) return pickChampion(draftMatches[active].champion);
    // Enter takes the first champion in the list (searched now, not the debounced list) and closes it.
    const first = text.length >= 2 ? searchChampions(text)[0] : undefined;
    if (first) return pickChampion(first.champion);
    const { champion, suggestions } = championIndex().resolve(text);
    addEntries([champion ? toEntry(text) : { id: newEntryId(), text, champion: suggestions.length ? null : undefined }]);
    setDraft('');
    closeSuggest();
    input.current?.focus();
  };
  const draftKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!draftMatches.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSuggestOpen(true);
      const n = draftMatches.length;
      setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % n : a <= 0 ? n - 1 : a - 1));
    } else if (e.key === 'Escape' && suggestOpen) {
      e.stopPropagation();
      closeSuggest();
    } else if (e.key === 'Tab' && suggestOpen && draftMatches[Math.max(0, active)]) {
      e.preventDefault();
      pickChampion(draftMatches[Math.max(0, active)].champion);
    }
  };
  // Pasting a list (several lines) adds every line as its own entry.
  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (!/[\n\r;]/.test(text)) return;
    e.preventDefault();
    addTexts(parseBulk(text));
    setDraft('');
    closeSuggest();
  };
  /** Set / replace / remove the image of one entry by hand (null = plain text, no image). */
  const setEntryChampion = (id: string, champion: string | null) => {
    resetWheelResult();
    patch({ entries: state.entries.map((e) => (e.id === id ? { ...e, champion } : e)) });
    setPicking(null);
    setPickQuery('');
  };
  const openPicker = (entry: CustomEntry) => {
    setPicking(entry.id);
    setPickQuery(entryChampion(entry) ? '' : entry.text);
  };
  /** Remember the list before a change so it can be undone, and show the undo toast. */
  const remember = (label: string, entries: CustomEntry[] = state.entries) => {
    setHistory((h) => [...h.slice(-29), { entries, label }]);
    setToast({ label, key: Date.now() });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  };
  const historyRef = useRef(history);
  historyRef.current = history;
  const undo = useCallback(() => {
    const last = historyRef.current[historyRef.current.length - 1];
    if (!last) return;
    setHistory((h) => h.slice(0, -1));
    setState((s) => ({ ...s, entries: last.entries }));
    setWinnerIndex(-1);
    setResult(null);
    setToast(null);
  }, []);
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);
  const quote = (text: string) => `«${text.length > 28 ? text.slice(0, 27) + '…' : text}»`;
  const remove = (id: string) => {
    const gone = state.entries.find((e) => e.id === id);
    if (!gone) return;
    remember(t(`Removed ${quote(gone.text)}`, `Удалено: ${quote(gone.text)}`));
    resetWheelResult();
    patch({ entries: state.entries.filter((e) => e.id !== id) });
  };
  const startEdit = (entry: CustomEntry) => {
    setEditing(entry.id);
    setEditText(entry.text);
  };
  const commitEdit = () => {
    if (!editing) return;
    const text = cleanEntryText(editText);
    const before = state.entries.find((e) => e.id === editing);
    if (!text && before) remember(t(`Removed ${quote(before.text)}`, `Удалено: ${quote(before.text)}`));
    resetWheelResult();
    // a changed name is recognised again; an unchanged one keeps its (maybe hand-picked) image
    const retext = (e: CustomEntry): CustomEntry => {
      if (e.text === text) return e;
      const next = toEntry(text);
      return { id: e.id, text: next.text, ...(next.champion ? { champion: next.champion } : {}) };
    };
    patch({ entries: text ? state.entries.map((e) => (e.id === editing ? retext(e) : e)) : state.entries.filter((e) => e.id !== editing) });
    setEditing(null);
  };
  const editKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') commitEdit();
    if (e.key === 'Escape') {
      e.stopPropagation();
      setEditing(null);
    }
  };
  const shuffle = () => {
    const r = [...state.entries];
    for (let i = r.length - 1; i > 0; i--) {
      const j = fairIndex(i + 1);
      [r[i], r[j]] = [r[j], r[i]];
    }
    remember(t('List shuffled', 'Список перемешан'));
    resetWheelResult();
    patch({ entries: r });
  };
  const clearAll = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      window.setTimeout(() => setConfirmClear(false), 2500);
      return;
    }
    setConfirmClear(false);
    remember(t(`Removed all ${state.entries.length}`, `Удалены все пункты (${state.entries.length})`));
    resetWheelResult();
    patch({ entries: [] });
  };

  const slotsRef = useRef(slots);
  slotsRef.current = slots;

  // Ratchet: a peg click and a pointer flick each time a slot boundary passes the pointer.
  useEffect(() => {
    let last = -1,
      lastSound = 0,
      lastV = rotation.get(),
      lastT = performance.now(),
      spd = 0,
      pointerEl: HTMLElement | null = null;
    return rotation.on('change', (v) => {
      const n = slotsRef.current.length;
      if (n < 1) return;
      const now = performance.now(),
        vel = Math.abs(v - lastV) / Math.max(1, now - lastT);
      lastV = v;
      lastT = now;
      const wrap = wheelWrap.current;
      if (wrap) {
        // 0..1 spin speed drives the speed streaks and the glow
        spd += (Math.min(1, vel / 1.4) - spd) * 0.25;
        wrap.style.setProperty('--spd', spd.toFixed(3));
      }
      const i = wheelIndexAtPointer(v, n);
      if (i === last) return;
      last = i;
      if (now - lastSound > (vel > 1 ? 55 : 28)) {
        lastSound = now;
        sfx.tick(Math.min(1, vel / 1.2));
      }
      pointerEl ??= wheelWrap.current?.querySelector<HTMLElement>('.wheel-pointer') ?? null;
      pointerEl?.animate(
        [{ rotate: '0deg' }, { rotate: `${-6 - Math.min(12, vel * 10)}deg`, offset: 0.3 }, { rotate: '0deg' }],
        { duration: 140, easing: 'ease-out' },
      );
    });
  }, [rotation]);

  /** run one spin to `index` (shared by the tablet and the OBS mirror) */
  const runSpin = useCallback(
    (entries: CustomEntry[], index: number, start: number, end: number) => {
      cancelAnimationFrame(frame.current);
      resetWheelResult();
      setEditing(null);
      rotation.set(start);
      setRest(end);
      setSpinning(true);
      sfx.whoosh();
      const duration = motion ? SPIN_MS : 900,
        t0 = performance.now();
      const finish = () => {
        rotation.set(end);
        wheelWrap.current?.style.setProperty('--spd', '0');
        setSpinning(false);
        setWinnerIndex(index);
        setResult(entries[index]);
        sfx.thunk();
        window.setTimeout(() => sfx.reveal(), 120);
      };
      const tick = (now: number) => {
        const p = Math.min(1, (now - t0) / duration);
        rotation.set(start + (end - start) * (motion ? wheelSpin(p) : p * (2 - p)));
        if (p < 1) frame.current = requestAnimationFrame(tick);
        else finish();
      };
      frame.current = requestAnimationFrame(tick);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [rotation, motion],
  );
  const spin = useCallback(() => {
    if (isViewer || state.entries.length < MIN_SPIN_ENTRIES || spinning) return;
    // "Remove the winner" takes the previous winner off before the next spin.
    let entries = state.entries;
    if (result && state.removeWinner) {
      remember(t(`Winner ${quote(result.text)} left the wheel`, `Победитель ${quote(result.text)} убран`), entries);
      entries = entries.filter((e) => e.id !== result.id);
      setState((s) => ({ ...s, entries }));
      if (entries.length < MIN_SPIN_ENTRIES) {
        resetWheelResult();
        return;
      }
    }
    const n = entries.length,
      index = fairIndex(n),
      start = ((rotation.get() % 360) + 360) % 360,
      end = wheelStopAngle(index, n, motion ? 8 : 2);
    setUi('cw.spin', { id: Date.now(), entries, index, start, end });
    runSpin(entries, index, start, end);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.entries, state.removeWinner, spinning, result, rotation, motion, runSpin]);
  // OBS mirror: replay each spin the tablet makes
  const [spinEvt] = useShared<{ id: number; entries: CustomEntry[]; index: number; start: number; end: number } | null>('cw.spin', null),
    seenSpin = useRef(spinEvt?.id ?? 0);
  useEffect(() => {
    if (!isViewer || !spinEvt || spinEvt.id === seenSpin.current) return;
    seenSpin.current = spinEvt.id;
    runSpin(spinEvt.entries, spinEvt.index, spinEvt.start, spinEvt.end);
  }, [spinEvt, runSpin]);

  const removeResult = () => {
    if (!result) return;
    remember(t(`Removed ${quote(result.text)}`, `Удалено: ${quote(result.text)}`));
    patch({ entries: state.entries.filter((e) => e.id !== result.id) });
    resetWheelResult();
  };

  // Ctrl/Cmd+Z undoes the last change (outside text fields, where it edits the text instead).
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return;
      if ((e.target as HTMLElement).closest('input,textarea')) return;
      if (spinning) return;
      e.preventDefault();
      undo();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [undo, spinning]);

  // Enter (outside text fields) spins, like the PLAY shortcut elsewhere in the app.
  useEffect(() => {
    const primary = () => spin();
    window.addEventListener('roulette:primary', primary);
    return () => window.removeEventListener('roulette:primary', primary);
  }, [spin]);

  const resultArt = result ? entryWinnerImage(result, nameIndex) : undefined;
  const resultHero = resultArt && !resultArt.mcoc ? matchCharacter(result!.text, nameIndex) : undefined;
  const resultSlot = result ? entryToCharacter(result, nameIndex) : null;
  const glow = resultSlot ? identity(resultSlot).glow : '#f3c56b';

  return (
    <section className={`utility-screen custom-screen ${spinning ? 'is-spinning' : ''}`} style={{ '--win': glow } as CSSProperties}>
      <header className="utility-header page-head">
        <MetallicButton tone="silver" shape="tile" className="back-control" aria-label={t('Back', 'Назад')} onClick={() => navigate('home')}>
          <ArrowLeft />
        </MetallicButton>
        <div className="page-title">
          <span className="cw-live" aria-hidden="true">
            <i />
            {t('STREAM WHEEL', 'СТРИМ-РУЛЕТКА')}
          </span>
          <h1 className="metallic-title">{state.title.trim() || t('CUSTOM WHEEL', 'СВОЯ РУЛЕТКА')}</h1>
          <p>{t('Type anything — MCoC champion names show their portrait', 'Впишите что угодно — имена чемпионов MCoC покажут портрет')}</p>
        </div>
      </header>

      <div className="cw-layout">
        <aside className="cw-editor" aria-label={t('Wheel entries', 'Пункты рулетки')}>
          <label className="cw-title-field">
            <span>{t('Wheel name', 'Название рулетки')}</span>
            <input
              value={state.title}
              maxLength={MAX_ENTRY_LENGTH}
              placeholder={t('e.g. Who plays next?', 'Например: Кто играет следующим?')}
              onChange={(e) => patch({ title: e.target.value })}
              disabled={spinning}
            />
          </label>

          <form className="cw-add champ-field" onSubmit={submit}>
            <span className="champ-field-lead" aria-hidden="true">
              {draft.trim().length >= 2 && draftMatches[Math.max(0, active)] ? (
                <ChampionThumb champion={draftMatches[Math.max(0, active)].champion} />
              ) : (
                <Search size={22} />
              )}
            </span>
            <input
              ref={input}
              className="champ-field-input"
              value={draft}
              maxLength={MAX_ENTRY_LENGTH}
              placeholder={full ? t('The wheel is full', 'Рулетка заполнена') : t('Add an entry, a champion or paste a list…', 'Пункт, чемпион или список…')}
              onChange={(e) => {
                setDraft(e.target.value);
                setSuggestOpen(true);
                setActive(-1);
                setAmbiguous(false);
              }}
              onKeyDown={draftKey}
              onBlur={() => window.setTimeout(closeSuggest, 120)}
              onFocus={() => setSuggestOpen(true)}
              onPaste={paste}
              disabled={spinning || full}
              aria-label={t('New entry', 'Новый пункт')}
              role="combobox"
              aria-expanded={suggestOpen && draftMatches.length > 0}
              aria-controls="cw-champ-suggest"
              aria-autocomplete="list"
              autoComplete="off"
            />
            {suggestOpen && draft.trim().length >= 2 && (
              <SuggestionList
                id="cw-champ-suggest"
                matches={draftMatches}
                active={active}
                language={lang}
                onPick={pickChampion}
                onHover={setActive}
                note={
                  ambiguous
                    ? t('Several champions match — pick one, or press Enter to add as plain text', 'Подходят несколько чемпионов — выберите, или Enter, чтобы добавить как текст')
                    : undefined
                }
              />
            )}
            {draft.trim() && <kbd className="champ-field-kbd">Enter ↵</kbd>}
            <button type="submit" className="cw-add-btn champ-field-btn" disabled={spinning || full || !draft.trim()} aria-label={t('Add', 'Добавить')}>
              <Plus size={20} />
              <span>{t('Add', 'Добавить')}</span>
            </button>
          </form>

          <p className="cw-hint">{t('Paste a list: one entry per line', 'Можно вставить список целиком: каждая строка — отдельный пункт')}</p>
          <p className="cw-credit">
            {t('MCoC champions & portraits:', 'Чемпионы MCoC и портреты:')}{' '}
            <a href={MCOC_SOURCE.url} target="_blank" rel="noreferrer noopener">
              {MCOC_SOURCE.name}
            </a>
          </p>

          <div className="cw-meta">
            <span className="cw-count">
              {t('Entries', 'Пунктов')} <b>{count}</b> / {MAX_ENTRIES}
              <i className="cw-capacity" aria-hidden="true">
                <i style={{ width: `${(count / MAX_ENTRIES) * 100}%` }} />
              </i>
            </span>
            <button className={`cw-clear-all ${confirmClear ? 'is-armed' : ''}`} onClick={clearAll} disabled={spinning || !count}>
              <ListX size={15} />
              <span>
                {confirmClear
                  ? t(`Remove all ${count}?`, `Удалить все ${count}?`)
                  : t(`Remove all (${count})`, `Удалить все (${count})`)}
              </span>
            </button>
          </div>

          <ol className="cw-list">
            <AnimatePresence initial={false}>
              {/* every slice is the same size, so the chance is 1/n — repeated entries add up */}
              {state.entries.map((entry, i) => {
                const slot = slots[i],
                  ident = identity(slot),
                  champ = entryChampion(entry),
                  hero = !!slot?.imagePath,
                  win = result?.id === entry.id,
                  same = state.entries.filter((e) => e.text.trim().toLowerCase() === entry.text.trim().toLowerCase()).length,
                  chance = count ? (same / count) * 100 : 0;
                return (
                  <m.li
                    key={entry.id}
                    layout={motion ? 'position' : false}
                    className={`cw-item ${hero ? 'is-hero' : ''} ${champ ? 'is-mcoc' : ''} ${win ? 'is-winner' : ''} ${picking === entry.id ? 'is-picking' : ''}`}
                    style={{ '--c': ident.glow, '--ca': ident.a } as CSSProperties}
                    initial={motion ? { opacity: 0, x: -24 } : false}
                    animate={{ opacity: 1, x: 0 }}
                    exit={motion ? { opacity: 0, x: 24, transition: { duration: 0.18 } } : undefined}
                    transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                  >
                    <span className="cw-num">{i + 1}</span>
                    <span className="cw-thumb" aria-hidden="true">
                      {champ ? <ChampionThumb champion={champ} className="cw-thumb-mcoc" /> : hero ? <img loading="lazy" decoding="async" src={asset(slot.imagePath)} alt="" draggable={false} style={faceCropStyle(slot.imagePath, 1, 0.62)} /> : <i>{monogram(entry.text) || '•'}</i>}
                    </span>
                    {editing === entry.id ? (
                      <input
                        className="cw-edit"
                        value={editText}
                        maxLength={MAX_ENTRY_LENGTH}
                        autoFocus
                        onChange={(e) => setEditText(e.target.value)}
                        onKeyDown={editKey}
                        onBlur={commitEdit}
                        aria-label={t('Edit entry', 'Изменить пункт')}
                      />
                    ) : (
                      <button className="cw-text" onClick={() => startEdit(entry)} disabled={spinning} title={t('Edit', 'Изменить')}>
                        <span>{entry.text}</span>
                        {hero && (
                          <em title={champ ? `${champ.name}${champ.nameRu ? ' · ' + champ.nameRu : ''}` : t('Hero recognised — portrait added', 'Герой узнан — портрет добавлен')} aria-label={t('hero', 'герой')}>
                            <Sparkles size={11} />
                          </em>
                        )}
                        <b className="cw-chance" style={{ '--p': `${chance}%` } as CSSProperties} title={t('Chance to win', 'Шанс выпасть')}>
                          {chance >= 10 ? Math.round(chance) : chance.toFixed(1).replace(/\.0$/, '')}%
                        </b>
                      </button>
                    )}
                    {editing === entry.id ? (
                      <button className="cw-icon" onMouseDown={(e) => e.preventDefault()} onClick={commitEdit} aria-label={t('Save', 'Сохранить')}>
                        <Check size={16} />
                      </button>
                    ) : (
                      <button className="cw-icon cw-pencil" onClick={() => startEdit(entry)} disabled={spinning} aria-label={t('Edit', 'Изменить')}>
                        <Pencil size={14} />
                      </button>
                    )}
                    {editing !== entry.id && (
                      <button
                        className="cw-icon cw-img"
                        onClick={() => (picking === entry.id ? setPicking(null) : openPicker(entry))}
                        disabled={spinning}
                        aria-label={hero ? t('Replace image', 'Заменить картинку') : t('Choose champion image', 'Выбрать картинку чемпиона')}
                        title={hero ? t('Replace image', 'Заменить картинку') : t('Choose champion image', 'Выбрать картинку чемпиона')}
                      >
                        <ImagePlus size={14} />
                      </button>
                    )}
                    {editing !== entry.id && hero && (
                      <button
                        className="cw-icon cw-img"
                        onClick={() => setEntryChampion(entry.id, null)}
                        disabled={spinning}
                        aria-label={t('Remove image', 'Убрать картинку')}
                        title={t('Remove image', 'Убрать картинку')}
                      >
                        <ImageOff size={14} />
                      </button>
                    )}
                    <button className="cw-icon cw-del" onClick={() => remove(entry.id)} disabled={spinning} aria-label={t('Remove', 'Удалить')}>
                      <X size={16} />
                    </button>
                    {picking === entry.id && (
                      <div className="cw-picker">
                        <input
                          autoFocus
                          value={pickQuery}
                          placeholder={t('Find a champion…', 'Найти чемпиона…')}
                          onChange={(e) => setPickQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              setPicking(null);
                            }
                            if (e.key === 'Enter' && pickMatches[0]) setEntryChampion(entry.id, pickMatches[0].champion.id);
                          }}
                          aria-label={t('Find a champion', 'Найти чемпиона')}
                        />
                        <SuggestionList matches={pickMatches} active={0} language={lang} onPick={(c) => setEntryChampion(entry.id, c.id)} />
                        {pickQuery.trim().length >= 2 && !pickMatches.length && <p className="mcoc-suggest-note">{t('No champion found', 'Чемпион не найден')}</p>}
                      </div>
                    )}
                  </m.li>
                );
              })}
            </AnimatePresence>
            {!count && <li className="cw-empty">{t('No entries yet. Add at least two.', 'Пока пусто. Добавьте хотя бы два пункта.')}</li>}
          </ol>

          <div className="cw-tools">
            <button onClick={shuffle} disabled={spinning || count < 2}>
              <Shuffle size={16} />
              <span>{t('Shuffle', 'Перемешать')}</span>
            </button>
            <button onClick={undo} disabled={spinning || !history.length} title={t('Undo (Ctrl/Cmd+Z)', 'Отменить (Ctrl/Cmd+Z)')}>
              <Undo2 size={16} />
              <span>{t('Undo', 'Отменить')}</span>
            </button>
            <label className="cw-toggle">
              <input type="checkbox" checked={state.removeWinner} onChange={(e) => patch({ removeWinner: e.target.checked })} disabled={spinning} />
              <i aria-hidden="true" />
              <span>{t('Remove winner after spin', 'Убирать победителя')}</span>
            </label>
          </div>
          <AnimatePresence>
            {toast && (
              <m.div
                key={toast.key}
                className="cw-toast"
                role="status"
                initial={motion ? { opacity: 0, y: 12 } : false}
                animate={{ opacity: 1, y: 0 }}
                exit={motion ? { opacity: 0, y: 8 } : undefined}
                transition={{ duration: 0.22 }}
              >
                <span>{toast.label}</span>
                <button onClick={undo}>
                  <Undo2 size={15} />
                  {t('Undo', 'Отменить')}
                </button>
                <button className="cw-toast-x" onClick={() => setToast(null)} aria-label={t('Dismiss', 'Закрыть')}>
                  <X size={14} />
                </button>
              </m.div>
            )}
          </AnimatePresence>
        </aside>

        <div className="cw-stage">
          <div className="cw-spot" aria-hidden="true" />
          <div className="cw-wheel-wrap" ref={wheelWrap} style={{ '--win': glow } as CSSProperties}>
            <div className="cw-glow" aria-hidden="true" />
            <div className="cw-floor" aria-hidden="true" />
            <RouletteWheel variant="custom" rotation={rotation} entries={wheelSlots.length ? wheelSlots : undefined} count={16} restRotation={rest} selectedIndex={winnerIndex} decorative={!slots.length} />
            <div className={`cw-win-ring ${result ? 'on' : ''}`} aria-hidden="true" />
          </div>
          <MetallicButton className="play-button cw-spin" onClick={spin} disabled={!canSpin}>
            <RotateCw className={spinning ? 'cw-spin-icon' : ''} />
            <span>{spinning ? t('SPINNING…', 'КРУТИМ…') : t('SPIN', 'КРУТИТЬ')}</span>
          </MetallicButton>
          {count >= MIN_SPIN_ENTRIES && !spinning && (
            <p className="cw-keys" aria-hidden="true">
              {t('or press', 'или нажмите')} <kbd>Enter</kbd>
            </p>
          )}
          {count < MIN_SPIN_ENTRIES && <p className="cw-need">{t('Add at least two entries to spin', 'Чтобы крутить, нужно минимум два пункта')}</p>}
        </div>
      </div>

      <AnimatePresence>
        {result && resultSlot && (
          <m.div
            className="cw-result-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setResult(null)}
          >
            <m.div
              className={`cw-result ${resultArt ? 'has-hero' : ''} ${resultArt?.mcoc ? 'has-mcoc' : ''}`}
              role="dialog"
              aria-live="assertive"
              aria-label={t('Result', 'Результат')}
              onClick={(e) => e.stopPropagation()}
              initial={motion ? { opacity: 0, scale: 0.6, y: 40 } : false}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={motion ? { type: 'spring', stiffness: 160, damping: 17 } : { duration: 0 }}
            >
              {motion && <i className="cw-flash" aria-hidden="true" />}
              {motion && <i className="cw-shock" aria-hidden="true" />}
              {motion && <Burst color={glow} />}
              {motion && <Burst color="#ff2e55" count={22} />}
              <img className="cw-result-rays" src={asset('art/rays.webp')} alt="" aria-hidden="true" />
              <m.span
                className="cw-winner-tag"
                initial={motion ? { opacity: 0, scale: 2.4, rotate: -8 } : false}
                animate={{ opacity: 1, scale: 1, rotate: -3 }}
                transition={motion ? { type: 'spring', stiffness: 420, damping: 18, delay: 0.12 } : { duration: 0 }}
              >
                {t('WINNER', 'ПОБЕДИТЕЛЬ')}
              </m.span>
              <span className="cw-result-kicker">{state.title.trim() || t('THE WHEEL CHOSE', 'РУЛЕТКА ВЫБРАЛА')}</span>
              <m.div
                className="cw-result-medal"
                initial={motion ? { opacity: 0, scale: 0.3, rotate: -40 } : false}
                animate={{ opacity: 1, scale: 1, rotate: 0 }}
                transition={motion ? { type: 'spring', stiffness: 170, damping: 14, delay: 0.05 } : { duration: 0 }}
              >
                <i className="cw-medal-ring" aria-hidden="true" />
                {resultArt?.mcoc ? (
                  <div className="cw-result-portrait cw-result-mcoc">
                    <img
                      decoding="async"
                      src={asset(resultArt.src)}
                      alt={result.text}
                      draggable={false}
                      onError={(e) => {
                        const img = e.currentTarget;
                        if (resultArt.fallback && !img.dataset.fallback) {
                          img.dataset.fallback = '1';
                          img.src = asset(resultArt.fallback);
                        }
                      }}
                    />
                  </div>
                ) : resultHero ? (
                  <div className="cw-result-portrait">
                    <img decoding="async" src={asset(resultHero.imagePath)} alt="" draggable={false} style={faceCropStyle(resultHero.imagePath, 1, 0.42)} />
                  </div>
                ) : (
                  <div className="cw-result-emblem" aria-hidden="true">
                    {monogram(result.text) || '★'}
                  </div>
                )}
              </m.div>
              <m.h2
                className="cw-result-text"
                data-text={result.text}
                initial={motion ? { opacity: 0, scale: 1.7, y: -10 } : false}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={motion ? { duration: 0.45, delay: 0.32, ease: [0.2, 1.4, 0.4, 1] } : { duration: 0 }}
              >
                {result.text}
              </m.h2>
              <div className="cw-result-actions">
                <MetallicButton className="play-button" onClick={spin}>
                  <RotateCw />
                  <span>{t('SPIN AGAIN', 'ЕЩЁ РАЗ')}</span>
                </MetallicButton>
                {!state.removeWinner && (
                  <button className="cw-ghost" onClick={removeResult}>
                    <Trash2 size={16} />
                    <span>{t('Remove from wheel', 'Убрать из рулетки')}</span>
                  </button>
                )}
                <button className="cw-ghost" onClick={() => setResult(null)}>
                  <X size={16} />
                  <span>{t('Close', 'Закрыть')}</span>
                </button>
              </div>
              {state.removeWinner && <p className="cw-result-note">{t('This entry leaves the wheel on the next spin', 'Этот пункт уйдёт из рулетки при следующем вращении')}</p>}
            </m.div>
          </m.div>
        )}
      </AnimatePresence>
    </section>
  );
}
