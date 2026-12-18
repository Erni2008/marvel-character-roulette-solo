import { useEffect, useRef, useState } from 'react';
import { CRYSTAL_INTROS, REVEALS, REVEAL_BGS, RevealFx, getRevealBg, randomReveal, setRevealBg } from '../components/RevealFx';
import type { CrystalIntroId, RevealBgPref, RevealId } from '../components/RevealFx';
import type { CSSProperties } from 'react';
import { ArrowLeft, Download, Maximize, Upload } from 'lucide-react';
import { isFullBody } from '../domain/fullBody';
import { CRYSTAL_SOUNDS, getCrystalSound, setCrystalSound, soundCheck } from '../fx/sound';
import type { CrystalSoundId } from '../fx/sound';
import { useGame } from '../app/Store';
import { CinematicPanel, MetallicButton } from '../components/Cinematic';
import ObsPanel from '../components/ObsPanel';
import { SOLO } from '../app/solo';
import ChatPanel from '../components/ChatPanel';
import type { Settings as SettingsType } from '../domain/settings';
export default function Settings() {
  const { settings: s, update, t, back, setModal, importSettings, setToast, characters } = useGame(),
    input = useRef<HTMLInputElement>(null),
    [demo, setDemo] = useState<{ v: RevealId; n: number; intro?: CrystalIntroId } | null>(null),
    demoHero = useRef(characters[0]),
    [revealBg, setBg] = useState<RevealBgPref>(getRevealBg),
    [crystalSound, setCs] = useState<CrystalSoundId>(getCrystalSound);
  useEffect(() => {
    void import('../components/revealGL').then((m) => m.warmupRevealGL(['crystals/basic.webp', 'crystals/titan.webp'].map((x) => import.meta.env.BASE_URL + x)));
  }, []);
  const playDemo = (v: RevealId, intro?: CrystalIntroId) => {
    const pool = characters.filter((c) => c.enabled && isFullBody(c.imagePath));
    demoHero.current = pool[Math.floor(Math.random() * pool.length)] ?? characters[0];
    setDemo((d) => ({ v, n: (d?.n ?? 0) + 1, intro }));
  };
  const range = (
    label: string,
    k: 'scale' | 'intensity' | 'master' | 'music' | 'effects' | 'safeMargin',
    min = 0,
    max = 1,
    step = 0.01,
  ) => (
    <label className="settings-range" key={k}>
      <span>
        {label}
        <output>{k === 'safeMargin' ? `${s[k]}%` : `${Math.round(s[k] * 100)}%`}</output>
      </span>
      <input
        type="range"
        style={{ '--range-progress': `${((s[k] - min) / (max - min)) * 100}%` } as CSSProperties}
        min={min}
        max={max}
        step={step}
        value={s[k]}
        onChange={(e) => update({ [k]: Number(e.target.value) })}
      />
    </label>
  );
  const toggle = (label: string, k: 'reducedMotion' | 'highContrast' | 'largerText' | 'stream') => (
    <label className="settings-toggle" key={k}>
      <span>{label}</span>
      <input type="checkbox" checked={s[k]} onChange={(e) => update({ [k]: e.target.checked })} />
      <i />
    </label>
  );
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.documentElement.requestFullscreen)
        await document.documentElement.requestFullscreen();
      else setModal('install');
    } catch {
      setToast(
        t(
          'Use the installed app for fullscreen on this device.',
          'Для полного экрана установите приложение.',
        ),
      );
    }
  }
  function exportPrefs() {
    const url = URL.createObjectURL(
        new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' }),
      ),
      a = document.createElement('a');
    a.href = url;
    a.download = 'character-roulette-settings.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="utility-screen settings-screen">
      <header className="utility-header page-head">
        <MetallicButton
          tone="silver"
          shape="tile"
          className="back-control"
          aria-label={t('Back', 'Назад')}
          onClick={back}
        >
          <ArrowLeft />
        </MetallicButton>
        <div className="page-title">
          <h1 className="metallic-title">{t('SETTINGS', 'НАСТРОЙКИ')}</h1>
          <p>{t('Game, screen, stream and sound', 'Игра, экран, трансляция и звук')}</p>
        </div>
      </header>
      <div className="settings-columns">
        <CinematicPanel>
          <h2 className="metallic-title">{t('GAMEPLAY', 'ИГРА')}</h2>
          <label className="settings-field">
            <span>{t('DEFAULT SELECTION', 'СПОСОБ ВЫБОРА')}</span>
            <select
              value={s.method}
              onChange={(e) => update({ method: e.target.value as SettingsType['method'] })}
            >
              <option value="card">{t('Card Draw', 'Карта')}</option>
              <option value="roulette">{t('Roulette', 'Рулетка')}</option>
            </select>
          </label>
          <label className="settings-field">
            <span>{t('LANGUAGE', 'ЯЗЫК')}</span>
            <select
              value={s.language}
              onChange={(e) => update({ language: e.target.value as 'en' | 'ru' })}
            >
              <option value="en">English</option>
              <option value="ru">Русский</option>
            </select>
          </label>
        </CinematicPanel>
        <CinematicPanel>
          <h2 className="metallic-title">{t('DISPLAY & ACCESSIBILITY', 'ЭКРАН И ДОСТУПНОСТЬ')}</h2>
          {toggle(t('Reduced motion', 'Уменьшение движения'), 'reducedMotion')}
          {toggle(t('High contrast', 'Высокая контрастность'), 'highContrast')}
          {toggle(t('Larger text', 'Крупный текст'), 'largerText')}
          <label className="settings-field">
            <span>{t('GRAPHICS QUALITY', 'КАЧЕСТВО ГРАФИКИ')}</span>
            <select
              value={s.quality}
              onChange={(e) => update({ quality: e.target.value as SettingsType['quality'] })}
            >
              <option value="auto">{t('Adaptive', 'Адаптивное')}</option>
              <option value="high">{t('High', 'Высокое')}</option>
              <option value="low">{t('Battery-friendly', 'Экономия заряда')}</option>
            </select>
          </label>
          {range(t('Interface scale', 'Масштаб текста'), 'scale', 0.85, 1.2)}
          {range(t('Animation intensity', 'Интенсивность анимации'), 'intensity')}
          <MetallicButton tone="blue" onClick={fullscreen}>
            <Maximize />
            {t('FULLSCREEN', 'ПОЛНЫЙ ЭКРАН')}
          </MetallicButton>
        </CinematicPanel>
        {!SOLO && (
        <CinematicPanel>
          <h2 className="metallic-title">{t('OBS STREAM', 'ТРАНСЛЯЦИЯ В OBS')}</h2>
          <p>
            {t(
              'The tablet sends the game straight into OBS. The streamer has nothing on his monitors to peek at.',
              'Планшет передаёт игру прямо в OBS. У стримера на мониторах игры нет, подсмотреть героя негде.',
            )}
          </p>
          <ObsPanel t={t} />
        </CinematicPanel>
        )}
        <CinematicPanel>
          <h2 className="metallic-title">{t('CHAT GUESSES', 'ИГРА С ЧАТОМ')}</h2>
          <p>
            {t(
              'Viewers guess the hero in the YouTube chat, against the streamer. Needs OBS mode.',
              'Зрители угадывают героя в чате YouTube наперегонки со стримером. Работает вместе с режимом OBS.',
            )}
          </p>
          <ChatPanel t={t} />
        </CinematicPanel>
        <CinematicPanel>
          <h2 className="metallic-title">{t('REVEAL ANIMATIONS', 'АНИМАЦИИ РАСКРЫТИЯ')}</h2>
          <p>{t('A random one plays every time a hero is revealed. Tap to preview:', 'При раскрытии героя каждый раз играет случайная. Нажми, чтобы проверить:')}</p>
          <div className="reveal-bg-pick" role="radiogroup" aria-label={t('Reveal background', 'Фон раскрытия')}>
            <span>{t('BACKGROUND', 'ФОН')}</span>
            {[{ id: 'random', en: 'Random', ru: 'Случайно' } as const, ...REVEAL_BGS].map((b) => (
              <button
                key={b.id}
                role="radio"
                aria-checked={revealBg === b.id}
                className={revealBg === b.id ? 'on' : ''}
                onClick={() => {
                  setRevealBg(b.id);
                  setBg(b.id);
                  playDemo(randomReveal());
                }}
              >
                {t(b.en, b.ru)}
              </button>
            ))}
          </div>
          <div className="reveal-bg-pick" role="group" aria-label={t('Crystal opening', 'Открытие кристалла')}>
            <span>{t('CRYSTAL', 'КРИСТАЛЛ')}</span>
            {CRYSTAL_INTROS.map((c) => (
              <button key={c.id} onClick={() => playDemo(randomReveal(), c.id)}>
                {t(c.en, c.ru)}
              </button>
            ))}
          </div>
          <div className="reveal-bg-pick" role="radiogroup" aria-label={t('Crystal sound', 'Звук кристалла')}>
            <span>{t('CRYSTAL SOUND', 'ЗВУК КРИСТАЛЛА')}</span>
            {CRYSTAL_SOUNDS.map((c) => (
              <button
                key={c.id}
                role="radio"
                aria-checked={crystalSound === c.id}
                className={crystalSound === c.id ? 'on' : ''}
                onClick={() => {
                  setCrystalSound(c.id);
                  setCs(c.id);
                  playDemo(randomReveal());
                }}
              >
                {t(c.en, c.ru)}
              </button>
            ))}
          </div>
          <div className="reveal-bg-pick" style={{ marginBottom: 4 }}>
            <span>{t('HERO ENTRANCE', 'ПОЯВЛЕНИЕ ГЕРОЯ')}</span>
          </div>
          <div className="reveal-test-grid">
            {REVEALS.map((r, i) => (
              <button key={r.id} className="reveal-test-btn" onClick={() => playDemo(r.id)}>
                <b>{i + 1}</b> {t(r.en, r.ru)}
              </button>
            ))}
            <button className="reveal-test-btn random" onClick={() => playDemo(randomReveal())}>
              🎲 {t('Random', 'Случайная')}
            </button>
          </div>
        </CinematicPanel>
        <CinematicPanel>
          <h2 className="metallic-title">{t('AUDIO', 'ЗВУК')}</h2>
          <p>
            {t(
              'Wheel ticks, card shuffles, the reveal sting and answer sounds.',
              'Щелчки колеса, тасование карт, раскрытие героя и звуки ответа.',
            )}
          </p>
          {range(t('Master volume', 'Общая громкость'), 'master')}
          {range(t('Sound effects', 'Эффекты'), 'effects')}
          <h3 className="sound-check-title">{t('Sound check', 'Прослушать звуки')}</h3>
          <div className="reveal-test-grid">
            {soundCheck.map((x) => (
              <button key={x.id} className="reveal-test-btn" onClick={x.play}>
                ▶ {t(x.en, x.ru)}
              </button>
            ))}
          </div>
        </CinematicPanel>
      </div>
      <div className="preference-actions">
        <MetallicButton tone="blue" onClick={exportPrefs}>
          <Download />
          {t('EXPORT', 'ЭКСПОРТ')}
        </MetallicButton>
        <MetallicButton tone="blue" onClick={() => input.current?.click()}>
          <Upload />
          {t('IMPORT', 'ИМПОРТ')}
        </MetallicButton>
        <input
          className="visually-hidden"
          ref={input}
          type="file"
          accept="application/json,.json"
          aria-label={t('Import preferences file', 'Импорт настроек')}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) {
              try {
                if (file.size > 100000) throw Error();
                importSettings(JSON.parse(await file.text()));
              } catch {
                setToast(
                  t(
                    'Invalid preferences file. Nothing changed.',
                    'Некорректный файл. Настройки не изменены.',
                  ),
                );
              }
              e.target.value = '';
            }
          }}
        />
      </div>
      <MetallicButton onClick={back}>{t('DONE', 'ГОТОВО')}</MetallicButton>
      {demo && (
        <RevealFx key={demo.n} variant={demo.v} intro={demo.intro} character={demoHero.current} language={s.language} onDone={() => setDemo(null)} />
      )}
    </section>
  );
}
