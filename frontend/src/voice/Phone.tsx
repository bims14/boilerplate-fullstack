import {
  BatteryFull,
  CircleDollarSign,
  CreditCard,
  List,
  Menu,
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
  filterSummary,
  visibleOrders,
  type PhoneAction,
  type PhoneOrder,
  type PhoneState,
} from './model'
import { useEffect, type Dispatch } from 'react'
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
            {state.modalUntil !== undefined && <small>Смарт-уведомление</small>}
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
          <button className="phone-accept" onClick={() => dispatch({ type: 'accept', id: order.id })}>
            Принять за {order.price} ₽
          </button>
          <p className="phone-bid-caption">Предложите свою цену:</p>
          <div className="phone-bids">
            {[50, 100, 150].map((extra) => (
              <button
                key={extra}
                onClick={() => dispatch({ type: 'bid', id: order.id, price: order.price + extra })}
              >
                {order.price + extra} ₽
              </button>
            ))}
          </div>
          <button className="phone-close" onClick={() => dispatch({ type: 'close' })}>
            Закрыть
          </button>
          <p className="phone-offer-foot">
            {state.modalUntil !== undefined
              ? `Предложение на экране ещё ${Math.max(0, state.modalUntil - state.time)} с · `
              : ''}
            Скажите «бери», «пропусти» или «ставь четыреста»
          </p>
        </div>
      </section>
    </div>
  )
}
export function Phone({ state: s, dispatch }: { state: PhoneState; dispatch: Dispatch<PhoneAction> }) {
  const feed = visibleOrders(s),
    active = s.orders.find((o) => o.id === s.activeId),
    modal = s.orders.find((o) => o.id === s.modalId && o.status === 'feed' && estimate(o, s.settings).fits)
  const sorted =
    s.tab === 'priority'
      ? [...feed].sort((a, b) => estimate(b, s.settings).rate - estimate(a, s.settings).rate)
      : feed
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
              {active && (
                <div className="phone-active-order">
                  <span>{s.phase === 'pickup' ? 'Едем к отправителю' : 'Едем к получателю'}</span>
                  <strong>
                    Заказ #{active.id} · {active.price} ₽
                  </strong>
                  <p>{s.phase === 'pickup' ? active.from : active.to}</p>
                  <button onClick={() => dispatch({ type: 'complete' })}>Завершить демо-поездку</button>
                </div>
              )}
              {sorted.map((o) => {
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
                      <OrderInfo order={o} />
                      <MoreVertical className="phone-more" size={15} />
                      {score.tier !== 'ordinary' && (
                        <div className="phone-profitable">
                          <Sparkles size={11} />
                          {score.tier === 'great' ? 'Очень выгодно' : 'Выгодный заказ'}
                          <strong>{score.rate} ₽/ч</strong>
                        </div>
                      )}
                      <div className="phone-feed-meta">
                        {o.pickupMin} мин до подачи · {o.tripKm} км поездка
                      </div>
                    </button>
                  </article>
                )
              })}
              {!sorted.length && !active && (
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
                .filter((o) => o.status === 'done' || o.status === 'bid')
                .map((o) => (
                  <div key={o.id}>
                    <span>#{o.id}</span>
                    <span>{o.status === 'done' ? `${o.price} ₽` : `Ставка ${o.bid} ₽ · ожидает`}</span>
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
