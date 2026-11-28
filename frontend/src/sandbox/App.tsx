import { useEffect, useReducer, useRef, useState, type Dispatch, type ReactNode } from 'react'
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  CarFront,
  Check,
  CheckCheck,
  ChevronDown,
  Clock3,
  Database,
  Download,
  Info,
  LoaderCircle,
  MapPin,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Users,
  Wallet,
  X,
} from 'lucide-react'
import {
  clock,
  assessOffer,
  createDriver,
  distance,
  initialState,
  reduce,
  type Action,
  type Dataset,
  type Driver,
  type State,
} from './engine'
import { SimulationMap } from './Map'
import { SmartPanel } from './SmartPanel'
const money = (value: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(value)
const labels = { idle: 'На линии', offered: 'Новый заказ', pickup: 'Едет к пассажиру', trip: 'В поездке' }
function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="modal"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal-heading">
        <h2>{title}</h2>
        <button className="icon-button" aria-label="Закрыть" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function App() {
  const [data, setData] = useState<Dataset | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
    fetch(`${base}/api/v1/simulation/dataset`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json()
          throw new Error(body.error || 'API недоступен')
        }
        return response.json() as Promise<Dataset>
      })
      .then(setData)
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => controller.abort()
  }, [attempt])
  if (!data)
    return (
      <div className="loading-screen">
        <div className="brand-mark">d</div>
        <h1>Drivee Lab</h1>
        {error ? (
          <>
            <p>Не удалось загрузить данные симуляции</p>
            <code>{error}</code>
            <p>
              Запустите <code>make sandbox</code> из корня проекта.
            </p>
            <button className="primary" onClick={() => setAttempt(attempt + 1)}>
              Повторить загрузку
            </button>
          </>
        ) : (
          <>
            <LoaderCircle className="spin" />
            <p>Готовим заказы и зоны из CSV…</p>
          </>
        )}
      </div>
    )
  return <Sandbox data={data} />
}
function AddDriver({
  data,
  dispatch,
  onClose,
  onAdded,
}: {
  data: Dataset
  dispatch: Dispatch<Action>
  onClose: () => void
  onAdded: (id: string) => void
}) {
  const [name, setName] = useState(''),
    [zone, setZone] = useState(data.zones[0].id),
    [radius, setRadius] = useState(25),
    [auto, setAuto] = useState(true)
  return (
    <Modal title="Добавить водителя" onClose={onClose}>
      <p className="muted">Водитель появится в выбранной зоне и начнёт получать ближайшие заказы.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          const id = crypto.randomUUID()
          dispatch({ type: 'add', driver: createDriver(id, name.trim(), zone, radius, auto) })
          onAdded(id)
          onClose()
        }}
      >
        <label className="field">
          Имя водителя
          <input
            autoFocus
            placeholder="Например, Айсен"
            value={name}
            maxLength={40}
            required
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="form-grid">
          <label className="field">
            Стартовая зона
            <select value={zone} onChange={(e) => setZone(Number(e.target.value))}>
              {data.zones.map((z) => (
                <option key={z.id} value={z.id}>
                  Зона {z.id}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Радиус поиска, км
            <input
              type="number"
              min="1"
              max="50"
              value={radius}
              required
              onChange={(e) => setRadius(Number(e.target.value))}
            />
          </label>
        </div>
        <label className="checkbox-label">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          <span>
            Автоматически принимать заказы<small>Выключите, чтобы принимать и отклонять вручную</small>
          </span>
        </label>
        <button type="submit" className="primary full">
          <Plus size={18} /> Добавить на линию
        </button>
      </form>
    </Modal>
  )
}
function DriverDetails({
  driver: d,
  state,
  data,
  dispatch,
}: {
  driver: Driver
  state: State
  data: Dataset
  dispatch: Dispatch<Action>
}) {
  const order = state.orders.find((o) => o.id === d.orderId)
  const card = order ? assessOffer(data, d, order) : null
  return (
    <div className="driver-details">
      <div className="detail-person">
        <span className={`avatar ${d.status}`}>{d.name.slice(0, 1)}</span>
        <div>
          <h3>{d.name}</h3>
          <span className={`status-text ${d.status}`}>{labels[d.status]}</span>
        </div>
        <button
          className="icon-button delete"
          aria-label={`Удалить водителя ${d.name}`}
          onClick={() => dispatch({ type: 'remove', id: d.id })}
        >
          <Trash2 size={17} />
        </button>
      </div>
      <div className="detail-metrics">
        <div>
          <span>Поездок</span>
          <strong>{d.rides}</strong>
        </div>
        <div>
          <span>Заработано</span>
          <strong>{money(d.earnings)} ₽</strong>
        </div>
      </div>
      <div className="detail-meta">
        <span>
          <MapPin size={14} /> Зона {d.zone}
        </span>
        <span>Радиус {d.radius} км</span>
      </div>
      <label className="auto-toggle">
        <span>Автоприём заказов</span>
        <input
          type="checkbox"
          role="switch"
          checked={d.auto}
          onChange={() => dispatch({ type: 'auto', id: d.id })}
        />
      </label>
      {order ? (
        <div className="offer-card">
          <div className="offer-heading">
            <span>
              {d.status === 'offered'
                ? order.smart
                  ? 'Умное предложение'
                  : 'Входящий заказ'
                : 'Текущий заказ'}
            </span>
            <span>#{order.id}</span>
          </div>
          <strong className="offer-price">
            {money(order.price)} <small>₽</small>
          </strong>
          {card && (
            <div className="offer-score">
              <strong>{card.rate} ₽/ч</strong>
              <span>Ставка до {card.bid} ₽</span>
            </div>
          )}
          <div className="route">
            <div>
              <i />
              Зона {order.from}
              <small>Подача · {distance(data, d.zone, order.from).toFixed(1)} км</small>
            </div>
            <div>
              <i />
              Зона {order.to}
              <small>
                Поездка · {order.distance.toFixed(1)} км · {Math.ceil(order.duration / 60)} мин
              </small>
            </div>
          </div>
          <div className="offer-timer">
            <Clock3 size={14} />
            {d.status === 'offered'
              ? `Ответ через ${Math.max(0, d.until - state.time)} с ${d.auto ? '· автоматически' : ''}`
              : `${d.status === 'pickup' ? 'До подачи' : 'До завершения'}: ${Math.max(0, Math.ceil((d.until - state.time) / 60))} мин`}
          </div>
          {d.status === 'offered' && (
            <div className="offer-actions">
              <button className="secondary" onClick={() => dispatch({ type: 'decline', id: d.id })}>
                Отклонить
              </button>
              <button className="primary" onClick={() => dispatch({ type: 'accept', id: d.id })}>
                <Check size={16} /> Принять
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="waiting-driver">
          <Bell size={24} />
          <strong>Ожидает заказы</strong>
          <span>Ближайший заказ в радиусе {d.radius} км появится здесь</span>
        </div>
      )}
      {d.status === 'offered' && card && (
        <button
          className="secondary full bid-button"
          onClick={() => dispatch({ type: 'bid', id: d.id, orderId: card.order.id, price: card.bid })}
        >
          Предложить {card.bid} ₽
        </button>
      )}
      {d.status === 'offered' && (
        <p className="smart-caption">
          Ставка отправляется без гарантии победы. Для ручного ответа используйте паузу или ×1.
        </p>
      )}
      <SmartPanel key={d.id} driver={d} state={state} data={data} dispatch={dispatch} />
    </div>
  )
}
function Sandbox({ data }: { data: Dataset }) {
  const [state, dispatch] = useReducer((s: State, a: Action) => reduce(s, a, data), data, initialState)
  const [selected, setSelected] = useState<string | null>(state.drivers[0]?.id ?? null)
  const [modal, setModal] = useState<'driver' | 'data' | 'reset' | null>(null)
  const [search, setSearch] = useState(''),
    [filter, setFilter] = useState('all'),
    [eventFilter, setEventFilter] = useState(false)
  useEffect(() => {
    if (!state.running) return
    const interval = setInterval(() => dispatch({ type: 'tick', seconds: state.speed }), 1000)
    return () => clearInterval(interval)
  }, [state.running, state.speed])
  const driver = state.drivers.find((d) => d.id === selected)
  const idle = state.drivers.filter((d) => d.status === 'idle').length
  const pending = state.orders.filter((o) => o.status === 'waiting' || o.status === 'offered').length
  const drivers = state.drivers.filter(
    (d) =>
      d.name.toLowerCase().includes(search.toLowerCase()) &&
      (filter === 'all' || (filter === 'busy' ? d.status !== 'idle' : d.status === 'idle')),
  )
  const events = state.events.filter((e) => !eventFilter || (driver && e.driverId === driver.id))
  const finished =
    state.time >= data.duration && state.orders.every((o) => o.status === 'done' || o.status === 'expired')
  function exportRun() {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            startedAt: data.start,
            elapsedSeconds: state.time,
            drivers: state.drivers,
            orders: state.orders,
            events: state.events,
            offerPolicy: data.offerPolicy,
            metrics: { completed: state.completed, expired: state.expired, revenue: state.revenue },
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    )
    const url = URL.createObjectURL(blob),
      a = document.createElement('a')
    a.href = url
    a.download = 'drivee-simulation.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const buckets = Array.from(
    { length: 30 },
    (_, i) =>
      data.orders.filter((o) => o.at >= (i * data.duration) / 30 && o.at < ((i + 1) * data.duration) / 30)
        .length,
  )
  return (
    <div className="app-shell">
      <header className="app-header">
        <a href="/" className="brand" aria-label="Drivee Lab">
          <span className="brand-word">
            drivee<span>lab</span>
          </span>
          <span className="brand-divider" />
          <span className="brand-caption">Песочница</span>
        </a>
        <div className="header-right">
          <a href="#experiment" className="header-button">
            Эксперимент · 1 водитель
          </a>
          <span className="sandbox-badge">
            <span /> Симуляция
          </span>
          <button className="header-button" onClick={() => setModal('data')}>
            <Database size={16} /> Данные CSV
          </button>
          <button className="icon-button" aria-label="Экспортировать результаты" onClick={exportRun}>
            <Download size={18} />
          </button>
          <div className="header-avatar">D</div>
        </div>
      </header>
      <div className="workspace-heading">
        <div>
          <div className="eyebrow">DISPATCH SANDBOX</div>
          <h1>
            Город в движении<span> / </span>
            <small>Новый сценарий</small>
          </h1>
        </div>
        <div className="scenario-date">
          <Clock3 size={15} />
          <span>
            {new Date(`${data.start}Z`).toLocaleDateString('ru-RU', {
              timeZone: 'UTC',
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            })}{' '}
            · время датасета
          </span>
        </div>
      </div>
      <main className="workspace">
        <aside className="drivers-panel panel">
          <div className="panel-title">
            <h2>
              <Users size={18} /> Водители <span className="count">{state.drivers.length}</span>
            </h2>
            <span className="tiny-label">НА ЛИНИИ</span>
          </div>
          <div className="driver-summary">
            <span>
              <i />
              {idle} свободны
            </span>
            <span>{state.drivers.length - idle} заняты</span>
          </div>
          <button
            className="primary add-driver"
            disabled={state.drivers.length >= 100}
            onClick={() => setModal('driver')}
          >
            <Plus size={18} /> Добавить водителя
          </button>
          <div className="search-box">
            <Search size={16} />
            <input
              aria-label="Найти водителя"
              placeholder="Найти водителя…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="filter-tabs" role="group" aria-label="Фильтр водителей">
            {[
              ['all', 'Все'],
              ['idle', 'Свободны'],
              ['busy', 'Заняты'],
            ].map(([id, label]) => (
              <button key={id} className={filter === id ? 'active' : ''} onClick={() => setFilter(id)}>
                {label}
              </button>
            ))}
          </div>
          <div className="driver-list">
            {drivers.length ? (
              drivers.map((d) => (
                <button
                  key={d.id}
                  className={`driver-row ${selected === d.id ? 'selected' : ''}`}
                  onClick={() => setSelected(d.id)}
                >
                  <span className={`avatar ${d.status}`}>
                    <CarFront size={19} />
                    <i />
                  </span>
                  <span className="driver-copy">
                    <strong>{d.name}</strong>
                    <span className={`status-text ${d.status}`}>{labels[d.status]}</span>
                  </span>
                  <span className="driver-zone">
                    Зона {d.zone}
                    <small>{d.rides} поездок</small>
                  </span>
                </button>
              ))
            ) : (
              <div className="empty-list">
                {state.drivers.length ? 'Водители не найдены' : 'Добавьте первого водителя'}
              </div>
            )}
          </div>
          <div className="dispatch-note">
            <Activity size={17} />
            <div>
              <strong>Умное распределение</strong>
              <p>В умном режиме — доходность и фильтры; в обычном — минимальная подача.</p>
            </div>
          </div>
        </aside>
        <section className="center-panel">
          <div className="metrics-strip">
            <div className="metric">
              <span>
                <ArrowDownLeft size={15} /> Поступило заказов
              </span>
              <strong>
                {state.cursor}
                <small> / {data.orders.length}</small>
              </strong>
            </div>
            <div className="metric">
              <span>
                <CheckCheck size={15} /> Завершено
              </span>
              <strong>
                {state.completed}
                <small className="green">поездок</small>
              </strong>
            </div>
            <div className="metric">
              <span>
                <Clock3 size={15} /> В ожидании
              </span>
              <strong>
                {pending}
                <small>{state.expired} без водителя</small>
              </strong>
            </div>
            <div className="metric">
              <span>
                <Wallet size={15} /> Выручка водителей
              </span>
              <strong>
                {money(state.revenue)}
                <small>₽</small>
              </strong>
            </div>
          </div>
          <div className="map-area">
            <SimulationMap data={data} state={state} selected={selected} onSelect={setSelected} />
            <div className="map-disclaimer">
              <Info size={13} /> CSV не содержат координат. Зоны и траектории на карте условные.
            </div>
          </div>
          <div className="playback panel">
            <div className="playback-controls">
              <button
                className={`play-button ${state.running ? 'playing' : ''}`}
                aria-label={state.running ? 'Приостановить симуляцию' : 'Запустить симуляцию'}
                disabled={finished}
                onClick={() => dispatch({ type: 'toggle' })}
              >
                {state.running ? (
                  <Pause size={20} fill="currentColor" />
                ) : (
                  <Play size={20} fill="currentColor" />
                )}
              </button>
              <div className="playback-clock">
                <strong>{clock(data, state.time)}</strong>
                <span>
                  {finished ? 'Сценарий завершён' : state.running ? 'Симуляция идёт' : 'Симуляция на паузе'}
                </span>
              </div>
              <div className="speed-selector">
                <span>Скорость</span>
                <div>
                  {[1, 10, 30, 60].map((speed) => (
                    <button
                      key={speed}
                      className={state.speed === speed ? 'active' : ''}
                      onClick={() => dispatch({ type: 'speed', speed })}
                    >
                      ×{speed}
                    </button>
                  ))}
                </div>
              </div>
              <button
                aria-label="Сбросить сценарий"
                className="reset-button"
                onClick={() => setModal('reset')}
              >
                <RotateCcw size={16} />
                <span>Сбросить</span>
              </button>
            </div>
            <div className="timeline">
              <div className="timeline-bars">
                {buckets.map((n, i) => (
                  <span
                    key={i}
                    className={i / 30 < state.time / data.duration ? 'elapsed' : ''}
                    style={{ height: `${15 + (n / Math.max(...buckets, 1)) * 85}%` }}
                  />
                ))}
                <div
                  className="timeline-cursor"
                  style={{ left: `${Math.min(100, (state.time / data.duration) * 100)}%` }}
                />
              </div>
              <div className="timeline-labels">
                <span>{clock(data, 0)}</span>
                <span>
                  Поток заказов из CSV ·{' '}
                  {state.time > data.duration
                    ? 'завершаем поездки'
                    : `${Math.ceil((data.duration - state.time) / 60)} мин до конца потока`}
                </span>
                <span>{clock(data, data.duration)}</span>
              </div>
            </div>
          </div>
        </section>
        <aside className="activity-panel panel">
          <div className="panel-title">
            <h2>Карточка водителя</h2>
            <CarFront size={18} className="muted" />
          </div>
          {driver ? (
            <DriverDetails driver={driver} state={state} data={data} dispatch={dispatch} />
          ) : (
            <div className="no-selection">
              <CarFront size={28} />
              <p>Выберите водителя на карте или в списке</p>
            </div>
          )}
          <div className="events-heading">
            <h2>
              <Activity size={16} /> Лента событий
            </h2>
            <button
              aria-label="Фильтровать события выбранного водителя"
              disabled={!driver}
              className={eventFilter ? 'active' : ''}
              onClick={() => setEventFilter(!eventFilter)}
            >
              {eventFilter ? 'Водитель' : 'Все'}
              <ChevronDown size={12} />
            </button>
          </div>
          <div className="events-list" role="log" aria-label="События симуляции">
            {events.length ? (
              events.slice(0, 30).map((e) => (
                <div className={`event ${e.kind}`} key={e.id}>
                  <span className="event-icon">
                    {e.kind === 'done' ? (
                      <Check size={13} />
                    ) : e.kind === 'warning' ? (
                      <Clock3 size={13} />
                    ) : e.kind === 'order' ? (
                      <ArrowDownLeft size={13} />
                    ) : (
                      <Bell size={13} />
                    )}
                  </span>
                  <div>
                    <p>{e.text}</p>
                    <time>{clock(data, e.at)}</time>
                  </div>
                </div>
              ))
            ) : (
              <div className="empty-events">
                <span className="empty-event-icon">
                  <Bell size={24} />
                </span>
                <strong>Здесь начинается движение</strong>
                <p>
                  {eventFilter
                    ? 'У выбранного водителя пока нет событий'
                    : 'Запустите симуляцию, чтобы увидеть заказы, предложения и поездки'}
                </p>
              </div>
            )}
          </div>
        </aside>
      </main>
      <footer className="app-footer">
        <span>
          <span className={`footer-dot ${state.running ? 'running' : ''}`} />
          {state.running ? 'Сценарий выполняется' : 'Готово к экспериментам'}
        </span>
        <span>Локальная сессия · {data.zones.length} зон · 7 CSV-источников</span>
        <button onClick={() => setModal('data')}>
          Как устроена симуляция <ArrowUpRight size={13} />
        </button>
      </footer>
      {modal === 'driver' && (
        <AddDriver data={data} dispatch={dispatch} onAdded={setSelected} onClose={() => setModal(null)} />
      )}
      {modal === 'reset' && (
        <Modal title="Начать сценарий заново?" onClose={() => setModal(null)}>
          <p className="muted">
            Время, заказы и результаты обнулятся. Состав водителей и их настройки сохранятся.
          </p>
          <div className="modal-actions">
            <button className="secondary" onClick={() => setModal(null)}>
              Отмена
            </button>
            <button
              className="primary"
              onClick={() => {
                dispatch({ type: 'reset' })
                setModal(null)
              }}
            >
              <RotateCcw size={16} /> Сбросить сценарий
            </button>
          </div>
        </Modal>
      )}
      {modal === 'data' && (
        <Modal title="Данные и правила симуляции" onClose={() => setModal(null)}>
          <p className="muted">
            Воспроизводим {data.orders.length.toLocaleString('ru-RU')} заказов с начала датасета. Исторические
            результаты заказов не предопределяют исход эксперимента.
          </p>
          <div className="source-table">
            <div className="source-table-head">
              <span>Источник</span>
              <span>Прочитано строк</span>
            </div>
            {data.sources.map((s) => (
              <div key={s.name}>
                <span>
                  {s.name}
                  <small>{(s.bytes / 1024 / 1024).toFixed(1)} МБ на диске</small>
                </span>
                <strong>{s.sampled.toLocaleString('ru-RU')}</strong>
              </div>
            ))}
          </div>
          <div className="data-explanation">
            <p>
              <strong>Распределение.</strong> Умный режим ранжирует заказы по ₽/ч с учётом подачи при{' '}
              {data.offerPolicy.pickupSpeedKmh} км/ч, порог {data.offerPolicy.minimumRate} ₽/ч. Обычный режим
              выбирает ближайшего водителя. Расстояния — из zone_distances. Заказ ждёт 3 минуты; после отказа
              этому водителю повторно не предлагается.
            </p>
            <p>
              <strong>Время.</strong> Автоприём через {data.reactionSeconds} с — медиана реакций в выборке
              уведомлений. Ручной ответ — {data.offerPolicy.notificationSeconds} с для умного предложения и 30
              с для обычного. Подача рассчитана при 30 км/ч, длительность поездки и цена взяты из orders.
            </p>
            <p>
              <strong>Ставки.</strong> Рекомендованная цена ограничена повышением на{' '}
              {Math.round(data.offerPolicy.maxBidIncrease * 100)}%. Отправленная ставка не считается
              выигранным заказом или доходом. Команды используют парсер из jora.
            </p>
            <p>
              <strong>Контекст.</strong> Водители и стартовые зоны — из shifts и feed_snapshots. Спрос —
              zone_demand. Историческое принятие уведомлений: {data.historicalAcceptance}%, средняя ставка:{' '}
              {data.historicalBidPrice} ₽. Это справочные значения.
            </p>
            <p>
              <strong>Карта.</strong> Якутск выбран как подложка. География зон и прямые траектории условные:
              в CSV нет координат. Результаты хранятся в текущей сессии; их можно экспортировать кнопкой в
              шапке.
            </p>
          </div>
        </Modal>
      )}
    </div>
  )
}
