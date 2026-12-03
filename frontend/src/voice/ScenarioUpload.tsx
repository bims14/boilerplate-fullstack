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
            if (files.length !== 3 || new Set(files.map((f) => f.name.toLowerCase())).size !== 3)
              throw new Error(
                'Выберите три разных файла: orders.csv, feed_snapshots.csv и smart_notifications.csv.',
              )
            if (files.some((f) => f.size > 20 * 1024 * 1024))
              throw new Error('Максимальный размер одного CSV — 20 МБ.')
            const texts = await Promise.all(
              files.map(async (file) => [file.name.toLowerCase(), await file.text()]),
            )
            const parsed = importVoiceScenarios(Object.fromEntries(texts))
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
        Выберите вместе orders.csv, feed_snapshots.csv и smart_notifications.csv. Файлы обрабатываются в
        браузере.
      </p>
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
