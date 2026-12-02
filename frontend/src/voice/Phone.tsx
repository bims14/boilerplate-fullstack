import { CircleDollarSign, Route } from 'lucide-react'
import {
  estimate,
  assessFare,
  maximumBid,
  roundFare,
  quickBidPrices,
  filterSummary,
  visibleOrders,
  rankedOrders,
  type PhoneAction,
  type PhoneOrder,
  type PhoneState,
} from './model'
import { useEffect, useRef, useState, type Dispatch } from 'react'
import { RouteMap } from './RouteMap'
import { marketReplay } from './marketReplay.generated'

function DesignIcon({ name }: { name: string }) {
  return <img className="phone-design-icon" src={`/voice/${name}.svg`} alt="" />
}
function VoiceWave() {
  return (
    <span className="phone-voice-wave" aria-hidden="true">
      {[7, 12, 19, 11, 21, 15, 9].map((height, i) => (
        <i key={i} style={{ height }} />
      ))}
    </span>
  )
}

function OrderInfo({ order: o, compact = false }: { order: PhoneOrder; compact?: boolean }) {
  const historical = o.market !== undefined
  return (
    <div className={`phone-order-info ${compact ? 'compact' : ''}`}>
      <div className="phone-customer">
        {o.avatar ? (
          <img className="phone-avatar" src={o.avatar} alt="" width={48} height={48} />
        ) : (
          <span>{o.customer[0]}</span>
        )}
        <small>{o.customer}</small>
        {!historical && (
          <>
            <small>
              <DesignIcon name="rating" />
              5,0
            </small>
            <small>Только что</small>
          </>
        )}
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
          {!historical && (
            <span className="phone-transfer">
              <DesignIcon name={compact ? 'courier' : 'transfer'} />
              <span>{compact ? 'Курьер' : 'Перевод'}</span>
            </span>
          )}
        </div>
        <div className="phone-order-distances">
          <span>Подача {o.pickupKm.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} км</span>
          <span>Поездка {o.tripKm.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} км</span>
        </div>
      </div>
      {o.comment && <p className="phone-comment">{o.comment}</p>}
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
  const pending = order.status === 'bid'
  const smart = Boolean(state.modalReason)
  const { current, market, range, suggested, alternative } = assessFare(order, state)
  const canUseFare = suggested !== undefined && !(order.bidResult === 'rejected' && order.bid === suggested)
  const prices = quickBidPrices(order.bidResult === 'rejected' ? (order.bid ?? order.price) : order.price)
  const [editing, setEditing] = useState(false)
  const [offerPrice, setOfferPrice] = useState(String(prices[0]))
  const dialog = useRef<HTMLElement>(null)
  const roundedPrice = roundFare(Number(offerPrice))
  const validPrice =
    offerPrice.trim() !== '' &&
    Number.isFinite(roundedPrice) &&
    Number(offerPrice) >= (order.originalPrice ?? order.price) &&
    roundedPrice <= maximumBid
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dispatch({ type: 'close' })
      if (e.key === 'Tab') {
        const buttons = dialog.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled)',
        )
        const first = buttons?.[0],
          last = buttons?.[buttons.length - 1]
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          e.preventDefault()
          last?.focus()
        } else if (
          !e.shiftKey &&
          (document.activeElement === last || document.activeElement === dialog.current)
        ) {
          e.preventDefault()
          first?.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      previous?.focus()
    }
  }, [dispatch])
  return (
    <div className="phone-offer-overlay">
      <section
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        className="phone-offer-dialog"
        aria-labelledby="phone-offer-title"
      >
        <RouteMap order={order} smart={smart} />
        {smart && (
          <p className="phone-smart-reason">
            {state.modalReason === 'nearby' ? 'Заказ рядом с вами' : 'Очень выгодный заказ'}
          </p>
        )}
        <div className="phone-offer-body">
          <OrderInfo order={order} compact />
          <div className="phone-offer-actions">
            {pending ? (
              <div className="phone-active-order" role="status">
                <strong>Пассажир рассматривает {order.bid} ₽</strong>
                <p>Ожидайте ответа пассажира.</p>
              </div>
            ) : (
              <>
                <div className="phone-fare-guide">
                  <strong>
                    {suggested !== undefined
                      ? `Ориентир встречной цены · ${suggested} ₽`
                      : !range
                        ? 'Рыночная оценка недоступна'
                        : order.price > range.high
                          ? 'Цена пассажира выше обычного диапазона'
                          : 'Цена пассажира в обычном диапазоне'}
                  </strong>
                  {range && (
                    <p>
                      Похожие завершённые поездки: {range.low}–{range.high} ₽, медиана {range.typical} ₽.
                    </p>
                  )}
                  {market && (
                    <p>
                      В зоне подачи за 15 минут с {market.slot.slice(11, 16)}: {market.orders} заказов,{' '}
                      {market.drivers} водителей в ленте.
                    </p>
                  )}
                  <p>
                    Подача {order.pickupMin.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} мин +
                    поездка {order.tripMin.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} мин. По цене
                    пассажира останется около {Math.round(current.profit)} ₽ ({current.rate} ₽/ч) после
                    комиссии и расходов.
                  </p>
                  {alternative && (
                    <>
                      <p>
                        В текущей ленте есть заказ с более высокой оценкой · {Math.round(alternative.net)} ₽
                        после расходов за {Math.round(alternative.minutes)} мин ({alternative.rate} ₽/ч).
                      </p>
                      <button
                        type="button"
                        onClick={() => dispatch({ type: 'select', id: alternative.order.id })}
                      >
                        Открыть другой заказ
                      </button>
                    </>
                  )}
                  {canUseFare && (
                    <button
                      type="button"
                      onClick={() => {
                        setOfferPrice(String(suggested))
                        setEditing(true)
                      }}
                    >
                      Подставить {suggested} ₽
                    </button>
                  )}
                </div>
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
                  {prices.map((price) => (
                    <button key={price} onClick={() => dispatch({ type: 'bid', id: order.id, price })}>
                      {price} ₽
                    </button>
                  ))}
                  <button
                    aria-label="Редактировать цену"
                    aria-expanded={editing}
                    onClick={() => setEditing(!editing)}
                  >
                    <DesignIcon name="edit" />
                  </button>
                </div>
                {editing && (
                  <form
                    className="phone-custom-price"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (validPrice) dispatch({ type: 'bid', id: order.id, price: roundedPrice })
                    }}
                  >
                    <label className="voice-field">
                      Своя цена, ₽
                      <input
                        autoFocus
                        type="number"
                        inputMode="numeric"
                        min={roundFare(order.originalPrice ?? order.price)}
                        max={maximumBid}
                        step="any"
                        value={offerPrice}
                        onChange={(e) => setOfferPrice(e.target.value)}
                        onBlur={() => {
                          if (validPrice) setOfferPrice(String(roundedPrice))
                        }}
                      />
                    </label>
                    <button className="phone-accept" disabled={!validPrice}>
                      Предложить {validPrice ? roundedPrice : '—'} ₽
                    </button>
                  </form>
                )}
              </>
            )}
            <button
              className="phone-close"
              aria-label={smart ? 'Пропустить заказ' : 'Закрыть предложение'}
              onClick={() => dispatch(smart ? { type: 'skip', id: order.id } : { type: 'close' })}
            >
              {smart ? 'Пропустить' : 'Закрыть'}
            </button>
          </div>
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
    processing?: boolean
    speaking?: boolean
    onSpeak?: () => void
    onCancel?: () => void
    onStopSpeaking?: () => void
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
  const response = s.logs.find((entry) => entry.kind === 'assistant' || entry.kind === 'action')
  const responseOrder = s.orders.find(
    (order) =>
      order.id === (response?.orderId ?? s.focusId) &&
      order.status === 'feed' &&
      order.expires > s.time &&
      estimate(order, s.settings).fits,
  )
  const isFeed = s.tab === 'feed' || s.tab === 'priority'
  const answering = Boolean(voice?.speaking && !modal)
  const time =
    s.historyFrame !== undefined
      ? marketReplay[s.historyFrame].timestamp.slice(11, 16)
      : `09:${String(41 + Math.floor(s.time / 60)).padStart(2, '0')}`
  return (
    <div className="phone-device">
      <div className="phone-screen">
        <div className="phone-status-bar">
          <span>{time}</span>
          <span className="phone-system-icons" aria-hidden="true">
            <span className="phone-signal">
              {[1, 2, 3, 4].map((level) => (
                <DesignIcon key={level} name={`signal-${level}`} />
              ))}
            </span>
            <span className="phone-wifi">
              <DesignIcon name="wifi" />
              <DesignIcon name="wifi-dot" />
            </span>
            <span className="phone-battery">
              <DesignIcon name="battery-outline" />
              <DesignIcon name="battery-fill" />
              <DesignIcon name="battery-cap" />
            </span>
          </span>
        </div>
        <div className="phone-app">
          <div className="phone-app-bar" inert={Boolean(modal)}>
            <a href="#voice-settings" className="phone-round-button" aria-label="Меню приложения">
              <DesignIcon name="menu" />
            </a>
            <span className="phone-availability">
              <i>{s.phase === 'idle' ? 'Свободен' : s.phase === 'pickup' ? 'На подаче' : 'В поездке'}</i>
            </span>
            {voice && (
              <button
                className={`phone-round-button ${voice.enabled ? 'enabled' : ''}`}
                aria-label="Дима: голосовое управление лентой"
                title={voice.label}
                aria-pressed={voice.enabled}
                disabled={!voice.supported}
                onClick={voice.onToggle}
              >
                <DesignIcon name="microphone" />
              </button>
            )}
          </div>
          <div className="phone-content" inert={Boolean(modal)}>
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
                    <span>
                      {active.market === undefined
                        ? s.phase === 'pickup'
                          ? 'Едем к отправителю'
                          : 'Едем к получателю'
                        : s.phase === 'pickup'
                          ? 'Едем к пассажиру'
                          : 'Поездка началась'}
                    </span>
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
                        <span className="phone-order-number">Заказ №{index + 1}</span>
                        <OrderInfo order={o} />
                        <span className="phone-more">
                          <DesignIcon name="more" />
                        </span>
                        {o.bidResult === 'rejected' && (
                          <p className="phone-feed-meta">
                            Пассажир отклонил {o.bid} ₽. Попробуйте другую ставку.
                          </p>
                        )}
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
          {isFeed && !voice?.enabled && (
            <div className="phone-feed-tools">
              <button
                className="phone-order-counter"
                aria-label="Приоритет заказов"
                onClick={() => dispatch({ type: 'tab', tab: 'priority' })}
              >
                <DesignIcon name="counter-background" />
                <DesignIcon name="counter-icon" />
                <span>
                  {s.rides}/{feed.length}
                </span>
              </button>
              <a href="#voice-settings" className="phone-route-filter">
                <DesignIcon name="route" />
                Заказы по пути
              </a>
            </div>
          )}
          <footer className="phone-app-footer" inert={Boolean(modal)}>
            {voice?.enabled && (
              <section
                className={`phone-assistant-card ${answering ? 'answering' : ''}`}
                aria-label="Голосовой помощник"
              >
                {answering ? (
                  <>
                    <div className="phone-answer-heading">
                      <DesignIcon name="speaker" />
                      <strong>Отвечаю</strong>
                      <button aria-label="Закрыть ответ" onClick={voice.onStopSpeaking}>
                        <DesignIcon name="close" />
                      </button>
                    </div>
                    <div className="phone-answer-content" role="status">
                      {responseOrder ? (
                        <>
                          <div className="phone-answer-price">
                            <strong>{responseOrder.price} ₽</strong>
                            <span>~{responseOrder.tripKm.toLocaleString('ru-RU')} км</span>
                          </div>
                          <strong>{responseOrder.to}</strong>
                          <p>{response?.text || 'Заказ в текущей ленте'}</p>
                        </>
                      ) : (
                        <p>{response?.text || 'Озвучиваю результат'}</p>
                      )}
                    </div>
                    {responseOrder && (
                      <button
                        className="phone-action-primary"
                        onClick={() => {
                          voice.onStopSpeaking?.()
                          dispatch({ type: 'select', id: responseOrder.id })
                        }}
                      >
                        Открыть заказ
                      </button>
                    )}
                  </>
                ) : voice.listening || voice.processing ? (
                  <>
                    <span className="phone-recording-icon">
                      <DesignIcon name="microphone" />
                    </span>
                    <div className="phone-listening-status" role="status">
                      <strong>{voice.processing ? 'Распознаю' : 'Слушаю'}</strong>
                      <VoiceWave />
                    </div>
                    <button className="phone-action-secondary" onClick={voice.onCancel}>
                      Отмена
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="phone-action-primary"
                      disabled={!voice.supported}
                      onClick={voice.onSpeak}
                    >
                      Говорить
                    </button>
                    <button className="phone-action-secondary" onClick={voice.onToggle}>
                      Выключить
                    </button>
                  </>
                )}
                {(voice.draft || voice.error) && (
                  <p className="phone-voice-feedback" role={voice.error ? 'alert' : 'status'}>
                    {voice.error || voice.draft}
                  </p>
                )}
              </section>
            )}
            <nav className="phone-bottom-nav" aria-label="Навигация телефона">
              {(
                [
                  { id: 'feed', name: 'Лента заказов', icon: 'feed' },
                  { id: 'income', name: 'Доходы', icon: 'income' },
                  { id: 'priority', name: 'Приоритет', icon: 'priority' },
                  { id: 'payment', name: 'Оплата', icon: 'payment' },
                ] as const
              ).map((tab) => (
                <button
                  className={s.tab === tab.id ? 'active' : ''}
                  aria-current={s.tab === tab.id ? 'page' : undefined}
                  key={tab.id}
                  onClick={() => dispatch({ type: 'tab', tab: tab.id })}
                >
                  <DesignIcon name={tab.icon} />
                  <span>{tab.name}</span>
                </button>
              ))}
            </nav>
          </footer>
          {modal && <OfferDialog key={modal.id} state={s} order={modal} dispatch={dispatch} />}
        </div>
      </div>
    </div>
  )
}
