import type { PhoneLog } from './model'
import { voiceSpeedStats } from './voiceSpeed'

const seconds = (value: number | undefined) =>
  value === undefined
    ? '—'
    : (value / 1000).toLocaleString('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) + ' с'
const reasons: Record<string, string> = {
  waiting_for_output: 'Ожидают начала ответа',
  response_interrupted: 'Ответ прерван',
  local_vad_unavailable: 'Локальный VAD не запущен',
  local_segment_missing: 'VAD не выделил фразу',
  local_segment_unconfirmed: 'VAD не подтвердил речь',
  endpoint_after_server_stop: 'Не совпали отметки конца речи',
}

export function VoiceLatency({ logs }: { logs: PhoneLog[] }) {
  const stats = voiceSpeedStats(logs)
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
        Конец речи по локальному VAD → вывод звука браузером. real_ts в журнале — секунды.
      </p>
    </section>
  )
}
