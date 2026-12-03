import type { PhoneLog } from './model'
import { voiceSpeedStats } from './voiceSpeed'
import { voiceDeliveryStats } from './voiceDelivery'

const seconds = (value: number | undefined) =>
  value === undefined
    ? '—'
    : (value / 1000).toLocaleString('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) + ' с'
const reasons: Record<string, string> = {
  waiting_for_output: 'Ожидают начала ответа',
  response_interrupted: 'Ответ прерван',
  playback_cancelled: 'Ответ отменён до замера',
  browser_tts_error: 'Ошибка браузерной озвучки',
  browser_tts_unavailable: 'Браузерная озвучка недоступна',
  tts_provider_error: 'Ошибка сервиса озвучки',
  empty_audio_response: 'В ответе нет слышимого аудио',
  local_vad_unavailable: 'Локальный VAD не запущен',
  local_segment_missing: 'VAD не выделил фразу',
  local_segment_unconfirmed: 'VAD не подтвердил речь',
  endpoint_after_server_stop: 'Не совпали отметки конца речи',
}

export function VoiceLatency({ logs }: { logs: PhoneLog[] }) {
  const stats = voiceSpeedStats(logs)
  const delivery = voiceDeliveryStats(logs)
  return (
    <section className="voice-latency" aria-labelledby="voice-latency-title">
      <h2 id="voice-latency-title">real_ts · Яндекс</h2>
      <div className="voice-latency-total">
        <span>Конец фразы → начало ответа</span>
        <strong>{seconds(stats.last)}</strong>
      </div>
      <p className="voice-latency-summary">
        Медиана real_ts: {seconds(stats.median)} · замеров: {stats.count}
      </p>
      {Object.entries(stats.missingReasons).map(([reason, count]) => (
        <p key={reason} className="voice-hint">
          {reasons[reason] ?? 'Причина отсутствия замера неизвестна'}: {count}.
        </p>
      ))}
      <p className="voice-hint">
        Конец речи по локальному VAD → начало воспроизведения голоса Яндекса. real_ts в журнале — секунды.
      </p>
      <p className="voice-latency-summary">
        Средняя длина текстов реплик:{' '}
        {delivery.averageWords === undefined
          ? '—'
          : delivery.averageWords.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}{' '}
        слов · озвучек: {delivery.utterances}.
      </p>
      <p className="voice-hint">
        Полных транскриптов: {delivery.confirmedTexts}; текстов синтеза: {delivery.synthesizedTexts}; оценок
        по сценарию: {delivery.estimatedTexts}; прервано: {delivery.interrupted}. Устаревших озвучек в
        журнале: {delivery.staleAnnouncements}.
      </p>
    </section>
  )
}
