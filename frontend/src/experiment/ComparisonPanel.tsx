import { useEffect, useMemo, useRef, useState } from 'react'
import { spreadShifts, type TrialRequest, type TrialResult } from './comparison'
import type { Config, Scenario, Shift } from './engine'

const rubles = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 })
const money = (value: number) => rubles.format(value) + ' ₽'
const difference = (value: number) => (Math.round(value) > 0 ? '+' : '') + money(Math.round(value) || 0)
const average = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

function runTrial(request: TrialRequest, signal: AbortSignal): Promise<TrialResult> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const worker = new Worker(new URL('./comparison.worker.ts', import.meta.url), { type: 'module' })
    function cleanup() {
      signal.removeEventListener('abort', abort)
      worker.terminate()
    }
    function abort() {
      cleanup()
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = (event: MessageEvent<{ result?: TrialResult; error?: string }>) => {
      cleanup()
      if (event.data.result) resolve(event.data.result)
      else reject(new Error(event.data.error || 'Не удалось рассчитать смену'))
    }
    worker.onerror = () => {
      cleanup()
      reject(new Error('Не удалось запустить расчёт в браузере'))
    }
    worker.postMessage(request)
  })
}

export function ComparisonPanel({
  scenario,
  shifts,
  config,
  load,
}: {
  scenario: Scenario
  shifts: Shift[]
  config: Config
  load: (id: string, signal: AbortSignal) => Promise<Scenario>
}) {
  const controller = useRef<AbortController | null>(null)
  const [job, setJob] = useState<{ kind: 'single' | 'group'; done: number; total: number } | null>(null)
  const [single, setSingle] = useState<TrialResult | null>(null)
  const [group, setGroup] = useState<{ shift: Shift; result: TrialResult }[]>([])
  const [skipped, setSkipped] = useState<{ id: string; reason: string }[]>([])
  const [error, setError] = useState('')
  const sample = useMemo(() => spreadShifts(shifts), [shifts])
  const differences = group.map(({ result }) => result.smart - result.baseline)
  const ahead = differences.filter((delta) => Math.round(delta) > 0).length
  const behind = differences.filter((delta) => Math.round(delta) < 0).length
  useEffect(() => () => controller.current?.abort(), [])

  async function run(kind: 'single' | 'group') {
    if (controller.current) return
    const current = new AbortController(), { signal } = current
    controller.current = current
    setError('')
    const selected = kind === 'single' ? [scenario.shift] : sample
    setJob({ kind, done: 0, total: selected.length })
    if (kind === 'single') setSingle(null)
    else {
      setGroup([])
      setSkipped([])
    }
    try {
      for (const [i, shift] of selected.entries()) {
        try {
          const next = shift.id === scenario.shift.id ? scenario : await load(shift.id, signal)
          const radius = config.radius === scenario.radius ? next.radius : config.radius
          const result = await runTrial(
            { scenario: next, config: { ...config, radius }, repeats: kind === 'single' ? 5 : 3 },
            signal,
          )
          if (signal.aborted) return
          if (kind === 'single') setSingle(result)
          else setGroup((rows) => [...rows, { shift, result }])
        } catch (failure) {
          if (signal.aborted) return
          const reason = failure instanceof Error ? failure.message : 'Ошибка расчёта'
          if (kind === 'single') setError(reason)
          else setSkipped((rows) => [...rows, { id: shift.id, reason }])
        }
        setJob({ kind, done: i + 1, total: selected.length })
      }
    } finally {
      if (controller.current === current) controller.current = null
      if (!signal.aborted) setJob(null)
    }
  }

  function cancel() {
    controller.current?.abort()
    controller.current = null
    setError('Расчёт остановлен. Ниже доступны уже рассчитанные смены.')
    setJob(null)
  }

  return (
    <section className="lab-metrics panel" aria-label="Повторные прогоны">
      <div className="lab-section-heading">
        <div>
          <h2>Проверка устойчивости результата</h2>
          <p>Разница в каждом повторе — расчётный доход с умной лентой минус доход при выборе ближайшего заказа.</p>
        </div>
      </div>
      <div className="lab-compare-actions">
        <button className="secondary" disabled={Boolean(job)} onClick={() => void run('single')}>
          Повторить эту смену 5 раз
        </button>
        <button className="secondary" disabled={Boolean(job) || !sample.length} onClick={() => void run('group')}>
          Сравнить смены ({sample.length})
        </button>
        {job && (
          <button className="secondary" onClick={cancel}>Остановить</button>
        )}
      </div>
      <p className="lab-footnote">
        Для группы берём смены из разных частей каталога по времени начала и делаем по три повтора на смену.
        Сценарии показывают разброс в модели. Для оценки реального эффекта нужны наблюдения на водителях.
      </p>
      {job && <p className="lab-footnote" role="status">Обработано смен: {job.done} из {job.total}.</p>}
      {error && <p className="lab-footnote" role="status">{error}</p>}
      {single && (
        <p className="lab-result-line">
          Эта смена, пять повторов: {difference(Math.min(...single.differences))} … {difference(Math.max(...single.differences))}.
          Средняя разница {difference(average(single.differences))}.
        </p>
      )}
      {!!group.length && (
        <>
          <p className="lab-result-line">
            Группа, {group.length} из {sample.length} смен. Средняя разница за смену{' '}
            {difference(average(differences))}. С умной лентой выше в {ahead}, ниже в {behind},
            одинаково в {group.length - ahead - behind}.
          </p>
          <div className="lab-table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Смена</th>
                  <th>История с оценкой расходов</th>
                  <th>Ближайший заказ</th>
                  <th>Умная лента</th>
                  <th>Разница двух моделей</th>
                </tr>
              </thead>
              <tbody>
                {group.map(({ shift, result }) => (
                  <tr key={shift.id}>
                    <th scope="row">#{shift.id} · {shift.start.slice(0, 10)}</th>
                    <td>{money(result.history)}</td>
                    <td>{money(result.baseline)}</td>
                    <td>{money(result.smart)}</td>
                    <td>{difference(result.smart - result.baseline)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {!!skipped.length && (
        <details className="lab-footnote">
          <summary>Смены без результата ({skipped.length})</summary>
          <ul>
            {skipped.map(({ id, reason }) => <li key={id}>#{id} — {reason}</li>)}
          </ul>
        </details>
      )}
      {!job && !group.length && skipped.length > 0 && (
        <p className="lab-footnote" role="status">Не удалось рассчитать ни одной смены из группы.</p>
      )}
    </section>
  )
}
