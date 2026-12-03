import { useRef, useState } from 'react'
import { importVoiceScenarios, type VoiceScenario } from './importScenario'
export function ScenarioUpload({
  onLoad,
  disabled,
}: {
  onLoad: (scenario: VoiceScenario) => void
  disabled: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [scenarios, setScenarios] = useState<VoiceScenario[]>([])
  const [selected, setSelected] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [rehearseSemifinal, setRehearseSemifinal] = useState(false)
  return (
    <section className="voice-scenario-upload">
      <button className="secondary" disabled={disabled || loading} onClick={() => input.current?.click()}>
        {loading ? 'Читаю CSV…' : 'Загрузить свой сценарий'}
      </button>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        multiple
        hidden
        aria-label="CSV сценария"
        onChange={async (event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ''
          if (!files.length) return
          setLoading(true)
          setError('')
          setScenarios([])
          try {
            const names = new Set(files.map((file) => file.name.toLowerCase()))
            const required = ['orders.csv', 'feed_snapshots.csv', 'smart_notifications.csv']
            if (
              names.size !== files.length ||
              !required.every((name) => names.has(name)) ||
              [...names].some((name) => name !== 'zone_distances.csv' && !required.includes(name))
            )
              throw new Error(
                'Выберите orders.csv, feed_snapshots.csv, smart_notifications.csv и, если есть, zone_distances.csv.',
              )
            if (files.some((f) => f.size > 20 * 1024 * 1024))
              throw new Error('Максимальный размер одного CSV — 20 МБ.')
            const texts = await Promise.all(
              files.map(async (file) => [file.name.toLowerCase(), await file.text()]),
            )
            const parsed = importVoiceScenarios(Object.fromEntries(texts), rehearseSemifinal)
            setScenarios(parsed)
            setSelected(0)
            if (parsed.length === 1) onLoad(parsed[0])
          } catch (e) {
            setError(e instanceof Error ? e.message : 'Не удалось прочитать CSV.')
          } finally {
            setLoading(false)
          }
        }}
      />
      <p className="voice-hint">
        Выберите вместе orders.csv, feed_snapshots.csv, smart_notifications.csv и zone_distances.csv, если он
        есть в папке. Файлы обрабатываются в браузере.
      </p>
      <label>
        <input
          type="checkbox"
          checked={rehearseSemifinal}
          disabled={disabled || loading}
          onChange={(event) => setRehearseSemifinal(event.target.checked)}
        />{' '}
        Репетиция полуфинала · 10 минут без пауз
      </label>
      {scenarios.length > 1 && (
        <>
          <label>
            Смена сценария
            <select value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
              {scenarios.map((s, i) => (
                <option key={`${s.shiftId}:${s.driverId}`} value={i}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <button className="secondary" disabled={disabled} onClick={() => onLoad(scenarios[selected])}>
            Открыть выбранную смену
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="voice-hint">
          {error}
        </p>
      )}
    </section>
  )
}
