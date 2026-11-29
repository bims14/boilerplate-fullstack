import {
  BatteryFull,
  CircleDollarSign,
  CreditCard,
  List,
  Menu,
  Mic,
  MoreVertical,
  Navigation,
  Route,
  Signal,
  Sparkles,
  Star,
  Wifi,
  Wrench,
  X,
} from 'lucide-react'
import {
  estimate,
  bidAcceptanceChance,
  filterSummary,
  visibleOrders,
  rankedOrders,
  type PhoneAction,
  type PhoneOrder,
  type PhoneState,
} from './model'
import { useEffect, useState, type Dispatch } from 'react'
function RouteMap({ order }: { order: PhoneOrder }) {
  return (
    <div className="phone-route-map">
      <svg viewBox="0 0 310 220" role="img" aria-label="Условная схема подачи и доставки">
        <rect width="310" height="220" fill="#f2f0e4" />
        <path
          d="M0 35L310 85M0 100L310 150M0 175L310 225M40 0L0 220M120 0L80 220M200 0L160 220M280 0L240 220"
          stroke="white"
          strokeWidth="12"
        />
        <path d="M20 160L90 120 120 160 50 200Z M210 30L290 50 275 130 210 110Z" fill="#d6e7b7" />
        <path d="M170 -10L133 230" stroke="#f3cd7e" strokeWidth="12" />
        <path d="M170 -10L133 230" stroke="white" strokeWidth="3" />
        <path d="M190 50L170 93 150 180" stroke="#36ad30" strokeWidth="5" fill="none" />
        <path d="M220 25L205 40 190 50" stroke="#42bce9" strokeWidth="5" fill="none" />
        <text x="14" y="62" fill="#aaa68a" fontSize="11">
          Чертаново Северное
        </text>
        <text x="20" y="145" fill="#91b45c" fontSize="10">
          Школьный парк
        </text>
        <text x="195" y="155" fill="#b5ad92" fontSize="10" transform="rotate(-78 195 155)">
          Варшавское шоссе
        </text>
        <circle cx="190" cy="50" r="11" fill="#35b0d7" stroke="white" strokeWidth="3" />
        <text x="190" y="54" textAnchor="middle" fill="white" fontSize="12" fontWeight="bold">
          А
        </text>
        <circle cx="150" cy="180" r="11" fill="#44b72c" stroke="white" strokeWidth="3" />
        <text x="150" y="184" textAnchor="middle" fill="white" fontSize="12" fontWeight="bold">
          Б
        </text>
        <rect x="204" y="21" width="68" height="25" rx="4" fill="#43b9dc" />
        <text x="238" y="37" textAnchor="middle" fill="white" fontSize="12">
          {order.pickupKm} км
        </text>
        <rect x="96" y="125" width="58" height="37" rx="4" fill="#38ad29" />
        <text x="125" y="141" textAnchor="middle" fill="white" fontSize="12">
          {order.tripMin} мин
        </text>
        <text x="125" y="155" textAnchor="middle" fill="white" fontSize="11">
          {order.tripKm} км
        </text>
      </svg>
      <span>Условная схема маршрута</span>
    </div>
  )
}
function OrderInfo({ order: o, compact = false }: { order: PhoneOrder; compact?: boolean }) {
  return (
    <div className={`phone-order-info ${compact ? 'compact' : ''}`}>
      <div className="phone-customer">
        <span>{o.customer[0]}</span>
        <small>{o.customer}</small>
        <small>
          <Star size={8} fill="#f3cf55" color="#f3cf55" />
          5.0
        </small>
        <small>Только что</small>
      </div>
      <div className="phone-addresses">
        <strong>
          <i>А</i>
          {o.from}
        </strong>
        <p>
          <i>Б</i>
          {o.to}
        </p>
        <div className="phone-price">
          <strong>{o.price} ₽</strong>
          <span>Перевод</span>
          <span>Курьер</span>
        </div>
        <p className="phone-comment">{o.comment}</p>
      </div>
    </div>
  )
}
function OfferDialog({
  state,
  order,
  dispatch,
}: {
  state: PhoneState
  order: PhoneOrder
  dispatch: Dispatch<PhoneAction>
}) {
  const score = estimate(order, state.settings)
  const pending = order.status === 'bid'
  const [offerPrice, setOfferPrice] = useState(String(Math.round(order.price * 1.05)))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dispatch({ type: 'close' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dispatch])
  return (
    <div
      className="phone-offer-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) dispatch({ type: 'close' })
      }}
    >
      <section
        role="dialog"
        aria-modal="false"
        className="phone-offer-dialog"
        aria-labelledby="phone-offer-title"
      >
        <div className="phone-offer-heading">
          <div>
            <span>
              <Sparkles size={13} />
              {score.tier === 'great'
                ? 'Очень выгодный заказ'
                : state.modalReason === 'nearby'
                  ? 'Заказ рядом с вами'
                  : 'Предложение заказа'}
            </span>
            <h2 id="phone-offer-title">Заказ #{order.id}</h2>
            {(state.modalUntil !== undefined || state.modalReason) && <small>Смарт-уведомление</small>}
          </div>
          <button aria-label="Закрыть предложение" onClick={() => dispatch({ type: 'close' })}>
            <X size={18} />
          </button>
        </div>
        <div className="phone-offer-body">
          <RouteMap order={order} />
          <OrderInfo order={order} compact />
          <div className="phone-offer-benefit">
            <strong>{score.rate.toLocaleString('ru-RU')} ₽/ч</strong>
            <span>~{Math.round(score.profit)} ₽ после расходов</span>
          </div>
          {pending ? (
            <div className="phone-active-order" role="status">
              <strong>Пассажир рассматривает {order.bid} ₽</strong>
              <p>Шанс согласия {Math.round((order.bidChance ?? 0) * 100)}%. Ожидайте ответа.</p>
            </div>
          ) : (
            <>
              {order.bidResult === 'rejected' && (
                <p className="phone-bid-caption" role="status">
                  Пассажир отклонил {order.bid} ₽. Предложите другую цену.
                </p>
              )}
              <button className="phone-accept" onClick={() => dispatch({ type: 'accept', id: order.id })}>
                Принять за {order.price} ₽
              </button>
              <p className="phone-bid-caption">Предложите свою цену:</p>
              <div className="phone-bids">
                {[5, 10, 20].map((percent) => {
                  const price = Math.round(order.price * (1 + percent / 100))
                  return (
                    <button key={percent} onClick={() => dispatch({ type: 'bid', id: order.id, price })}>
                      {price} ₽ · +{percent}%
                    </button>
                  )
                })}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  dispatch({ type: 'bid', id: order.id, price: Number(offerPrice) })
                }}
              >
                <label className="voice-field">
                  Своя цена, ₽
                  <input
                    type="number"
                    min={order.originalPrice ?? order.price}
                    max="10000000"
                    step="1"
                    value={offerPrice}
                    onChange={(e) => setOfferPrice(e.target.value)}
                  />
                </label>
                <p className="phone-bid-caption">
                  Шанс согласия:{' '}
                  {Math.round(
                    bidAcceptanceChance(order.originalPrice ?? order.price, Number(offerPrice)) * 100,
                  )}
                  % · демо
                </p>
                <button
                  className="phone-accept"
                  disabled={
                    !Number.isFinite(Number(offerPrice)) ||
                    Number(offerPrice) < (order.originalPrice ?? order.price)
                  }
                >
                  Предложить {offerPrice || '—'} ₽
                </button>
              </form>
            </>
          )}
          <button className="phone-close" onClick={() => dispatch({ type: 'close' })}>
            Закрыть
          </button>
          <p className="phone-offer-foot">
            {state.modalUntil !== undefined
              ? `Предложение на экране ещё ${Math.max(0, state.modalUntil - state.time)} с · `
              : ''}
            Скажите «бери», «пропусти» или «повысь на пять процентов»
          </p>
        </div>
      </section>
    </div>
  )
}
export function Phone({
  state: s,
  dispatch,
  voice,
}: {
  state: PhoneState
  dispatch: Dispatch<PhoneAction>
  voice?: {
    draft?: string
    label: string
    enabled: boolean
    listening: boolean
    supported: boolean
    error: string
    onToggle: () => void
  }
}) {
  const feed = visibleOrders(s),
    pendingBid = s.orders.find((o) => o.status === 'bid'),
    active = s.orders.find((o) => o.id === s.activeId),
    modal = s.orders.find(
      (o) =>
        o.id === s.modalId && (o.status === 'bid' || (o.status === 'feed' && estimate(o, s.settings).fits)),
    )
  const sorted = rankedOrders(s)
  const time = `09:${String(41 + Math.floor(s.time / 60)).padStart(2, '0')}`
  return (
    <div className="phone-device">
      <div className="phone-screen">
        <div className="phone-status-bar">
          <span>
            {time}
            <Navigation size={9} fill="currentColor" />
          </span>
          <span>
            <Signal size={13} />
            <Wifi size={13} />
            <BatteryFull size={18} />
          </span>
        </div>
        <div className="phone-app-bar">
          <Menu size={17} />
          <span className="phone-availability">
            <i>{s.phase === 'idle' ? 'Свободен' : s.phase === 'pickup' ? 'На подаче' : 'В поездке'}</i>
          </span>
          <Wrench size={16} />
        </div>
        {voice && (
          <div className="phone-voice-bar">
            <button
              className={voice.listening ? 'listening' : ''}
              aria-label="Эдик: голосовое управление лентой"
              aria-pressed={voice.enabled}
              disabled={!voice.supported}
              onClick={voice.onToggle}
            >
              <Mic size={15} />
              <span>{voice.label}</span>
            </button>
            {voice.draft ? (
              <small>Собираю команду: {voice.draft}</small>
            ) : voice.error ? (
              <small>{voice.error}</small>
            ) : (
              <small>
                {voice.enabled
                  ? '«Эдик» → «прими первый заказ» или «повысь на 50 первый заказ»'
                  : 'Включите один раз и разрешите фоновый микрофон для кодового слова'}
              </small>
            )}
          </div>
        )}
        <div className="phone-content">
          {s.tab === 'feed' || s.tab === 'priority' ? (
            <>
              {(s.settings.minPrice > 0 || s.settings.maxPickup > 0) && (
                <div className="phone-tab-note" role="status">
                  {filterSummary(s.settings)} · найдено {feed.length}
                </div>
              )}
              {s.tab === 'priority' && (
                <div className="phone-tab-note">Заказы по убыванию ожидаемого дохода</div>
              )}
              {pendingBid && (
                <div className="phone-active-order" role="status">
                  <span>Пассажир рассматривает цену</span>
                  <strong>
                    Заказ #{pendingBid.id} · ставка {pendingBid.bid} ₽
                  </strong>
                  <p>
                    Исходная цена {pendingBid.originalPrice} ₽ · шанс согласия{' '}
                    {Math.round((pendingBid.bidChance ?? 0) * 100)}%
                  </p>
                  <small>
                    Ответ через {s.settings.bidDelayMin}–{s.settings.bidDelayMax} с
                  </small>
                </div>
              )}
              {active && (
                <div className="phone-active-order">
                  <span>{s.phase === 'pickup' ? 'Едем к отправителю' : 'Едем к получателю'}</span>
                  <strong>
                    Заказ #{active.id} · {active.price} ₽
                  </strong>
                  <p>{s.phase === 'pickup' ? active.from : active.to}</p>
                  {active.bidResult === 'accepted' && (
                    <p>
                      Пассажир согласовал {active.price} ₽ вместо {active.originalPrice} ₽
                    </p>
                  )}
                  <button onClick={() => dispatch({ type: 'complete' })}>Завершить демо-поездку</button>
                </div>
              )}
              {sorted.map((o, index) => {
                const score = estimate(o, s.settings)
                return (
                  <article
                    key={o.id}
                    className={`phone-feed-card ${score.tier} ${s.focusId === o.id ? 'focused' : ''}`}
                  >
                    <button
                      className="phone-feed-open"
                      aria-label={`Открыть заказ ${o.id}`}
                      onClick={() => dispatch({ type: 'select', id: o.id })}
                    >
                      <div className="phone-feed-meta">Заказ №{index + 1}</div>
                      <OrderInfo order={o} />
                      <MoreVertical className="phone-more" size={15} />
                      {score.tier !== 'ordinary' && (
                        <div className="phone-profitable">
                          <Sparkles size={11} />
                          {score.tier === 'great' ? 'Очень выгодно' : 'Выгодный заказ'}
                          <strong>{score.rate} ₽/ч</strong>
                        </div>
                      )}
                      {o.bidResult === 'rejected' && (
                        <p className="phone-feed-meta">
                          Пассажир отклонил {o.bid} ₽. Попробуйте другую ставку.
                        </p>
                      )}
                      <div className="phone-feed-meta">
                        {o.pickupMin} мин до подачи · {o.tripKm} км поездка
                      </div>
                    </button>
                  </article>
                )
              })}
              {!sorted.length && !active && !pendingBid && (
                <div className="phone-empty">
                  <Route size={32} />
                  <strong>
                    {s.settings.minPrice || s.settings.maxPickup
                      ? 'Нет заказов по вашим фильтрам'
                      : 'Ищем заказы рядом'}
                  </strong>
                  <p>Запустите поток, добавьте заказ или измените фильтры.</p>
                </div>
              )}
            </>
          ) : (
            <div className="phone-summary">
              <CircleDollarSign size={34} />
              <h2>{s.tab === 'income' ? 'Доход за смену' : 'Оплата заказов'}</h2>
              <strong>{s.gross} ₽</strong>
              <p>{s.rides} завершённых поездок</p>
              {s.orders
                .filter((o) => o.status === 'done' || Boolean(o.bidResult))
                .map((o) => (
                  <div key={o.id}>
                    <span>#{o.id}</span>
                    <span>
                      {o.status === 'done'
                        ? `${o.price} ₽`
                        : `Ставка ${o.bid} ₽ · ${o.bidResult === 'accepted' ? 'согласована' : o.bidResult === 'rejected' ? 'отклонена' : o.bidResult === 'expired' ? 'истекла' : 'ожидает'}`}
                    </span>
                  </div>
                ))}
              <small>Демонстрация. Реальные платежи не выполняются.</small>
            </div>
          )}
        </div>
        <div className="phone-promo">Выгодные заказы — рядом с вами</div>
        <nav className="phone-bottom-nav" aria-label="Навигация телефона">
          {(
            [
              { id: 'feed', name: 'Лента заказов', Icon: List },
              { id: 'income', name: 'Доходы', Icon: CircleDollarSign },
              { id: 'priority', name: 'Приоритет', Icon: Star },
              { id: 'payment', name: 'Оплата', Icon: CreditCard },
            ] as const
          ).map((tab) => (
            <button
              className={s.tab === tab.id ? 'active' : ''}
              key={tab.id}
              onClick={() => dispatch({ type: 'tab', tab: tab.id })}
            >
              <tab.Icon size={17} />
              <span>{tab.name}</span>
            </button>
          ))}
        </nav>
        <div className="phone-home-indicator" />
      </div>
      {modal && <OfferDialog key={modal.id} state={s} order={modal} dispatch={dispatch} />}
    </div>
  )
}
