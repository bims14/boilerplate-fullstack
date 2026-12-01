import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  Activity,
  ChevronDown,
  Clock3,
  Download,
  Info,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  Settings2,
} from 'lucide-react'
import {
  createExperiment,
  historical,
  labReducer,
  net,
  netPerHour,
  timeLabel,
  type Config,
  type Experiment,
  type History,
  type Metrics,
  type Scenario,
  type Shift,
  type World,
} from './engine'
import { ZoneMap } from './ZoneMap'
import { ComparisonPanel } from './ComparisonPanel'
import './lab.css'
const money = (n: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(n)
const signed = (n: number) => (Math.round(n) > 0 ? '+' : '') + money(Math.round(n) || 0)
const phaseLabels = {
  idle: 'Ожидание заказов',
  offered: 'Решение водителя',
  pickup: 'Подача',
  trip: 'Поездка',
}
const apiBase = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
async function getJSON<T>(path: string, signal: AbortSignal): Promise<T> {
  const r = await fetch(apiBase + path, { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) })
  if (!r.ok) {
    let message = 'Не удалось загрузить сценарий'
    try {
      message = (await r.json()).error || message
    } catch {
      /* non-JSON proxy errors */
    }
    throw new Error(message)
  }
  return r.json() as Promise<T>
}
function loadScenario(id: string, signal: AbortSignal) {
  return getJSON<Scenario>(`/api/v1/simulation/experiments/scenario?shift_id=${encodeURIComponent(id)}`, signal)
}
export function ExperimentApp() {
  const [shifts, setShifts] = useState<Shift[]>([]),
    [id, setId] = useState(''),
    [scenario, setScenario] = useState<Scenario | null>(null),
    [catalogError, setCatalogError] = useState(''),
    [catalogAttempt, setCatalogAttempt] = useState(0),
    [scenarioError, setScenarioError] = useState(''),
    [scenarioAttempt, setScenarioAttempt] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    setCatalogError('')
    getJSON<Shift[]>('/api/v1/simulation/experiments/shifts', c.signal)
      .then((list) => {
        if (!list.length) throw new Error('Нет смен для эксперимента')
        setShifts(list)
        setId((old) => old || list[0].id)
      })
      .catch((e: Error) => {
        if (!c.signal.aborted) setCatalogError(e.message)
      })
    return () => c.abort()
  }, [catalogAttempt])
  useEffect(() => {
    if (!id) return
    const c = new AbortController()
    setScenario(null)
    setScenarioError('')
    loadScenario(id, c.signal)
      .then((next) => {
        if (!c.signal.aborted) setScenario(next)
      })
      .catch((e: Error) => {
        if (!c.signal.aborted) setScenarioError(e.message)
      })
    return () => c.abort()
  }, [id, scenarioAttempt])
  const error = catalogError || scenarioError
  return (
    <div className="lab-app">
      {shifts.length > 0 && <ShiftPicker shifts={shifts} id={id} onShift={setId} />}
      {!scenario ? (
        <div className="lab-loading">
          {error ? (
            <>
              <Info size={32} />
              <h1>Не удалось загрузить смену</h1>
              <p role="alert">{error}</p>
              <button
                className="primary"
                onClick={() =>
                  catalogError ? setCatalogAttempt((n) => n + 1) : setScenarioAttempt((n) => n + 1)
                }
              >
                Повторить
              </button>
            </>
          ) : (
            <>
              <LoaderCircle className="spin" size={32} />
              <h1>{id ? 'Собираем историческую смену' : 'Загружаем каталог смен'}</h1>
            </>
          )}
        </div>
      ) : (
        <Laboratory key={scenario.shift.id} scenario={scenario} shifts={shifts} />
      )}
    </div>
  )
}
const shiftsPerPage = 25
function ShiftPicker({
  shifts,
  id,
  onShift,
}: {
  shifts: Shift[]
  id: string
  onShift: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [minRides, setMinRides] = useState('')
  const [maxRides, setMaxRides] = useState('')
  const min = minRides === '' ? 0 : Number(minRides)
  const max = maxRides === '' ? Infinity : Number(maxRides)
  const invalidRange =
    !Number.isInteger(min) || min < 0 || (maxRides !== '' && !Number.isInteger(max)) || max < min
  const matches = useMemo(() => {
    if (invalidRange) return []
    const term = query.trim()
    if (!term && min === 0 && max === Infinity) return shifts
    return shifts.filter(
      (shift) =>
        shift.rides >= min &&
        shift.rides <= max &&
        (!term || shift.id.includes(term) || shift.driver.includes(term)),
    )
  }, [shifts, query, min, max, invalidRange])
  const pages = Math.max(1, Math.ceil(matches.length / shiftsPerPage))
  const currentPage = Math.min(page, pages - 1)
  const visible = matches.slice(currentPage * shiftsPerPage, (currentPage + 1) * shiftsPerPage)
  const selected = visible.some((shift) => shift.id === id)

  return (
    <div className="lab-picker-shell">
      <section className="lab-picker panel" aria-label="Каталог смен">
        <label>
          Поиск по ID смены или водителя
          <input
            type="search"
            inputMode="numeric"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(0)
            }}
          />
        </label>
        <fieldset className="lab-picker-rides" aria-describedby={invalidRange ? 'lab-rides-error' : undefined}>
          <legend>Количество поездок</legend>
          <div>
            <label>
              От
              <input
                aria-label="Поездок от"
                aria-invalid={invalidRange}
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={minRides}
                onChange={(event) => {
                  setMinRides(event.target.value)
                  setPage(0)
                }}
              />
            </label>
            <label>
              До
              <input
                aria-label="Поездок до"
                aria-invalid={invalidRange}
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={maxRides}
                onChange={(event) => {
                  setMaxRides(event.target.value)
                  setPage(0)
                }}
              />
            </label>
          </div>
          {invalidRange && (
            <p id="lab-rides-error" role="status">
              Укажи целые числа от нуля. «До» должно быть не меньше «От».
            </p>
          )}
        </fieldset>
        <label>
          Историческая смена
          <select
            value={selected ? id : ''}
            onChange={(event) => onShift(event.target.value)}
            disabled={!visible.length}
          >
            <option value="" disabled>
              {visible.length ? 'Выберите смену' : 'Смены не найдены'}
            </option>
            {visible.map((shift) => (
              <option key={shift.id} value={shift.id}>
                Смена {shift.id} · водитель {shift.driver} · {shift.start.slice(0, 10)} · поездок: {shift.rides}
              </option>
            ))}
          </select>
        </label>
        <nav className="lab-picker-pages" aria-label="Страницы каталога смен">
          <button
            className="secondary"
            disabled={currentPage === 0}
            onClick={() => setPage(currentPage - 1)}
          >
            Назад
          </button>
          <span aria-live="polite">
            {currentPage + 1} из {pages.toLocaleString('ru-RU')} · смен: {matches.length.toLocaleString('ru-RU')}
          </span>
          <button
            className="secondary"
            disabled={currentPage + 1 >= pages}
            onClick={() => setPage(currentPage + 1)}
          >
            Вперёд
          </button>
        </nav>
      </section>
    </div>
  )
}
function Settings({
  config,
  onApply,
  onClose,
}: {
  config: Config
  onApply: (c: Config) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(config)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const fields: {
    key: keyof Config
    label: string
    min: number
    max: number
    step: number
    percent?: boolean
  }[] = [
    { key: 'seed', label: 'Номер случайного сценария', min: 0, max: 2147483647, step: 1 },
    { key: 'costPerKm', label: 'Расходы, ₽/км', min: 0, max: 100, step: 1 },
    { key: 'commission', label: 'Комиссия, %', min: 0, max: 70, step: 1, percent: true },
    { key: 'fixedPerHour', label: 'Постоянные расходы, ₽/час линии', min: 0, max: 2000, step: 10 },
    { key: 'speedKmh', label: 'Скорость подачи, км/ч', min: 5, max: 80, step: 5 },
    { key: 'radius', label: 'Радиус поиска, км', min: 0.001, max: 50, step: 0.001 },
    {
      key: 'acceptProbability',
      label: 'Вероятность реакции водителя, %',
      min: 0,
      max: 100,
      step: 5,
      percent: true,
    },
    {
      key: 'winProbability',
      label: 'Вероятность получения заказа, %',
      min: 0,
      max: 100,
      step: 5,
      percent: true,
    },
    { key: 'adherence', label: 'Следование рекомендациям, %', min: 0, max: 100, step: 5, percent: true },
    { key: 'decisionInterval', label: 'Интервал поиска заказа, с', min: 1, max: 300, step: 1 },
    { key: 'orderLifetime', label: 'Максимальный возраст заказа, с', min: 15, max: 1800, step: 1 },
    { key: 'minPrice', label: 'Минимальная цена в рекомендациях, ₽', min: 0, max: 10000, step: 50 },
    { key: 'minRate', label: 'Порог ожидаемого чистого дохода, ₽/ч', min: 0, max: 5000, step: 50 },
  ]
  return (
    <dialog
      ref={dialog}
      className="lab-settings"
      aria-labelledby="lab-settings-title"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section>
        <h2 id="lab-settings-title">Условия эксперимента</h2>
        <p>Это явные допущения модели. Применение начнёт оба прогона заново.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            onApply(draft)
          }}
        >
          <div className="lab-settings-grid">
            {fields.map((f) => (
              <label key={f.key}>
                {f.label}
                <input
                  required
                  type="number"
                  min={f.min}
                  max={f.max}
                  step={f.step}
                  value={f.percent ? Math.round(draft[f.key] * 100) : draft[f.key]}
                  onChange={(e) =>
                    setDraft({ ...draft, [f.key]: Number(e.target.value) / (f.percent ? 100 : 1) })
                  }
                />
              </label>
            ))}
          </div>
          <p>
            Вероятности пока задаются вручную, без обучения на всей истории. Одинаковые случайные события
            связаны с номером сценария и ID заказа в обеих копиях. При увеличении возраста заказа
            исторические отмены и закрытия продолжают действовать.
          </p>
          <div className="lab-modal-actions">
            <button type="button" className="secondary" onClick={onClose}>
              Отмена
            </button>
            <button className="primary" type="submit">
              Применить и сбросить
            </button>
          </div>
        </form>
      </section>
    </dialog>
  )
}
function IncomeChart({
  state,
  scenario,
  onSeek,
}: {
  state: Experiment
  scenario: Scenario
  onSeek: (t: number) => void
}) {
  const [hover, setHover] = useState<number | null>(null)
  const values = state.samples.flatMap((x) => [x.history, x.baseline, x.smart]),
    min = Math.min(0, ...values),
    max = Math.max(100, ...values),
    span = max - min
  const x = (t: number) => 52 + (t / scenario.duration) * 890,
    y = (value: number) => 170 - ((value - min) / span) * 145
  const path = (key: 'history' | 'baseline' | 'smart') =>
    state.samples.map((p, i) => `${i ? 'L' : 'M'}${x(p.at)},${y(p[key])}`).join(' ')
  const point = hover === null ? null : state.samples[hover]
  return (
    <section className="lab-chart panel">
      <div className="lab-section-heading">
        <div>
        <h2>Расчётный чистый доход за смену</h2>
          <p>Комиссия, пробег и постоянные расходы включены. Незавершённые поездки ещё не оплачены.</p>
        </div>
        <div className="chart-legend">
          <span className="history">История</span>
          <span className="baseline">Ближайший заказ</span>
          <span className="smart">Умная лента</span>
        </div>
      </div>
      <svg viewBox="0 0 980 215" role="img" aria-label="График накопленного чистого дохода трёх прогонов">
        <title>Серый — история, синий — обычный выбор, зелёный — рекомендации</title>
        {[0, 0.5, 1].map((f) => {
          const v = min + f * span
          return (
            <g key={f}>
              <line x1="52" x2="942" y1={y(v)} y2={y(v)} stroke="#e4e9df" />
              <text x="42" y={y(v) + 4} textAnchor="end" fontSize="11" fill="#919c86">
                {money(v)}
              </text>
            </g>
          )
        })}
        <path d={path('history')} fill="none" stroke="#a2a99d" strokeWidth="2" strokeDasharray="5 4" />
        <path d={path('baseline')} fill="none" stroke="#7297bd" strokeWidth="2.5" />
        <path d={path('smart')} fill="none" stroke="#709f3e" strokeWidth="3" />
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <text key={f} x={x(f * scenario.duration)} y="199" textAnchor="middle" fontSize="11" fill="#919c86">
            {timeLabel(scenario, f * scenario.duration).slice(0, 5)}
          </text>
        ))}
        {state.samples.map((p, i) => (
          <circle
            key={p.at}
            cx={x(p.at)}
            cy={y(p.smart)}
            r="7"
            fill="transparent"
            tabIndex={0}
            role="button"
            aria-label={`Перейти к ${timeLabel(scenario, p.at)}`}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onClick={() => onSeek(p.at)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSeek(p.at)
            }}
          >
            <title>
              {timeLabel(scenario, p.at)} · рекомендации {money(p.smart)} ₽ · обычный {money(p.baseline)} ₽
            </title>
          </circle>
        ))}
      </svg>
      {point && (
        <p className="chart-point">
          {timeLabel(scenario, point.at)} · история {money(point.history)} ₽ · обычный {money(point.baseline)}{' '}
          ₽ · рекомендации {money(point.smart)} ₽
        </p>
      )}
    </section>
  )
}
function Lane({
  title,
  subtitle,
  world,
  scenario,
  config,
  time,
  color,
}: {
  title: string
  subtitle: string
  world: World | History
  scenario: Scenario
  config: Config
  time: number
  color: 'history' | 'baseline' | 'smart'
}) {
  const m = world.metrics,
    order = scenario.orders.find((o) => o.id === world.current)
  const finished = time >= scenario.duration
  const interrupted = world.phase === 'trip' || world.phase === 'pickup'
  const phase = finished
    ? (interrupted ? 'Поездка не завершена' : 'Смена завершена')
    : phaseLabels[world.phase]
  return (
    <article className={`lab-lane panel ${color}`}>
      <div className="lane-heading">
        <div>
          <span className="lane-label">{subtitle}</span>
          <h2>{title}</h2>
        </div>
        <span className={`lane-phase ${world.phase}`}>{phase}</span>
      </div>
      <div className="lane-money">
        <div>
          <span>{color === 'history' ? 'Фактическая выручка' : 'Выручка в модели'}</span>
          <strong>
            {money(m.gross)}
            <small>₽</small>
          </strong>
        </div>
        <div>
          <span>Доход с оценкой затрат за час смены</span>
          <strong>
            {money(netPerHour(m, config, time))}
            <small>₽/ч</small>
          </strong>
        </div>
      </div>
      <ZoneMap scenario={scenario} world={world} time={time} color={color} />
      <div className="lane-current">
        <span>
          Зона {world.zone}
          {order ? ` · заказ #${order.id}` : ''}
        </span>
        <strong>{order ? `${order.from} → ${order.to}` : finished ? 'До окончания смены' : 'Водитель свободен'}</strong>
      </div>
      <div className="lane-numbers">
        <div>
          <strong>{m.completed}</strong>
          <span>поездок</span>
        </div>
        <div>
          <strong>{m.emptyKm.toFixed(1)} км</strong>
          <span>пробег до пассажиров</span>
        </div>
        <div>
          <strong>{Math.round(m.idleSeconds / 60)} мин</strong>
          <span>{color === 'history' ? 'вне наблюдаемых поездок' : 'ожидание и решения'}</span>
        </div>
      </div>
    </article>
  )
}
function Laboratory({ scenario: s, shifts }: { scenario: Scenario; shifts: Shift[] }) {
  const [state, dispatch] = useReducer(
    (e: Experiment, a: Parameters<typeof labReducer>[1]) => labReducer(e, a, s),
    s,
    createExperiment,
  )
  const [settings, setSettings] = useState(false)
  const [showMethod, setShowMethod] = useState(false)
  const [eventRun, setEventRun] = useState<'all' | 'baseline' | 'smart'>('all')
  const [eventLimit, setEventLimit] = useState(50)
  const configKey = JSON.stringify(state.config)
  const history = useMemo(() => historical(s, state.time), [s, state.time])
  useEffect(() => {
    if (!state.running) return
    const id = setInterval(() => dispatch({ type: 'tick', seconds: state.speed }), 1000)
    return () => clearInterval(id)
  }, [state.running, state.speed])
  const smartNet = net(state.smart.metrics, state.config, state.time),
    baseNet = net(state.baseline.metrics, state.config, state.time),
    grossGap = state.baseline.metrics.gross - history.metrics.gross
  const events = useMemo(
    () =>
      [
        ...(eventRun !== 'smart' ? state.baseline.events.toReversed().map((e) => ({ ...e, run: 'Ближайший заказ' })) : []),
        ...(eventRun !== 'baseline' ? state.smart.events.toReversed().map((e) => ({ ...e, run: 'Умная лента' })) : []),
      ].sort((a, b) => a.at - b.at),
    [eventRun, state.baseline.events, state.smart.events],
  )
  const candidates = state.smart.alternatives
  function exportRun() {
    const payload = {
      scenario: s.shift,
      config: state.config,
      time: state.time,
      historical: history,
      baseline: state.baseline,
      smart: state.smart,
      samples: state.samples,
      recommendationPolicy: 'Three closest eligible orders, ranked by gross fare per hour including pickup and trip',
      assumptions:
        'Fixed historical market; manually configured response/win probabilities; no counterfactual price bidding; conditional estimates, not causal effects',
    }
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = `drivee-driver-${s.shift.driver}-seed-${state.config.seed}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function finish() {
    dispatch({ type: 'seek', time: s.duration })
  }
  return (
    <main className="lab-main">
      <div className="lab-title">
        <div>
          <div className="eyebrow">ЛАБОРАТОРИЯ СТРАТЕГИЙ</div>
          <h1>Одна смена. Два возможных пути.</h1>
          <p>Сравниваем обычный выбор с рекомендациями, сохраняя один и тот же рынок.</p>
        </div>
        <div className="lab-title-actions">
          <button className="secondary" onClick={() => setSettings(true)}>
            <Settings2 size={16} />
            Условия
          </button>
          <button className="secondary" onClick={exportRun}>
            <Download size={16} />
            Экспорт
          </button>
        </div>
      </div>
      <section className="lab-scenario panel">
        <div>Смена {s.shift.id} · водитель {s.shift.driver}</div>
        <div>
          <Clock3 size={16} />
          <span>
            {s.shift.start.slice(0, 10)} · {timeLabel(s, 0)}–{timeLabel(s, s.duration)}
          </span>
        </div>
        <span className="lab-seed">Случайный сценарий №{state.config.seed}</span>
        <button
          className="lab-method-button"
          aria-expanded={showMethod}
          aria-controls="lab-method"
          onClick={() => setShowMethod(!showMethod)}
        >
          <Info size={16} />
          Как считаем
          <ChevronDown size={14} />
        </button>
      </section>
      <div className="lab-assumption">
        <Info size={15} />
        <p>
          Факт взят из данных. В двух моделях вероятность отклика, получение заказа и срок его доступности
          заданы в «Условиях». Закрытия конкурентами взяты из истории. Итог относится к выбранному сценарию.
          Эффект на реальных сменах предстоит проверить.
        </p>
      </div>
      <section className="lab-kpis">
        <div className="panel">
          <span>Разница двух моделей</span>
          <strong className={smartNet - baseNet >= 0 ? 'positive' : 'negative'}>
            {signed(smartNet - baseNet)} ₽
          </strong>
          <p>Умная лента − ближайший заказ, с оценкой затрат</p>
        </div>
        <div className="panel">
          <span>Расчётный доход с умной лентой</span>
          <strong>{money(netPerHour(state.smart.metrics, state.config, state.time))} ₽/ч</strong>
          <p>За час смены с оценкой затрат и ожиданием</p>
        </div>
        <div className="panel">
          <span>Отклонение контрольного прогона</span>
          <strong>{signed(grossGap)} ₽</strong>
          <p>
            Выручка · ближайший заказ − история
            {history.metrics.gross > 0 && ` · ${signed((100 * grossGap) / history.metrics.gross)}%`}
          </p>
        </div>
      </section>
      <section className="lab-player panel">
        <button
          className="play-button"
          disabled={state.time >= s.duration}
          aria-label={state.running ? 'Приостановить эксперимент' : 'Запустить эксперимент'}
          onClick={() => dispatch({ type: 'toggle' })}
        >
          {state.running ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <div className="lab-time">
          <strong>{timeLabel(s, state.time)}</strong>
          <span>
            {state.time >= s.duration ? 'Смена завершена' : state.running ? 'Общий ход времени' : 'На паузе'}
          </span>
        </div>
        <input
          aria-label="Время эксперимента"
          type="range"
          min="0"
          max={s.duration}
          step="1"
          value={state.time}
          onChange={(e) => dispatch({ type: 'seek', time: Number(e.target.value) })}
        />
        <div className="lab-speeds">
          {[1, 30, 60, 300].map((speed) => (
            <button
              className={state.speed === speed ? 'active' : ''}
              key={speed}
              onClick={() => dispatch({ type: 'speed', speed })}
            >
              ×{speed}
            </button>
          ))}
        </div>
        <button className="secondary" onClick={finish}>
          До конца
        </button>
        <button
          className="icon-button"
          aria-label="Сбросить эксперимент"
          onClick={() => dispatch({ type: 'reset' })}
        >
          <RotateCcw size={17} />
        </button>
      </section>
      <section className="lab-lanes" aria-label="История и две модельные стратегии">
        <Lane
          title="История"
          subtitle="ФАКТИЧЕСКАЯ СМЕНА"
          world={history}
          scenario={s}
          config={state.config}
          time={state.time}
          color="history"
        />
        <Lane
          title="Ближайший заказ"
          subtitle="КОНТРОЛЬНЫЙ ПРОГОН"
          world={state.baseline}
          scenario={s}
          config={state.config}
          time={state.time}
          color="baseline"
        />
        <Lane
          title="Умная лента"
          subtitle="ПРОГОН С РЕКОМЕНДАЦИЯМИ"
          world={state.smart}
          scenario={s}
          config={state.config}
          time={state.time}
          color="smart"
        />
      </section>
      <section className="lab-difference panel" aria-label="Первое расхождение">
        <div className="lab-section-heading">
          <div>
            <h2>Первое расхождение в выборе</h2>
            <p>Сравниваем первый момент, когда стратегии предложили разные заказы или только одна из них показала предложение.</p>
          </div>
          <button
            className="secondary"
            onClick={() => dispatch({ type: 'firstDifference' })}
            disabled={!state.firstDifference && state.time >= s.duration}
          >
            Показать первое расхождение
          </button>
        </div>
        {state.firstDifference ? (
          <>
            <p className="lab-result-line">{timeLabel(s, state.firstDifference.at)}</p>
            <div className="lab-difference-options">
              {([
                ['Ближайший заказ', state.firstDifference.baseline],
                ['Умная лента', state.firstDifference.smart],
              ] as const).map(([title, offer]) => (
                <div key={title}>
                  <span>{title}</span>
                  <strong>{offer ? `Заказ #${offer.orderId}` : 'Без предложения в этот момент'}</strong>
                  {offer && <p>{offer.text} · {offer.reason}</p>}
                </div>
              ))}
            </div>
            {!state.firstDifference.smart && state.firstDifference.smartAvailable > 0 && state.firstDifference.smartRanked === 0 && (
              <p className="lab-footnote">В момент выбора ни один доступный заказ не прошёл фильтры умной ленты.</p>
            )}
          </>
        ) : (
          <p className="lab-footnote" role="status">
            {state.time >= s.duration ? 'За эту смену предложения двух стратегий совпали.' : 'Запустите поиск или продолжите прогон.'}
          </p>
        )}
      </section>
      <IncomeChart state={state} scenario={s} onSeek={(time) => dispatch({ type: 'seek', time })} />
      <section className="lab-metrics lab-shift-results panel">
        <div className="lab-section-heading">
          <div>
            <h2>Результат на одинаковом времени</h2>
            <p>Выручка начисляется после завершения поездки. Затраты во всех трёх линиях оценены по «Условиям».</p>
          </div>
          <span>{Math.round(state.time / 60)} мин на линии</span>
        </div>
        <div className="lab-table-scroll">
          <table>
            <thead>
              <tr>
                <th>Линия</th>
                <th>Выручка</th>
                <th>Доход с оценкой затрат</th>
                <th>Доход за час смены</th>
                <th>Поездки</th>
                <th>Подача</th>
                <th>Вне поездок и подачи</th>
                <th>Ожидание пассажира</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  { name: 'История', m: history.metrics },
                  { name: 'Ближайший заказ', m: state.baseline.metrics },
                  { name: 'Умная лента', m: state.smart.metrics },
                ] as { name: string; m: Metrics }[]
              ).map((row) => (
                <tr key={row.name}>
                  <th>{row.name}</th>
                  <td>{money(row.m.gross)} ₽</td>
                  <td>{money(net(row.m, state.config, state.time))} ₽</td>
                  <td>{money(netPerHour(row.m, state.config, state.time))} ₽/ч</td>
                  <td>{row.m.completed}</td>
                  <td>{row.m.emptyKm.toFixed(1)} км</td>
                  <td>{Math.round(row.m.idleSeconds / 60)} мин</td>
                  <td>
                    {row.m.pickups ? Math.round(row.m.passengerWait / row.m.pickups / 60) + ' мин' : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="lab-footnote">
          В конце смены незавершённые модельные поездки: обычный{' '}
          {Number(['pickup', 'trip'].includes(state.baseline.phase))}, рекомендации{' '}
          {Number(['pickup', 'trip'].includes(state.smart.phase))}. Сводка shifts: {s.shift.rides} поездок,{' '}
          {money(s.shift.earnings)} ₽; фактический итог в таблице восстанавливается по bids и может
          отличаться.
        </p>
      </section>
      <ComparisonPanel key={configKey} scenario={s} shifts={shifts} config={state.config} load={loadScenario} />
      <div className="lab-bottom">
        <section className="lab-decisions panel">
          <div className="lab-section-heading">
            <div>
              <h2>Подборка к последнему решению</h2>
              <p>До трёх ближайших заказов. Оценка ₽/ч учитывает цену пассажира, время подачи и поездки.</p>
            </div>
          </div>
          {state.smart.availableOptions > 0 && (
            <p className="lab-footnote">
              В подборке {candidates.length} из {state.smart.availableOptions} доступных заказов.
            </p>
          )}
          {candidates.length ? (
            candidates.map((card, i) => (
              <div className="lab-choice" key={card.orderId}>
                <div>
                  <span>
                    {i === 0 ? 'Лучший по оценке' : 'Альтернатива'} · #{card.orderId}
                  </span>
                  <strong>{money(card.grossPerHour)} ₽/ч</strong>
                </div>
                <p>{card.reason}</p>
              </div>
            ))
          ) : (
            <p className="lab-empty">
              {state.time < state.config.decisionInterval
                ? 'Запустите эксперимент. Подборка появится при первом решении свободного водителя.'
                : 'В момент последнего решения не было подходящих заказов.'}
            </p>
          )}
          {state.smart.offer && (
            <p className="lab-footnote">
              Последнее выбранное предложение: #{state.smart.offer.orderId}. При неполном следовании
              рекомендациям водитель может выбрать ближайший заказ.
            </p>
          )}
        </section>
        <section className="lab-events panel">
          <div className="lab-section-heading">
            <div>
              <h2>
                <Activity size={16} />
                Журнал двух прогонов
              </h2>
              <p>События в порядке времени. Нажмите на запись, чтобы перемотать смену.</p>
            </div>
          </div>
          <label className="lab-event-filter">
            Прогон
            <select
              value={eventRun}
              onChange={(e) => {
                const value = e.target.value
                setEventRun(value === 'baseline' || value === 'smart' ? value : 'all')
                setEventLimit(50)
              }}
            >
              <option value="all">Оба прогона</option>
              <option value="baseline">Ближайший заказ</option>
              <option value="smart">Умная лента</option>
            </select>
          </label>
          <div className="lab-events-list">
            {events.length ? (
              events.slice(0, eventLimit).map((e, i) => (
                <button
                  key={`${e.run}-${e.at}-${e.type}-${i}`}
                  onClick={() => dispatch({ type: 'seek', time: e.at })}
                >
                  <time>{timeLabel(s, e.at)}</time>
                  <div>
                    <span>
                      {e.run} · #{e.orderId}
                    </span>
                    <strong>{e.text}</strong>
                    {e.reason && <small>{e.reason}</small>}
                  </div>
                </button>
              ))
            ) : (
              <p className="lab-empty">{state.time ? 'В выбранном прогоне пока нет событий.' : 'События появятся после запуска.'}</p>
            )}
          </div>
          {events.length > eventLimit && <button className="secondary" onClick={() => setEventLimit((n) => n + 50)}>Показать ещё события</button>}
        </section>
      </div>
      {showMethod && (
        <section className="lab-method panel" id="lab-method">
          <h2>Что известно и что мы моделируем</h2>
          <p>
            История: фактические ставки, времена принятия и завершения, цены и снимки ленты выбранного
            водителя. Фон: поступление заказов, наблюдаемые отмены и принятия конкурентами. Модель видит эти
            события только по мере наступления времени.
          </p>
          <p>
            Обе симуляции начинают из зоны {s.initialZone} с одинаковыми настройками и seed. В обычном
            прогоне водитель выбирает ближайший заказ. В прогоне с рекомендациями система берёт три
            ближайших заказа, прошедших ограничения, и делит цену пассажира на суммарное время подачи
            и поездки. Минимальное время для расчёта — одна минута. Порог чистого дохода в условиях
            фильтрует кандидатов отдельно. Расходы учитываются в итоговом чистом доходе смены.
          </p>
          <p>
            Начальная зона наблюдалась в момент {s.initialZoneAt >= 0 ? '+' : ''}
            {s.initialZoneAt} с относительно начала смены. Внутри одной зоны минимальная расчётная подача —
            300 м. Неизвестные зоны исключаются из модельного выбора: {s.excludedZones} заказов. Геометрия на
            схеме условная. Реакция водителя {Math.round(state.config.acceptProbability * 100)}%, получение
            заказа {Math.round(state.config.winProbability * 100)}%, следование рекомендациям{' '}
            {Math.round(state.config.adherence * 100)}% заданы в условиях модели. Поиск идёт каждые{' '}
            {state.config.decisionInterval} с. Возраст заказа ограничен {state.config.orderLifetime} с.
          </p>
          <p>
            Время решения и простоя включено в час линии. Скорость подачи одинакова при оценке и движении:{' '}
            {state.config.speedKmh} км/ч. Расходы: {state.config.costPerKm} ₽/км + {state.config.fixedPerHour}{' '}
            ₽/час, комиссия {Math.round(state.config.commission * 100)}%. Цена пассажира фиксирована, новые
            ставки не моделируются. После отклонения заказ повторно не предлагается. Окончание обеих симуляций
            — точное время окончания исходной смены.
          </p>
          <details>
            <summary>Объём прочитанных источников</summary>
            {s.sources.map((source) => (
              <p key={source.name}>
                {source.name} · {source.sampled.toLocaleString('ru-RU')} строк
              </p>
            ))}
          </details>
        </section>
      )}
      <footer className="lab-footer">
        Одна смена — одна проверка гипотезы. Меняйте seed и период, чтобы исследовать устойчивость результата.
      </footer>
      {settings && (
        <Settings
          config={state.config}
          onClose={() => setSettings(false)}
          onApply={(config) => {
            dispatch({ type: 'configure', config })
            setSettings(false)
          }}
        />
      )}
    </main>
  )
}
