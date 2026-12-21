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
  recordedOrders,
  type PhoneAction,
  type PhoneOrder,
  type PhoneState,
} from './model'
import { useEffect, useRef, useState, type Dispatch } from 'react'
import { RouteMap } from './RouteMap'
import { PhoneMenu } from './PhoneMenu'
import { TripMap } from './TripMap'
import { marketReplay } from './marketReplay.generated'

function DesignIcon({ name }: { name: string }) {
  return <img className="phone-design-icon" src={`/voice/${name}.svg`} alt="" />
}
function VoiceWave() {
  return (
    <span className="phone-voice-wave" aria-hidden="true">
      {[7, 13, 19, 12, 16, 8, 11].map((height, i) => (
        <i key={i} style={{ height }} />
      ))}
    </span>
  )
}

function FeedOrder({
  order: o,
  state,
  beneficial,
}: {
  order: PhoneOrder
  state: PhoneState
  beneficial: boolean
}) {
  const { suggested } = assessFare(o, state)
  const km = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
  return (
    <div className="phone-feed-details">
      <div className="phone-feed-identity">
        {o.avatar ? (
          <span className="phone-feed-avatar">
            <img src={o.avatar} alt="" />
          </span>
        ) : (
          <span className="phone-feed-initial">{o.customer[0]}</span>
        )}
        <div className="phone-feed-passenger">
          <strong>{o.customer}</strong>
          <small>
            {!state.scenario && (
              <>
                <img src="/voice/rating.svg" alt="" />
                {o.rating === undefined ? '5,0' : o.rating.toLocaleString('ru-RU')}
                {o.reviews ? ` (${o.reviews})` : ''} ·{' '}
              </>
            )}
            {state.time - o.born < 5 ? 'Сейчас' : Math.max(0, Math.round(state.time - o.born)) + ' сек.'}
          </small>
        </div>
        <strong className="phone-feed-fare">{o.price} ₽</strong>
      </div>
      <div className="phone-feed-journey">
        <div className="phone-feed-route">
          <i>A</i>
          <span aria-label={`Подача ${km(o.pickupKm)} км`}>~{km(o.pickupKm)} км</span>
          <b />
          <span aria-label={`Поездка ${km(o.tripKm)} км`}>
            ~{km(o.tripKm)} км · ~{Math.round(o.tripMin)} мин
          </span>
          <b />
          <i>B</i>
        </div>
        <div className="phone-feed-addresses">
          <div>
            <strong>{o.from}</strong>
            {o.comment && <p className="phone-feed-comment">{o.comment}</p>}
          </div>
          <strong>{o.to}</strong>
        </div>
      </div>
      <div className="phone-feed-tags">
        {!state.scenario && <span>{o.payment === 'cash' ? 'Наличные' : 'Перевод'}</span>}
        {beneficial ? (
          <span className="benefit">Выгодно</span>
        ) : (
          suggested !== undefined && <span>Можно предложить {suggested} ₽</span>
        )}
      </div>
    </div>
  )
}
function OrderInfo({
  order: o,
  compact = false,
  waiting = false,
  offer = false,
  beneficial = false,
}: {
  order: PhoneOrder
  compact?: boolean
  waiting?: boolean
  offer?: boolean
  beneficial?: boolean
}) {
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
              <DesignIcon name={waiting || offer ? 'waiting-rating' : 'rating'} />
              5,0
            </small>
            <small className="phone-customer-age">Только что</small>
          </>
        )}
      </div>
      <div className="phone-addresses">
        <strong>
          <i>{offer ? 'A' : 'А'}</i>
          {o.from}
        </strong>
        <p>
          <i>{offer ? 'B' : 'Б'}</i>
          {o.to}
        </p>
        <div className="phone-price">
          <strong>{o.price} ₽</strong>
          {offer && beneficial && <span className="phone-order-benefit">Выгодно</span>}
          {!historical && !offer && (
            <span className="phone-transfer">
              <DesignIcon name={waiting ? 'waiting-transfer' : compact ? 'courier' : 'transfer'} />
              <span>{compact && !waiting ? 'Курьер' : 'Перевод'}</span>
            </span>
          )}
          {!historical && waiting && (
            <span className="phone-transfer courier">
              <DesignIcon name="waiting-courier" />
              <span>Курьер</span>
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
function TripScreen({
  order,
  state,
  dispatch,
  onComplete,
}: {
  order: PhoneOrder
  state: PhoneState
  dispatch: Dispatch<PhoneAction>
  onComplete: () => void
}) {
  const [panel, setPanel] = useState<'details' | 'message' | 'call' | 'help' | 'complete' | null>(null)
  const dialog = useRef<HTMLElement>(null)
  const ride = state.phase === 'trip'
  const waiting = state.phase === 'waiting'
  const title = ride ? 'Поездка' : waiting ? 'Ожидание пассажира' : 'Подача к пассажиру'
  const remaining = Math.max(0, Math.ceil(state.until - state.time))
  const timer = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
  useEffect(() => {
    if (!panel) return
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => {
      if (previous?.isConnected) previous.focus()
    }
  }, [panel])
  return (
    <section className="phone-trip phone-trip-flow" aria-label={`Поездка · заказ #${order.id}`}>
      <div className="phone-trip-main" inert={Boolean(panel)}>
        <div className="phone-visually-hidden">
          <span>
            Заказ #{order.id} · {order.price} ₽
          </span>
          <span>{ride ? 'Поездка началась' : waiting ? 'Ожидаем пассажира' : 'Едем к пассажиру'}</span>
          {order.bidResult === 'accepted' && (
            <span>
              Пассажир согласовал {order.price} ₽ вместо {order.originalPrice} ₽
            </span>
          )}
        </div>
        <header className="phone-trip-flow-header">
          <span />
          <h2>{title}</h2>
          <button
            className="phone-round-button"
            aria-label="Детали заказа"
            onClick={() => setPanel('details')}
          >
            <img src="/voice/navigation/trip-info.svg" alt="" />
          </button>
        </header>
        <div className="phone-trip-map" role="group" aria-label={`Маршрут: ${order.from} — ${order.to}`}>
          <TripMap order={order} phase={state.phase} />
          {!ride && (
            <div className="phone-trip-progress" role="status">
              <div>
                <strong>{waiting ? 'Время ожидания' : 'До подачи'}</strong>
                <small>{waiting ? 'Вы на месте' : 'Пассажир выбрал вас'}</small>
              </div>
              <b>{timer}</b>
            </div>
          )}
          <div className="phone-trip-map-controls">
            <a
              className="phone-trip-navigator"
              href={
                ride
                  ? `https://yandex.ru/maps/?rtext=${encodeURIComponent(order.from)}~${encodeURIComponent(order.to)}&rtt=auto`
                  : `https://yandex.ru/maps/?text=${encodeURIComponent(order.from)}`
              }
              target="_blank"
              rel="noreferrer"
            >
              <img src="/voice/navigation/trip-navigator.svg" alt="" />
              Навигатор
            </a>
          </div>
        </div>
        <div className="phone-trip-stage-sheet">
          <div className="phone-trip-current-point">
            <p>
              <i className={ride ? 'destination' : ''}>{ride ? 'B' : 'A'}</i>
              {ride ? 'Пункт назначения' : waiting ? 'Место встречи' : 'Место подачи'}
            </p>
            <strong>{ride ? order.to : order.from}</strong>
            <small>{ride ? order.comment || 'Якутск' : 'Якутск'}</small>
          </div>
          <button
            className="phone-trip-primary"
            onClick={() => {
              if (ride) setPanel('complete')
              else dispatch({ type: waiting ? 'start-trip' : 'arrive', id: order.id })
            }}
          >
            {ride ? 'Завершить поездку' : waiting ? 'Начать поездку' : 'Я на месте'}
          </button>
        </div>
        <div className="phone-trip-safe-area" aria-hidden="true">
          <span />
        </div>
      </div>
      {panel && (
        <div
          className="phone-trip-panel-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setPanel(null)
          }}
        >
          <section
            ref={dialog}
            className={`phone-trip-panel ${panel === 'complete' ? 'phone-trip-confirm' : 'phone-trip-order-details'}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="phone-trip-panel-title"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setPanel(null)
              if (event.key === 'Tab') {
                const controls = dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
                const first = controls?.[0],
                  last = controls?.[controls.length - 1]
                if (
                  event.shiftKey &&
                  (document.activeElement === first || document.activeElement === dialog.current)
                ) {
                  event.preventDefault()
                  last?.focus()
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault()
                  first?.focus()
                }
              }
            }}
          >
            <h2 id="phone-trip-panel-title">
              {panel === 'complete'
                ? 'Завершить поездку?'
                : panel === 'details'
                  ? 'Детали заказа'
                  : panel === 'help'
                    ? 'Помощь в поездке'
                    : panel === 'call'
                      ? 'Звонок пассажиру'
                      : 'Сообщение пассажиру'}
            </h2>
            {panel === 'complete' ? (
              <>
                <p>Согласованная цена — {order.price} ₽</p>
                <div className="phone-trip-confirm-actions">
                  <button onClick={() => setPanel(null)}>Продолжить</button>
                  <button onClick={onComplete}>Завершить</button>
                </div>
              </>
            ) : panel === 'details' ? (
              <>
                <OrderInfo order={order} compact waiting />
                <div className="phone-trip-detail-actions">
                  <button onClick={() => setPanel('message')}>Написать пассажиру</button>
                  <button onClick={() => setPanel('call')}>Позвонить пассажиру</button>
                  <button onClick={() => setPanel('help')}>Помощь в поездке</button>
                  <button onClick={() => dispatch({ type: 'cancel-trip', id: order.id })}>
                    Отменить поездку
                  </button>
                </div>
                <button onClick={() => setPanel(null)}>Вернуться к поездке</button>
              </>
            ) : (
              <>
                <p>
                  {panel === 'help'
                    ? `Заказ №${order.id}. Для обращения в поддержку сохраните номер заказа.`
                    : `Контакты пассажира ${order.customer} недоступны в демо-режиме.`}
                </p>
                <button onClick={() => setPanel('details')}>Вернуться к поездке</button>
              </>
            )}
          </section>
        </div>
      )}
    </section>
  )
}

function PassengerRating({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLElement>(null)
  const [rating, setRating] = useState(0)
  useEffect(() => {
    dialog.current?.focus()
  }, [])
  return (
    <div
      className="phone-rating-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="phone-rating-title"
        className="phone-rating-sheet"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
          if (event.key === 'Tab') {
            const buttons = dialog.current?.querySelectorAll('button')
            const first = buttons?.[0],
              last = buttons?.[buttons.length - 1]
            if (
              event.shiftKey &&
              (document.activeElement === first || document.activeElement === dialog.current)
            ) {
              event.preventDefault()
              last?.focus()
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault()
              first?.focus()
            }
          }
        }}
      >
        <div>
          <h2 id="phone-rating-title">Поездка завершена</h2>
          <p>Оцените пассажира</p>
        </div>
        <div className="phone-rating-stars" role="group" aria-label="Оценка пассажира">
          {[1, 2, 3, 4, 5].map((value) => (
            <button
              key={value}
              aria-label={`Поставить ${value} из 5`}
              aria-pressed={rating === value}
              onClick={() => setRating(value)}
            >
              <img
                className={rating >= value ? 'selected' : ''}
                src="/voice/navigation/rating-star.svg"
                alt=""
              />
            </button>
          ))}
        </div>
        <button className="phone-rating-skip" onClick={onClose}>
          Пропустить
        </button>
        <div className="phone-trip-safe-area" aria-hidden="true">
          <span />
        </div>
      </section>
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
  const [showFareGuide, setShowFareGuide] = useState(false)
  const preferredPrice = canUseFare ? suggested! : prices[0]
  const bidOptions = [
    ...new Set([
      preferredPrice,
      ...prices,
      roundFare((order.bidResult === 'rejected' ? (order.bid ?? order.price) : order.price) * 1.5),
    ]),
  ].slice(0, 4)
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
    <div className={`phone-offer-overlay ${pending ? 'phone-waiting-overlay' : 'phone-order-overlay'}`}>
      <section
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        className="phone-offer-dialog"
        aria-labelledby="phone-offer-title"
      >
        {pending ? (
          <div className="phone-waiting-status" role="status">
            <h2 id="phone-offer-title" aria-label={`Заказ #${order.id}`}>
              Предлагаем вашу цену
              <br />
              {order.bid} ₽.
              <br />
              Ожидайте ответа
            </h2>
          </div>
        ) : (
          <RouteMap order={order} smart={smart} />
        )}
        {smart && !pending && (
          <p className="phone-smart-reason">
            {state.modalReason === 'nearby' ? 'Заказ рядом с вами' : 'Очень выгодный заказ'}
          </p>
        )}
        <div className="phone-offer-body">
          <OrderInfo
            order={order}
            compact
            waiting={pending}
            offer={!pending}
            beneficial={estimate(order, state.settings).tier !== 'ordinary'}
          />
          <div className="phone-offer-actions">
            {pending ? null : (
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
                  {bidOptions.map((price, index) => (
                    <button
                      className={index === 0 ? 'preferred' : ''}
                      key={price}
                      onClick={() => dispatch({ type: 'bid', id: order.id, price })}
                    >
                      {price} ₽
                    </button>
                  ))}
                </div>
                <div className="phone-bid-options-footer">
                  <button
                    className="phone-fare-explanation"
                    aria-label="Как рассчитана цена"
                    aria-expanded={showFareGuide}
                    aria-controls="phone-fare-guide"
                    onClick={() => setShowFareGuide(!showFareGuide)}
                  >
                    {canUseFare ? 'Оптимальная' : 'Встречная'}
                    <DesignIcon name="fare-info" />
                  </button>
                  <button
                    className="phone-own-price"
                    aria-label="Редактировать цену"
                    aria-expanded={editing}
                    onClick={() => setEditing(!editing)}
                  >
                    Своя цена
                  </button>
                </div>
                {showFareGuide && (
                  <div id="phone-fare-guide">
                    <div className="phone-fare-guide">
                      <strong>
                        {suggested !== undefined || !range
                          ? `Ориентир встречной цены · ${suggested ?? preferredPrice} ₽`
                          : order.price > range.high
                            ? 'Цена пассажира выше обычного диапазона'
                            : 'Цена пассажира в обычном диапазоне'}
                      </strong>
                      {range ? (
                        <p>
                          Похожие завершённые поездки: {range.low}–{range.high} ₽, медиана {range.typical} ₽.
                        </p>
                      ) : (
                        <p>
                          Ориентир — первая быстрая ставка с надбавкой 5% и округлением вверх до десятков.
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
                        поездка {order.tripMin.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} мин. По
                        цене пассажира останется около {Math.round(current.profit)} ₽ ({current.rate} ₽/ч)
                        после комиссии и расходов.
                      </p>
                      {alternative && (
                        <>
                          <p>
                            В текущей ленте есть заказ с более высокой оценкой · {Math.round(alternative.net)}{' '}
                            ₽ после расходов за {Math.round(alternative.minutes)} мин ({alternative.rate}{' '}
                            ₽/ч).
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
                  </div>
                )}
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
              className={pending ? 'phone-home-dismiss' : 'phone-close'}
              aria-label={smart && !pending ? 'Пропустить заказ' : 'Закрыть предложение'}
              onClick={() => dispatch(smart && !pending ? { type: 'skip', id: order.id } : { type: 'close' })}
            >
              {pending ? null : smart ? 'Пропустить' : 'Закрыть'}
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
  online = true,
  onGoOnline,
}: {
  online?: boolean
  onGoOnline?: () => void
  state: PhoneState
  dispatch: Dispatch<PhoneAction>
  voice?: {
    draft?: string
    label: string
    enabled: boolean
    connectionStatus?: 'idle' | 'connecting' | 'listening'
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
  const [menuOpen, setMenuOpen] = useState(false)
  const [showRating, setShowRating] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const ratingWasOpen = useRef(false)
  useEffect(() => {
    if (ratingWasOpen.current && !showRating) menuButton.current?.focus()
    ratingWasOpen.current = showRating
  }, [showRating])
  const feed = visibleOrders(s),
    pendingBid = s.orders.find((o) => o.status === 'bid'),
    active = s.orders.find((o) => o.id === s.activeId),
    modal = s.orders.find(
      (o) =>
        online &&
        s.modalReason !== 'profitable' &&
        o.id === s.modalId &&
        (o.status === 'bid' || (o.status === 'feed' && estimate(o, s.settings).fits)),
    )
  const sorted = rankedOrders(s)
  const recorded = recordedOrders(s)
  const response = s.logs.find((entry) => entry.kind === 'assistant' || entry.kind === 'action')
  const isFeed = s.tab === 'feed' || s.tab === 'priority'
  const connected = voice?.connectionStatus === undefined || voice.connectionStatus === 'listening'
  const enabled = Boolean(online && voice?.enabled && connected)
  const disconnected = online && voice?.connectionStatus === 'idle' && Boolean(voice.error)
  const connecting = online && voice?.connectionStatus === 'connecting'
  const recommendation = sorted.find((order) => order.id === s.modalId && s.modalReason === 'profitable')
  const listening = enabled && voice?.listening
  const evaluating = enabled && voice?.processing && !listening
  const answering = Boolean(online && voice?.speaking && !modal)
  const assistantState = disconnected
    ? 'disconnected'
    : connecting
      ? 'connecting'
      : listening
        ? 'listening'
        : evaluating
          ? 'evaluating'
          : recommendation
            ? 'recommending'
            : answering
              ? 'replying'
              : 'idle'
  const highlightedId =
    assistantState === 'recommending' || assistantState === 'evaluating' ? recommendation?.id : undefined
  // Keep voice-command numbers tied to the original order of the feed.
  const feedCards = (recorded ?? sorted).map((order, index) => ({
    order,
    number: index + 1,
    score: estimate(order, s.settings),
    recommended: order.id === highlightedId,
  }))
  const rankedCards = [...feedCards].sort(
    (a, b) =>
      Number(b.score.tier !== 'ordinary') - Number(a.score.tier !== 'ordinary') ||
      b.score.rate - a.score.rate ||
      a.order.pickupKm - b.order.pickupKm ||
      a.number - b.number,
  )
  const visibleIds = new Set(feed.map((order) => order.id))
  const beneficialIds = new Set(
    rankedCards
      .filter(({ order, score }) => visibleIds.has(order.id) && score.tier !== 'ordinary')
      .slice(0, 3)
      .map(({ order }) => order.id),
  )
  // Recorded snapshots retain unavailable/filtered cards for context. The
  // highlighted actionable offers must still lead the displayed list.
  const cards = [...rankedCards].sort(
    (a, b) => Number(beneficialIds.has(b.order.id)) - Number(beneficialIds.has(a.order.id)),
  )
  const activeAssistant = assistantState !== 'idle' || (enabled && voice?.connectionStatus === 'listening')
  const time =
    s.historyFrame !== undefined
      ? (s.scenario?.frames ?? marketReplay)[s.historyFrame].timestamp.slice(11, 16)
      : `09:${String(41 + Math.floor(s.time / 60)).padStart(2, '0')}`
  return (
    <div className={`phone-device ${modal?.status === 'bid' ? 'phone-waiting' : ''}`}>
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
        <div className={`phone-app ${!online ? 'phone-offline' : ''}`}>
          <div className="phone-app-content" inert={menuOpen || showRating}>
            {active &&
              isFeed &&
              voice?.connectionStatus !== undefined &&
              voice.connectionStatus !== 'listening' &&
              (voice.error || voice.connectionStatus === 'connecting') && (
                <div
                  className="phone-connection-notice"
                  role={voice.connectionStatus === 'connecting' ? 'status' : 'alert'}
                >
                  <button
                    className="phone-connection-banner"
                    disabled={voice.connectionStatus === 'connecting'}
                    onClick={voice.onToggle}
                    title={voice.error || voice.label}
                  >
                    <strong>
                      {voice.connectionStatus === 'connecting' ? 'Подключаю Яндекс…' : 'Яндекс отключён'}
                    </strong>
                    <span>
                      {voice.connectionStatus === 'connecting'
                        ? 'Подождите немного'
                        : 'Нажмите, чтобы подключить'}
                    </span>
                  </button>
                </div>
              )}
            {active ? (
              <TripScreen
                key={active.id}
                order={active}
                state={s}
                dispatch={dispatch}
                onComplete={() => {
                  dispatch({ type: 'complete' })
                  setShowRating(true)
                }}
              />
            ) : (
              <>
                <div className="phone-app-bar" inert={Boolean(modal)}>
                  <button
                    ref={menuButton}
                    type="button"
                    className="phone-round-button"
                    aria-label="Меню приложения"
                    aria-expanded={menuOpen}
                    aria-haspopup="dialog"
                    onClick={() => setMenuOpen(true)}
                  >
                    <DesignIcon name="menu" />
                  </button>
                  <button
                    className={`phone-assistant-status ${activeAssistant ? 'engaged' : ''} ${disconnected ? 'disconnected' : ''}`}
                    data-assistant-state={assistantState}
                    data-connection-status={voice?.connectionStatus}
                    aria-busy={voice?.connectionStatus === 'connecting' || assistantState === 'evaluating'}
                    aria-label={
                      !online
                        ? 'Voice Assistant'
                        : voice?.connectionStatus === 'idle'
                          ? 'Подключить Яндекс'
                          : connecting
                            ? 'Подключаю Яндекс'
                            : assistantState === 'recommending'
                              ? 'Открыть рекомендованный заказ'
                              : 'Говорить'
                    }
                    title={voice?.label}
                    disabled={!online || connecting || Boolean(voice && !voice.supported)}
                    onClick={() => {
                      if (voice?.connectionStatus === 'idle') {
                        voice.onToggle()
                        return
                      }
                      if (voice?.connectionStatus === 'connecting') return
                      if (assistantState === 'recommending' && recommendation) {
                        voice?.onStopSpeaking?.()
                        dispatch({ type: 'select', id: recommendation.id })
                      } else if (voice?.enabled) voice.onSpeak?.()
                      else voice?.onToggle()
                    }}
                  >
                    {!online ? (
                      <span>
                        <strong>Voice Assistant</strong>
                        <small>Доступен на линии</small>
                      </span>
                    ) : disconnected ? (
                      <span role="status">
                        <strong>Яндекс отключён</strong>
                        <small>Нажмите, чтобы подключить</small>
                      </span>
                    ) : connecting ? (
                      <span role="status">
                        <strong>Подключаю Яндекс…</strong>
                        <small>Подождите немного</small>
                      </span>
                    ) : assistantState === 'evaluating' ? (
                      <>
                        <span className="phone-spinner-slot" aria-hidden="true">
                          <span className="phone-spinner-scale">
                            <img className="phone-spinner" src="/voice/spinner.svg" alt="" />
                          </span>
                        </span>
                        <strong>Проверяю заказы</strong>
                      </>
                    ) : assistantState === 'listening' ? (
                      <>
                        <strong>Слушаю</strong>
                        <VoiceWave />
                      </>
                    ) : assistantState === 'recommending' && recommendation ? (
                      <span role="status">
                        <strong>
                          {recommendation.customer} · {recommendation.price} ₽
                        </strong>
                        <small>
                          ~{recommendation.tripKm.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} км ·
                          Рекомендация
                        </small>
                      </span>
                    ) : assistantState === 'replying' ? (
                      <span role="status">
                        <strong>Отвечаю</strong>
                        <small>{response?.text}</small>
                      </span>
                    ) : (
                      <span>
                        <strong>Voice Assistant</strong>
                        <small>Нажмите, чтобы говорить</small>
                      </span>
                    )}
                  </button>
                  {voice && (
                    <button
                      className={`phone-round-button ${activeAssistant ? 'enabled' : ''}`}
                      aria-label={
                        assistantState === 'recommending'
                          ? 'Закрыть рекомендацию'
                          : assistantState === 'listening' || assistantState === 'evaluating'
                            ? 'Отмена'
                            : assistantState === 'replying'
                              ? 'Закрыть ответ'
                              : 'Дима: голосовое управление лентой'
                      }
                      title={voice.label}
                      aria-pressed={online && voice.enabled}
                      disabled={!online || !voice.supported}
                      onClick={() => {
                        if (assistantState === 'recommending' && recommendation) {
                          voice.onStopSpeaking?.()
                          dispatch({ type: 'close', id: recommendation.id, generation: s.generation })
                        } else if (assistantState === 'listening' || assistantState === 'evaluating')
                          voice.onCancel?.()
                        else if (assistantState === 'replying') voice.onStopSpeaking?.()
                        else voice.onToggle()
                      }}
                    >
                      <img
                        className="phone-design-icon"
                        src={activeAssistant ? '/voice/assistant-close.svg' : '/voice/microphone.svg'}
                        alt=""
                      />
                    </button>
                  )}
                </div>
                <div className="phone-content" inert={Boolean(modal)}>
                  {isFeed && !online ? (
                    <div className="phone-offline-content">
                      <h2>Вы не на линии</h2>
                      <button onClick={onGoOnline}>Выйти на линию</button>
                    </div>
                  ) : s.tab === 'feed' || s.tab === 'priority' ? (
                    <>
                      {(s.settings.minPrice > 0 || s.settings.maxPickup > 0) && (
                        <div className="phone-tab-note" role="status">
                          {filterSummary(s.settings)} · найдено {feed.length}
                        </div>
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
                      {cards.map(({ order: o, number, score, recommended }) => {
                        const beneficial = beneficialIds.has(o.id)
                        return (
                          <article
                            key={o.id}
                            className={`phone-feed-card ${score.tier}${beneficial ? ' phone-feed-card--beneficial' : ''}${recommended ? ' recommended' : ''}`}
                            data-order-id={o.id}
                            aria-label={`Заказ №${number}${recommended ? ' · рекомендован Димой' : ''}`}
                            title={`Оценка модели: ${score.rate} ₽/ч, после расходов ${Math.round(score.profit)} ₽`}
                          >
                            <button
                              className="phone-feed-open"
                              aria-label={`Открыть заказ ${o.id}`}
                              onClick={() => dispatch({ type: 'select', id: o.id })}
                            >
                              <span className="phone-order-number">Заказ №{number}</span>
                              <FeedOrder order={o} state={s} beneficial={beneficial} />
                              <span className="phone-more">
                                <DesignIcon name="more" />
                              </span>
                              {o.bidResult === 'rejected' && (
                                <p className="phone-feed-meta">
                                  Пассажир отклонил {o.bid} ₽. Попробуйте другую ставку.
                                </p>
                              )}
                            </button>
                            {beneficial && (
                              <span className="phone-visually-hidden" role="status">
                                Выгодный заказ №{number}. Доходность {score.rate} рублей в час.
                                {recommendation?.id === o.id &&
                                  ' Дима рекомендует этот заказ. Взять или пропустить?'}
                              </span>
                            )}
                          </article>
                        )
                      })}
                      {!cards.length && !active && !pendingBid && (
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
                {isFeed && online && (
                  <div className="phone-feed-tools" inert={Boolean(modal)}>
                    <button
                      className="phone-order-counter"
                      aria-label="Приоритет заказов"
                      onClick={() => dispatch({ type: 'tab', tab: 'priority' })}
                    >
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
                  {online && (voice?.draft || voice?.error) && (
                    <p className="phone-header-feedback" role={voice.error ? 'alert' : 'status'}>
                      {voice.error || voice.draft}
                    </p>
                  )}
                  <nav className="phone-bottom-nav" aria-label="Навигация телефона">
                    {(
                      [
                        { id: 'feed', name: 'Лента заказов', icon: 'feed' },
                        { id: 'income', name: 'Доходы', icon: 'income' },
                        { id: 'priority', name: 'Доходность', icon: 'priority' },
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
                        <span>{!online && tab.id === 'priority' ? 'Приоритет' : tab.name}</span>
                      </button>
                    ))}
                  </nav>
                </footer>
              </>
            )}
            {modal && <OfferDialog key={modal.id} state={s} order={modal} dispatch={dispatch} />}
          </div>
          <PhoneMenu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            onOrders={() => dispatch({ type: 'tab', tab: 'feed' })}
          />
          {showRating && (
            <PassengerRating
              onClose={() => {
                setShowRating(false)
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
