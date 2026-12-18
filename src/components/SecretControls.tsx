import { useSyncExternalStore } from 'react';
import { Eye, EyeOff, Flag, Zap } from 'lucide-react';
import { useShared } from '../app/useShared';
import { getLinkStatus, hostEnabled, isViewer, subscribeStatus } from '../app/obs';
import { armNext, hideNow, isSecret, showToViewers } from '../app/secret';
import { chatConfig, setChatConfig } from '../app/chat';
import type { GameSession } from '../domain/game';
import { sfx } from '../fx/sound';
import { SOLO } from '../app/solo';

/**
 * Tablet only, OBS mode on: what the stream sees of the hero.
 *  - "Hide new cards": every drawn card starts hidden from viewers, until switched off.
 *  - The visibility switch: shows / hides THIS hero on stream, as many times as the host likes.
 *    It always states what viewers see now and what a tap will do.
 *  - With chat guesses on: when the card opens for viewers (after the round / at the first right
 *    answer), one tap to switch.
 * `compact`: only the "next round" switch (mode select). `arm={false}`: no "next round" switch
 * (draw screen, where the visibility switch floats in a corner).
 */
export default function SecretControls({
  session,
  t,
  compact = false,
  arm = true,
  className = '',
}: {
  session: GameSession | null;
  t: (en: string, ru: string) => string;
  compact?: boolean;
  arm?: boolean;
  className?: string;
}) {
  // re-render on any change of the shared secret state / link
  const [armed] = useShared('hide.next', false),
    [chatOn] = useShared('chat.on', false),
    [reveal] = useShared<'end' | 'first'>('chat.reveal', chatConfig().reveal);
  useShared<string[]>('hide.ids', []);
  useShared<string[]>('hide.open', []);
  useSyncExternalStore(subscribeStatus, getLinkStatus);
  if (isViewer || (!hostEnabled() && !SOLO)) return null;
  const hero = compact ? null : (session?.character ?? null),
    secret = !!hero && isSecret(hero, session, chatOn);
  if (!arm && !hero) return null;
  const toggleVisibility = () => {
    if (!hero) return;
    sfx.click();
    if (secret) showToViewers(hero.id);
    else hideNow(hero.id);
  };
  return (
    <div className={`secret-controls row ${compact ? 'compact' : ''} ${className}`}>
      {arm && (
        <button
          type="button"
          className={`secret-arm ${armed ? 'on' : ''}`}
          aria-pressed={armed}
          title={armed ? t('Every new card is hidden from viewers. Tap to stop.', 'Каждая новая карта скрыта от зрителей. Нажми, чтобы выключить.') : t('Hide every new card from viewers until you turn it off', 'Скрывать каждую новую карту от зрителей, пока не выключишь')}
          onClick={() => armNext(!armed)}
        >
          <i aria-hidden="true">{armed ? <EyeOff size={15} /> : <Eye size={15} />}</i>
          <span className="sa-long">{armed ? t('New cards: hidden', 'Новые карты: скрыты') : t('Hide new cards', 'Скрывать новые карты')}</span>
          <span className="sa-short">{armed ? t('Hidden: on', 'Скрытие: вкл') : t('Hide cards', 'Скрывать карты')}</span>
          <b className="secret-switch" aria-hidden="true" />
        </button>
      )}
      {hero && (
        <button
          type="button"
          className={`secret-vis ${secret ? 'is-hidden' : 'is-shown'}`}
          aria-pressed={!secret}
          title={SOLO ? (secret ? t('The hero is hidden', 'Герой скрыт') : t('The hero is shown', 'Герой открыт')) : secret ? t('Viewers do not see this hero', 'Зрители не видят этого героя') : t('Viewers see this hero', 'Зрители видят этого героя')}
          onClick={toggleVisibility}
        >
          <span className="sv-state">
            {secret ? <EyeOff size={13} /> : <Eye size={13} />} {SOLO ? (secret ? t('hero: hidden', 'герой: скрыт') : t('hero: shown', 'герой: открыт')) : secret ? t('viewers: hidden', 'зрители: скрыт') : t('viewers: shown', 'зрители: виден')}
          </span>
          <span className="sv-action">{secret ? t('SHOW', 'ПОКАЗАТЬ') : t('HIDE', 'СКРЫТЬ')}</span>
        </button>
      )}
      {hero && chatOn && arm && (
        <button
          type="button"
          className={`secret-mode ${reveal}`}
          title={t('When the card opens for viewers (chat guesses)', 'Когда карточка открывается зрителям (игра с чатом)')}
          onClick={() => {
            sfx.click();
            setChatConfig({ reveal: reveal === 'first' ? 'end' : 'first' });
          }}
        >
          <span className="sv-state">{t('card opens', 'карта откроется')}</span>
          <span className="sv-action">
            {reveal === 'first' ? <Zap size={13} /> : <Flag size={13} />} {reveal === 'first' ? t('AT 1ST ANSWER', 'ПРИ 1-М ОТВЕТЕ') : t('AFTER ROUND', 'ПОСЛЕ РАУНДА')}
          </span>
        </button>
      )}
    </div>
  );
}
