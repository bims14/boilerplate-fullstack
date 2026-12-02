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
      {[7, 13, 19, 12, 16, 8, 11].map((height, i) => (
        <i key={i} style={{ height }} />
      ))}
    </span>
  )
}

function FeedOrder({
  order: o,
  state,
  recommended,
}: {
  order: PhoneOrder
  state: PhoneState
  recommended: boolean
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
            <img src="/voice/rating.svg" alt="" />
            5,0 ·{' '}
            {state.time - o.born < 5 ? 'Сейчас' : Math.max(0, Math.round(state.time - o.born)) + ' сек.'}
          </small>
        </div>
        <strong className="phone-feed-fare">{o.price} ₽</strong>
      </div>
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
      <div className="phone-feed-tags">
        <span>Перевод</span>
        {recommended ? (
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
}: {
  order: PhoneOrder
  state: PhoneState
  dispatch: Dispatch<PhoneAction>
}) {
  const [panel, setPanel] = useState<'message' | 'call' | 'help' | null>(null)
  const panelClose = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!panel) return
    const previous = document.activeElement as HTMLElement | null
    panelClose.current?.focus()
    return () => previous?.focus()
  }, [panel])
  return (
    <section className="phone-trip" aria-label={`Поездка · заказ #${order.id}`}>
      <div className="phone-trip-main" inert={Boolean(panel)}>
        <div className="phone-trip-topbar">
          <button onClick={() => dispatch({ type: 'cancel-trip', id: order.id })}>Отменить поездку</button>
        </div>
        <div className="phone-trip-map" role="group" aria-label={`Маршрут: ${order.from} — ${order.to}`}>
          <img className="phone-trip-map-image" src="/voice/waiting-map.png" alt="Карта маршрута поездки" />
          <div className="phone-trip-map-controls">
            <a
              className="phone-trip-navigator"
              href={`https://yandex.ru/maps/?rtext=${encodeURIComponent(order.from)}~${encodeURIComponent(order.to)}&rtt=auto`}
              target="_blank"
              rel="noreferrer"
            >
              <DesignIcon name="trip-navigation" />
              Навигатор
            </a>
            <button
              className="phone-trip-help"
              aria-label="Помощь в поездке"
              onClick={() => setPanel('help')}
            >
              <DesignIcon name="trip-help" />
            </button>
          </div>
        </div>
        <div className="phone-trip-sheet">
          <div className="phone-trip-details">
            <OrderInfo order={order} compact waiting />
            <div className="phone-trip-contacts">
              <button aria-label="Написать пассажиру" onClick={() => setPanel('message')}>
                <DesignIcon name="trip-message" />
              </button>
              <button aria-label="Позвонить пассажиру" onClick={() => setPanel('call')}>
                <DesignIcon name="trip-call" />
              </button>
            </div>
          </div>
          <div className="phone-trip-action">
            <button onClick={() => dispatch({ type: 'complete' })}>Завершить поездку</button>
          </div>
          <div className="phone-trip-safe-area" aria-hidden="true">
            <span />
          </div>
        </div>
        <div className="phone-visually-hidden" role="status">
          <span>
            Заказ #{order.id} · {order.price} ₽
          </span>
          <span>{state.phase === 'pickup' ? 'Едем к пассажиру' : 'Поездка началась'}</span>
          {order.bidResult === 'accepted' && (
            <span>
              Пассажир согласовал {order.price} ₽ вместо {order.originalPrice} ₽
            </span>
          )}
        </div>
      </div>
      {panel && (
        <div className="phone-trip-panel-backdrop">
          <section
            className="phone-trip-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="phone-trip-panel-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') setPanel(null)
              if (event.key === 'Tab') {
                event.preventDefault()
                panelClose.current?.focus()
              }
            }}
          >
            <h2 id="phone-trip-panel-title">
              {panel === 'help'
                ? 'Помощь в поездке'
                : panel === 'call'
                  ? 'Звонок пассажиру'
                  : 'Сообщение пассажиру'}
            </h2>
            <p>
              {panel === 'help'
                ? `Заказ №${order.id}. Для обращения в поддержку сохраните номер заказа.`
                : `Контакты пассажира ${order.customer} недоступны в демо-режиме.`}
            </p>
            <button ref={panelClose} onClick={() => setPanel(null)}>
              Вернуться к поездке
            </button>
          </section>
        </div>
      )}
    </section>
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
}: {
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
        <div className="phone-app">
          {active && isFeed ? (
            <TripScreen key={active.id} order={active} state={s} dispatch={dispatch} />
          ) : (
            <>
              <div className="phone-app-bar" inert={Boolean(modal)}>
                <a href="#voice-settings" className="phone-round-button" aria-label="Меню приложения">
                  <DesignIcon name="menu" />
                </a>
                <button
                  className={`phone-assistant-status ${(voice?.connectionStatus !== undefined ? voice.connectionStatus === 'listening' : voice?.enabled && (voice.listening || voice.processing || answering)) ? 'engaged' : ''}`}
                  data-connection-status={voice?.connectionStatus}
                  aria-busy={voice?.connectionStatus === 'connecting'}
                  aria-label={answering && responseOrder ? 'Открыть заказ' : 'Говорить'}
                  title={voice?.label}
                  disabled={Boolean(voice && !voice.supported)}
                  onClick={() => {
                    if (answering && responseOrder) {
                      voice?.onStopSpeaking?.()
                      dispatch({ type: 'select', id: responseOrder.id })
                    } else if (voice?.enabled) voice.onSpeak?.()
                    else voice?.onToggle()
                  }}
                >
                  {voice?.enabled && voice.processing ? (
                    <>
                      <img className="phone-spinner" src="/voice/spinner.svg" alt="" />
                      <strong>Проверяю заказы</strong>
                    </>
                  ) : voice?.enabled && voice.listening ? (
                    <>
                      <strong>Слушаю</strong>
                      <VoiceWave />
                    </>
                  ) : answering ? (
                    <span role="status">
                      <strong>
                        {responseOrder ? `${responseOrder.customer} · ${responseOrder.price} ₽` : 'Отвечаю'}
                      </strong>
                      <small>
                        {responseOrder
                          ? `~${responseOrder.tripKm.toLocaleString('ru-RU')} км · Рекомендация`
                          : response?.text}
                      </small>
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
                    className={`phone-round-button ${voice.enabled && (voice.listening || voice.processing || answering) ? 'enabled' : ''}`}
                    aria-label={
                      voice.enabled && (voice.listening || voice.processing)
                        ? 'Отмена'
                        : answering
                          ? 'Закрыть ответ'
                          : 'Дима: голосовое управление лентой'
                    }
                    title={voice.label}
                    aria-pressed={voice.enabled}
                    disabled={!voice.supported}
                    onClick={
                      voice.listening || voice.processing
                        ? voice.onCancel
                        : answering
                          ? voice.onStopSpeaking
                          : voice.onToggle
                    }
                  >
                    <img
                      className="phone-design-icon"
                      src={
                        voice.enabled && (voice.listening || voice.processing || answering)
                          ? '/voice/assistant-close.svg'
                          : '/voice/microphone.svg'
                      }
                      alt=""
                    />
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
                    {sorted.map((o, index) => {
                      const score = estimate(o, s.settings)
                      return (
                        <article
                          key={o.id}
                          className={`phone-feed-card ${score.tier} ${voice?.enabled && !voice.listening && (voice.processing || answering) && responseOrder?.id === o.id ? 'recommended' : ''}`}
                        >
                          <button
                            className="phone-feed-open"
                            aria-label={`Открыть заказ ${o.id}`}
                            onClick={() => dispatch({ type: 'select', id: o.id })}
                          >
                            <span className="phone-order-number">Заказ №{index + 1}</span>
                            <FeedOrder
                              order={o}
                              state={s}
                              recommended={Boolean(
                                voice?.enabled &&
                                !voice.listening &&
                                (voice.processing || answering) &&
                                responseOrder?.id === o.id,
                              )}
                            />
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
              {isFeed && (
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
                {(voice?.draft || voice?.error) && (
                  <p className="phone-header-feedback" role={voice.error ? 'alert' : 'status'}>
                    {voice.error || voice.draft}
                  </p>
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
            </>
          )}
          {modal && <OfferDialog key={modal.id} state={s} order={modal} dispatch={dispatch} />}
        </div>
      </div>
    </div>
  )
}
