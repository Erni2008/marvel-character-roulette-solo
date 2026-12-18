import { useCallback, useEffect, useRef, useState } from 'react';
import { CLASS_INFO, heroClass } from '../domain/heroClass';
import HeldTray from '../components/HeldTray';
import { HOLD_SLOTS } from '../domain/game';
import { ArrowRight, Check, Clock3, Flag, Pause, Play, Settings2, X } from 'lucide-react';
import { motion as m } from 'motion/react';
import { takeResumeClock, useGame } from '../app/Store';
import { characterName, characterSubName, deckRemaining, roundKey } from '../domain/game';
import { useCountdown } from '../hooks/useCountdown';
import type { CSSProperties } from 'react';
import { Burst, CharacterCard, MetallicButton } from '../components/Cinematic';
import { identity } from '../domain/identity';
import { sfx } from '../fx/sound';
import { useShared } from '../app/useShared';
import { hostNow, isViewer } from '../app/obs';
import { SOLO } from '../app/solo';
import ChatHud from '../components/ChatHud';
import SecretControls from '../components/SecretControls';
import ChatChip from '../components/ChatChip';
import { isHidden } from '../domain/mystery';
const rise = {
  hide: { opacity: 0, y: 22 },
  show: { opacity: 1, y: 0, transition: { type: 'spring' as const, stiffness: 170, damping: 20 } },
};
export default function Guess() {
  const game = useGame(),
    { session: live, settings, t, settle, advance, saveElapsed, openSettings, motion } = game,
    snapshot = useRef(live!);
  if (live && roundKey(live) === roundKey(snapshot.current)) snapshot.current = live;
  const s = snapshot.current,
    key = roundKey(s),
    isSettled = s.phase === 'settled';
  const expire = useCallback(() => {
    settle('timeout', 0, key);
  }, [settle, key]);
  const save = useCallback((value: number, running: boolean) => saveElapsed(value, key, running), [saveElapsed, key]);
  // a timer that was running when the app went away has kept running since then
  const [resume] = useState(() => ({
    elapsed: s.elapsed + (s.runningAt && !isSettled ? Math.max(0, Date.now() - s.runningAt) : 0),
    running: !!s.runningAt && !isSettled,
  }));
  const timer = useCountdown(s.duration, resume.elapsed, expire, save, resume.running);
  const remaining = () => Math.max(0, s.duration - Math.floor(timer.measure() / 1000));
  const correct = useCallback(() => {
    timer.pause();
    settle('correct', remaining(), key);
  }, [timer, settle, key]);
  // per hero, not per round: after "Later" the next hero has the same round number
  // (and per draw: a hero put aside and brought back is a fresh start for this screen)
  const uiKey = `${key}:${s.draw ?? 0}:${s.character?.id ?? ''}`;
  const [exit, setExit] = useShared<null | 'miss' | 'later'>(`guess.exit:${uiKey}`, null);
  // OBS mirror: the 'not guessed' sound is played by the tablet's action, so play it here on the mirrored exit
  useEffect(() => {
    if (isViewer && exit === 'miss') sfx.fail();
  }, [exit]);
  const skip = useCallback(() => {
    if (exit) return;
    timer.pause();
    const rem = remaining();
    setExit('miss');
    sfx.fail();
    setTimeout(() => {
      if (settle('skipped', rem, key)) advance();
    }, motion ? 520 : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timer, settle, advance, key, exit, motion]);
  const later = useCallback(() => {
    if (exit || isSettled) return;
    timer.pause();
    setExit('later');
    const spentMs = timer.measure();
    setTimeout(() => game.postpone(spentMs), motion ? 560 : 0);
  }, [exit, isSettled, timer, game, motion]);
  const next = useCallback(() => {
    timer.pause();
    advance('passed', remaining());
  }, [timer, advance]);
  // back from the settings: the clock was running before, so it runs again right away
  useEffect(() => {
    if (!isViewer && takeResumeClock() && !isSettled && !timer.running) timer.toggle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const autoStarted = useRef(false);
  useEffect(() => {
    if (game.modal) {
      autoStarted.current = true;
      return;
    }
    const id = setTimeout(() => {
      if (!autoStarted.current && !s.elapsed && !s.runningAt && !isSettled) {
        autoStarted.current = true;
        timer.toggle();
      }
    }, 80);
    return () => clearTimeout(id);
  }, [timer.toggle, s.elapsed, isSettled, game.modal]);
  useEffect(() => {
    if (isSettled) timer.pause();
  }, [isSettled, timer.pause]);
  useEffect(() => {
    const primary = () => (isSettled ? next() : timer.toggle());
    window.addEventListener('roulette:primary', primary);
    window.addEventListener('roulette:toggle', timer.toggle);
    window.addEventListener('roulette:finish', correct);
    window.addEventListener('roulette:skip', skip);
    window.addEventListener('roulette:later', later);
    return () => {
      window.removeEventListener('roulette:primary', primary);
      window.removeEventListener('roulette:toggle', timer.toggle);
      window.removeEventListener('roulette:finish', correct);
      window.removeEventListener('roulette:skip', skip);
      window.removeEventListener('roulette:later', later);
    };
  }, [isSettled, next, timer.toggle, correct, skip, later]);
  // OBS mirror: the clock follows the tablet's saved time (tablet's wall clock, offset-corrected)
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!isViewer || !s.runningAt || isSettled) return;
    const id = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [s.runningAt, isSettled]);
  const mirrorSeconds = Math.floor((s.elapsed + (s.runningAt ? Math.max(0, hostNow() - s.runningAt) : 0)) / 1000),
    running = isViewer ? !!s.runningAt && !isSettled : timer.running;
  const shown = isSettled ? s.remaining : timer.remaining;
  useEffect(() => {
    /* stopwatch: no countdown beeps */
  }, []);
  // no time limit: the clock just counts how long this hero has taken (h:mm:ss past an hour)
  const spent = isSettled ? s.duration - shown : isViewer ? mirrorSeconds : timer.seconds,
    clock =
      spent >= 3600
        ? `${Math.floor(spent / 3600)}:${String(Math.floor(spent / 60) % 60).padStart(2, '0')}:${String(spent % 60).padStart(2, '0')}`
        : `${Math.floor(spent / 60)}:${String(spent % 60).padStart(2, '0')}`;
  useEffect(() => {
    if (!isSettled) return;
    if (s.outcome === 'correct') sfx.correct();
    else if (s.outcome === 'timeout') sfx.fail();
  }, [isSettled, s.outcome]);
  const id = identity(s.character);
  const cls = heroClass(s.character),
    [hintOpen, setHintOpen] = useShared(`guess.hint:${uiKey}`, false);
  const outcomeText =
    s.outcome === 'correct'
      ? t('CORRECT!', 'ВЕРНО!')
      : s.outcome === 'timeout'
        ? t('TIME’S UP', 'ВРЕМЯ ВЫШЛО')
        : t('ROUND COMPLETE', 'РАУНД ЗАВЕРШЁН');
  const name = s.character ? characterName(s.character, settings.language) : '';
  // chat guesses on stream: the hero stays a mystery until the round is decided, then flips open
  const [chatOn] = useShared('chat.on', false);
  const masked = isHidden(s.character),
    wasMasked = useRef(masked);
  const unveil = wasMasked.current && !masked;
  const [unveiling, setUnveiling] = useState(false);
  useEffect(() => {
    wasMasked.current = masked;
    if (!unveil) return;
    sfx.flip();
    setUnveiling(true);
    const id = setTimeout(() => setUnveiling(false), 1600);
    return () => clearTimeout(id);
  }, [masked, unveil]);
  return (
    <section
      className={`guess-screen reference-screen ${isSettled ? `outcome-${s.outcome}` : ''} ${(isViewer || SOLO) && chatOn ? 'with-chat' : ''}`}
      style={{ '--a': id.a, '--b': id.b, '--glow': id.glow } as CSSProperties}
      aria-labelledby="selected-name"
    >
      <div className="guess-aura" aria-hidden="true" />
      <header className="guess-header">
        <button
          type="button"
          className="round-badge"
          aria-label={t(`Round ${s.round}. Pause and open game menu`, `Раунд ${s.round}. Пауза и меню игры`)}
          onClick={() => {
            timer.pause();
            game.setModal('leave');
          }}
        >
          <span className="rb-label">{t('ROUND', 'РАУНД')}</span>
          <span className="rb-value">
            {s.round}
          </span>
        </button>
        <div className="score-hud" aria-label={t('Score', 'Счёт')}>
          <span className="sc-hit"><Check size={15} /> {s.records.filter((r) => r.outcome === 'correct').length}</span>
          <span className="sc-miss"><X size={15} /> {s.records.filter((r) => r.outcome !== 'correct').length}</span>
          <span className="sc-deck">{t('LEFT IN DECK', 'ОСТАЛОСЬ')} {deckRemaining(game.characters, s.used ?? [])}</span>
        </div>
        {!isViewer && !SOLO && <ChatChip roundKey={key} settled={isSettled} hero={s.character} t={t} />}
        {!settings.stream && (
          <button className="guess-settings" aria-label={t('Game settings', 'Настройки игры')} onClick={openSettings}>
            <Settings2 size={18} />
          </button>
        )}
      </header>
      <div className="guess-character">
        <m.div
          className={`guess-card-wrap ${exit === 'miss' ? 'is-miss' : ''}`}
          initial={motion ? { scale: 0.94, y: 30, opacity: 0 } : false}
          animate={
            exit === 'later'
              ? { x: '45vw', y: '-42vh', scale: 0.18, opacity: 0 }
              : exit === 'miss'
                ? { x: [0, -18, 16, -10, 6, 0], scale: 1, y: 0 }
                : isSettled && s.outcome === 'correct'
                  ? { scale: 1.03, y: -10, x: 0, opacity: 1 }
                  : { scale: 1, y: 0, x: 0, opacity: 1 }
          }
          transition={exit === 'later' ? { duration: 0.55, ease: [0.6, 0, 0.8, 0.4] } : exit === 'miss' ? { duration: 0.45 } : { type: 'spring', stiffness: 110, damping: 16 }}
        >
          <div className={`guess-card-float ${motion && !isSettled && !exit ? 'on' : ''}`}>
            <m.div
              key={masked ? 'mystery' : 'hero'}
              className="guess-unveil"
              initial={motion && unveil ? { rotateY: -90, scale: 1.08 } : false}
              animate={{ rotateY: 0, scale: 1 }}
              transition={{ duration: 0.55, ease: [0.2, 0.9, 0.3, 1.2] }}
            >
              <CharacterCard front character={s.character} />
            </m.div>
          </div>
          {isSettled && s.outcome === 'correct' && <i className="guess-win-glow" aria-hidden="true" />}
        </m.div>
        {isSettled && s.outcome === 'correct' && motion && <i className="guess-win-flash" aria-hidden="true" />}
        {unveiling && motion && (
          <>
            <i className="secret-unveil-flash" aria-hidden="true" />
            <Burst color="#c9a8ff" count={40} />
          </>
        )}
        {(isViewer || SOLO) && masked && (
          <m.span className="secret-pill" initial={motion ? { opacity: 0, y: -10 } : false} animate={{ opacity: 1, y: 0 }}>
            <i aria-hidden="true">🔒</i> {t('SECRET HERO', 'СЕКРЕТНЫЙ ГЕРОЙ')}
          </m.span>
        )}
        {isSettled && (
          <m.div
            className="answer-feedback metallic-title"
            initial={motion ? { opacity: 0, scale: 1.8, rotate: -14 } : false}
            animate={{ opacity: 1, scale: 1, rotate: -8 }}
            transition={{ type: 'spring', stiffness: 260, damping: 18 }}
          >
            <span className="outcome-seal">{s.outcome === 'correct' ? <Check /> : <X />}</span>
            <span>{outcomeText}</span>
          </m.div>
        )}
        {isSettled && s.outcome === 'correct' && motion && <Burst color="#2fe38a" count={36} />}
      </div>
      {(isViewer || SOLO) && <ChatHud roundKey={key} settled={isSettled} t={t} motion={motion} />}
      <m.div className="guess-panel hud-panel" initial={motion ? "hide" : false} animate="show" variants={{ show: { transition: { staggerChildren: 0.07, delayChildren: 0.12 } } }}>
        <i className="hud-corner tl" /><i className="hud-corner tr" /><i className="hud-corner bl" /><i className="hud-corner br" />
        <m.div variants={rise} className="answer-nameplate" aria-label={t('Answer for verification', 'Ответ для проверки')}>
          <span>{t('GUESS THE CHARACTER!', 'УГАДАЙ ПЕРСОНАЖА!')}</span>
          <m.strong id="selected-name" initial={motion ? { opacity: 0, x: 40 } : false} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.7, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}>
            {name}
          </m.strong>
          {characterSubName(s.character, settings.language) && <small>{characterSubName(s.character, settings.language)}</small>}
        </m.div>
        {cls && (
          <m.button
            variants={rise}
            className={`class-hint ${hintOpen ? 'open' : ''}`}
            style={{ '--cls': CLASS_INFO[cls].color } as CSSProperties}
            onClick={() => setHintOpen(!hintOpen)}
            aria-expanded={hintOpen}
          >
            {hintOpen ? (
              <m.span key="open" initial={motion ? { rotateX: 90, opacity: 0 } : false} animate={{ rotateX: 0, opacity: 1 }}>
                <i>{CLASS_INFO[cls].icon}</i> {t('CLASS', 'КЛАСС')}: <b>{t(CLASS_INFO[cls].en, CLASS_INFO[cls].ru).toUpperCase()}</b>
              </m.span>
            ) : (
              <span>💡 {t('HINT: SHOW CLASS', 'ПОДСКАЗКА: ПОКАЗАТЬ КЛАСС')}</span>
            )}
          </m.button>
        )}
        {!isViewer && (
          <m.div variants={rise}>
            <SecretControls session={s} t={t} />
          </m.div>
        )}
        <m.div variants={rise} className="guess-timer">
          <button className={`stopwatch ${running ? 'is-running' : ''} ${isSettled ? 'is-settled' : ''}`} onClick={timer.toggle} disabled={isSettled} aria-label={running ? t('Pause', 'Пауза') : t('Resume', 'Продолжить')}>
            <span className="sw-label">{isSettled ? t('GUESSED IN', 'УГАДАНО ЗА') : t('TIME ON THIS HERO', 'ВРЕМЯ НА ГЕРОЯ')}</span>
            <span className="sw-time" role="timer">{clock}</span>
            {!isSettled && <span className="sw-icon">{running ? <Pause size={14} /> : <Play size={14} />}</span>}
          </button>
          <button className="finish-session" onClick={() => { timer.pause(); game.finish(isSettled ? s.remaining : remaining()); }}>
            <Flag size={14} /> {t('FINISH & RESULTS', 'ЗАВЕРШИТЬ И ИТОГИ')}
          </button>
        </m.div>
        <m.div variants={rise} className="held-row">
          <HeldTray
            held={s.held ?? []}
            t={t}
            motion={motion}
            onOpen={() => timer.pause()}
            onResume={(heroId) => game.resumeHeld(heroId, timer.measure())}
          />
          {/* phones: the timer moves into the header and its "finish" button with it — this one stays */}
          <button
            type="button"
            className="finish-mobile"
            onClick={() => {
              timer.pause();
              game.finish(isSettled ? s.remaining : remaining());
            }}
          >
            <Flag size={15} /> {t('RESULTS', 'ИТОГИ')}
          </button>
        </m.div>
        <m.div variants={rise} className="guess-controls">
          <MetallicButton tone="red" shape="tile" className="remove-control wrong-control" onClick={skip} disabled={isSettled} aria-label={t('Not guessed', 'Не угадал')}>
            <X />
            <span>{t('NOT GUESSED', 'НЕ УГАДАЛ')}</span>
          </MetallicButton>
          <MetallicButton tone="silver" shape="tile" className="later-tile" onClick={later} disabled={isSettled || (s.held?.length ?? 0) >= HOLD_SLOTS} aria-label={t('Come back later', 'Вернуться позже')}>
            <Clock3 />
            <span>{t('LATER', 'ПОЗЖЕ')}</span>
          </MetallicButton>
          <MetallicButton tone="green" shape="tile" className="correct-control" onClick={correct} disabled={isSettled} aria-label={t('Correct answer', 'Верный ответ')}>
            <Check />
            <span>{t('CORRECT', 'ВЕРНО')}</span>
          </MetallicButton>
          <MetallicButton tone={isSettled ? 'gold' : 'silver'} shape="tile" className={isSettled ? 'next-ready' : ''} onClick={next} aria-label={t('Next round', 'Следующий раунд')}>
            <ArrowRight />
            <span>{t('NEXT', 'ДАЛЕЕ')}</span>
          </MetallicButton>
        </m.div>
      </m.div>
    </section>
  );
}
