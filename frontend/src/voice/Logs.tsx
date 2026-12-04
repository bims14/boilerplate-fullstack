import { useState } from 'react'
import { ChevronLeft, Download, Settings2 } from 'lucide-react'
import type { PhoneState } from './model'
import { voiceDeliveryStats } from './voiceDelivery'
export function VoiceLogs({
  state,
  p95,
  samples,
  speechLatency,
  onDownload,
  onDownloadSemifinal,
  semifinalAudit,
  semifinalTestOnly = false,
}: {
  state: PhoneState
  p95: number | null
  samples: number
  speechLatency: number | null
  onDownload: () => void
  onDownloadSemifinal?: (team: string) => void
  semifinalAudit?: { rows: number; commands: number; replies: number; missingRealTs: number }
  semifinalTestOnly?: boolean
}) {
  const [kind, setKind] = useState('all'),
    [search, setSearch] = useState(''),
    [team, setTeam] = useState('')
  const delivery = voiceDeliveryStats(state.logs)
  const labels = {
    incoming: 'Новый заказ',
    command: 'Команда',
    assistant: 'Помощник',
    action: 'Действие',
    diagnostic: 'Диагностика',
  }
  const logs = state.logs.filter(
    (entry) =>
      (kind === 'all' || entry.kind === kind) &&
      `${entry.text} ${entry.orderId ?? ''} ${JSON.stringify(entry.details ?? {})}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  )
  return (
    <main className="voice-page voice-logs-page">
      <div className="voice-page-title">
        <div>
          <div className="eyebrow">СМАРТ-УВЕДОМЛЕНИЯ</div>
          <h1>Журнал и диагностика</h1>
          <p>Команды, действия, ответы пассажиров и ошибки текущего запуска.</p>
        </div>
        <nav className="voice-section-nav" aria-label="Разделы смарт-уведомлений">
          <a href="#voice" className="secondary">
            <ChevronLeft size={16} />К тестированию
          </a>
          <a href="#voice-settings" className="secondary">
            <Settings2 size={16} />
            Все настройки
          </a>
          <button className="primary" onClick={onDownload}>
            <Download size={16} />
            Скачать логи (JSON)
          </button>
        </nav>
      </div>
      {onDownloadSemifinal && (
        <form
          className="voice-section-nav panel"
          onSubmit={(event) => {
            event.preventDefault()
            onDownloadSemifinal(team)
          }}
        >
          {semifinalAudit && (
            <p className="voice-hint" role="status">
              Проверка log.csv: {semifinalAudit.commands} команд водителя, {semifinalAudit.replies} реплик
              помощника.
              {semifinalAudit.missingRealTs > 0
                ? ` Внимание: у ${semifinalAudit.missingRealTs} из ${semifinalAudit.rows} строк не измерено real_ts — проверьте доступность локального VAD перед отправкой.`
                : ' У всех строк заполнен real_ts.'}
            </p>
          )}
          {semifinalTestOnly && (
            <p className="voice-hint" role="alert">
              Это ускоренный тестовый прогон. Файл будет помечен TEST_ONLY и не подходит для отправки на
              оценку.
            </p>
          )}
          <label>
            Название команды <input required value={team} onChange={(event) => setTeam(event.target.value)} />
          </label>
          <button className="primary" disabled={!team.trim()}>
            <Download size={16} /> {semifinalTestOnly ? 'Скачать тестовый log.csv' : 'Скачать log.csv'}
          </button>
        </form>
      )}
      <div className="voice-diagnostic-summary">
        <article className="panel">
          <span>Средняя длина текстов реплик</span>
          <strong>{delivery.averageWords === undefined ? '—' : delivery.averageWords.toFixed(1)} слов</strong>
          <small>
            {delivery.utterances} озвучек · {delivery.estimatedTexts} оценок по сценарию ·{' '}
            {delivery.interrupted} прервано
          </small>
        </article>
        <article className="panel">
          <span>Команда → действие · p95</span>
          <strong>{p95 === null ? '—' : `${p95} мс`}</strong>
          <small>{samples} замеров · без времени распознавания</small>
        </article>
        <article className="panel">
          <span>До начала озвучки</span>
          <strong>{speechLatency === null ? '—' : `${speechLatency} мс`}</strong>
          <small>Включает получение аудио и запуск звука</small>
        </article>
        <article className="panel">
          <span>Журнал текущего запуска</span>
          <strong>{state.logs.length}</strong>
          <small>Скачайте перед сбросом или обновлением страницы</small>
        </article>
      </div>
      <section className="panel voice-journal-panel" aria-labelledby="voice-journal-title">
        <div className="voice-journal-toolbar">
          <h2 id="voice-journal-title">События</h2>
          <label>
            Тип события
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="all">Все события</option>
              {Object.entries(labels).map(([value, title]) => (
                <option key={value} value={value}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          <input
            aria-label="Поиск по журналу"
            placeholder="Команда, ошибка или ID заказа"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <p className="voice-hint">
          Найдено {logs.length} · показано {Math.min(logs.length, 250)} · экспорт включает до 5000 записей.
        </p>
        <div className="voice-journal" role="log" aria-label="Журнал голосового теста">
          {logs.slice(0, 250).map((entry) => (
            <article key={entry.id} className={entry.kind}>
              <time>
                {String(Math.floor(entry.at / 60)).padStart(2, '0')}:{String(entry.at % 60).padStart(2, '0')}
              </time>
              <div>
                <span>
                  {labels[entry.kind]}
                  {entry.orderId ? ` · #${entry.orderId}` : ''}
                </span>
                <p>{entry.text}</p>
                {entry.details && (
                  <details>
                    <summary>Детали</summary>
                    <pre>{JSON.stringify(entry.details, null, 2)}</pre>
                  </details>
                )}
              </div>
            </article>
          ))}
        </div>
        {!logs.length && <p className="voice-hint">Событий по выбранным условиям пока нет.</p>}
      </section>
    </main>
  )
}
