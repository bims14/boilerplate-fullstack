import { useEffect, useRef, useState, type Dispatch } from 'react'
import { MessageSquare, Send, Sparkles, Volume2 } from 'lucide-react'
import {
  assessOffer,
  driverFeed,
  shortlistOffers,
  type OfferCard,
  type OfferPolicy,
  type Action,
  type CommandIntent,
  type Dataset,
  type Driver,
  type State,
} from './engine'

const decimals = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })

type ShortlistedOffer = ReturnType<typeof shortlistOffers>[number]

function OfferRow({
  card,
  details,
  policy,
  canSelect,
  select,
}: {
  card: OfferCard
  details?: ShortlistedOffer
  policy: OfferPolicy
  canSelect: boolean
  select: (id: string) => void
}) {
  const { order } = card
  return (
    <article className={`smart-card ${details || card.recommended ? 'recommended' : ''}`}>
      <div>
        <strong>
          #{order.id} · {order.price.toLocaleString('ru-RU')} ₽
        </strong>
        <span>
          {details ? `${decimals.format(details.perMinute)} ₽/мин` : `${card.rate.toLocaleString('ru-RU')} ₽/ч`}
        </span>
      </div>
      <p>
        Зона {order.from} → {order.to} · {decimals.format(card.pickup / 1000)} км до подачи
      </p>
      {details ? (
        <p className="smart-score-detail">
          Подача ≈ {decimals.format(details.pickupSeconds / 60)} мин · поездка ≈{' '}
          {decimals.format(order.duration / 60)} мин
          {details.cycleSeconds === policy.minimumSeconds && (
            <> · в расчёте от {decimals.format(policy.minimumSeconds / 60)} мин</>
          )}
        </p>
      ) : (
        <div>
          <span>Ставка {card.bid} ₽</span>
          <small>{!card.fits ? 'Вне фильтров' : card.recommended ? 'Выше порога' : 'Ниже порога'}</small>
        </div>
      )}
      {canSelect && (
        <button className="secondary" aria-label={`Выбрать заказ ${order.id}`} onClick={() => select(order.id)}>
          Выбрать заказ
        </button>
      )}
    </article>
  )
}

export function SmartPanel({
  driver,
  data,
  state,
  dispatch,
}: {
  driver: Driver
  data: Dataset
  state: State
  dispatch: Dispatch<Action>
}) {
  const [tab, setTab] = useState<'feed' | 'assistant'>('feed')
  const [command, setCommand] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [voice, setVoice] = useState(false)
  const heard = useRef(new Set<string>())
  const request = useRef<AbortController | null>(null)
  const cards = driverFeed(state, data, driver)
  const shortlist = driver.smart ? shortlistOffers(cards, data.offerPolicy) : []
  const renderOffer = (card: OfferCard, details?: ShortlistedOffer) => (
    <OfferRow
      key={card.order.id}
      card={card}
      details={details}
      policy={data.offerPolicy}
      canSelect={driver.status === 'idle'}
      select={(orderId) => dispatch({ type: 'select-offer', id: driver.id, orderId })}
    />
  )
  const current = state.orders.find((o) => o.id === driver.orderId && o.status === 'offered')
  const latestReply = state.events.find((e) => e.driverId === driver.id && e.kind === 'assistant')
  useEffect(
    () => () => {
      request.current?.abort()
      if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    },
    [],
  )
  useEffect(() => {
    if (!voice || !state.running || !('speechSynthesis' in window)) {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel()
      return
    }
    const card = current ? assessOffer(data, driver, current) : null
    if (!card?.recommended) {
      window.speechSynthesis.cancel()
      return
    }
    const id = `${driver.id}:${current!.id}`
    if (heard.current.has(id)) return
    heard.current.add(id)
    const message = new SpeechSynthesisUtterance(
      `Подача ${card.pickup} метров. Советую ставку ${card.bid} рублей.`,
    )
    message.lang = 'ru-RU'
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(message)
  }, [current, data, driver, voice, state.running])
  useEffect(() => {
    if (state.time === 0) heard.current.clear()
  }, [state.time])
  async function submit(text: string) {
    if (!text.trim() || busy) return
    const controller = new AbortController()
    request.current = controller
    const orderId = current?.id,
      driverId = driver.id
    setBusy(true)
    setError('')
    try {
      const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
      const response = await fetch(`${base}/api/v1/simulation/commands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      })
      if (!response.ok) throw new Error('Не удалось разобрать команду. Проверьте API песочницы.')
      const intent = (await response.json()) as CommandIntent
      dispatch({ type: 'command', id: driverId, orderId, text, intent })
      setCommand('')
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Ошибка команды')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <section className="smart-panel" aria-label="Умные предложения">
      <label className="auto-toggle smart-switch">
        <span>
          <Sparkles size={15} /> Умные предложения
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={driver.smart}
          onChange={() => dispatch({ type: 'settings', id: driver.id, smart: !driver.smart })}
        />
      </label>
      <p className="smart-caption">
        {driver.smart
          ? `Выбираем по ₽/ч · порог ${data.offerPolicy.minimumRate} ₽/ч · ответ ${data.offerPolicy.notificationSeconds} с`
          : 'Обычный режим: ближайший водитель, ответ 30 с'}
      </p>
      <div className="smart-filters">
        <label>
          Цена от, ₽
          <input
            aria-label="Минимальная цена заказа"
            type="number"
            min="0"
            max="10000000"
            step="50"
            value={driver.minPrice}
            onChange={(e) => dispatch({ type: 'settings', id: driver.id, minPrice: Number(e.target.value) })}
          />
        </label>
        <label>
          Подача до, км
          <input
            aria-label="Максимальная подача"
            type="number"
            min="0"
            max={driver.radius}
            step="0.5"
            value={driver.maxPickupKm}
            onChange={(e) =>
              dispatch({ type: 'settings', id: driver.id, maxPickupKm: Number(e.target.value) })
            }
          />
        </label>
      </div>
      <p className="smart-caption">0 — без ограничения. Фильтры действуют на умные предложения.</p>
      <div className="smart-tabs">
        <button className={tab === 'feed' ? 'active' : ''} onClick={() => setTab('feed')}>
          <Sparkles size={14} /> Лента · {cards.length}
        </button>
        <button className={tab === 'assistant' ? 'active' : ''} onClick={() => setTab('assistant')}>
          <MessageSquare size={14} /> Помощник
        </button>
      </div>
      {tab === 'feed' ? (
        <div className="smart-feed">
          {cards.length ? (
            driver.smart ? (
              <>
                {shortlist.length > 0 && (
                  <section aria-label="Рекомендуемые заказы">
                    <h3 className="smart-shortlist-title">Рекомендуемые заказы</h3>
                    <p className="smart-caption">
                      Три ближайшие подачи по вашим фильтрам. Выше заказ с большей выручкой за минуту подачи и поездки.
                    </p>
                    {shortlist.map((card) => renderOffer(card, card))}
                  </section>
                )}
                <details className="smart-all-orders" open={shortlist.length === 0 ? true : undefined}>
                  <summary>Все заказы · {cards.length}</summary>
                  {cards.map((card) => renderOffer(card))}
                </details>
              </>
            ) : (
              cards.map((card) => renderOffer(card))
            )
          ) : (
            <p className="smart-empty">Пока нет доступных заказов в радиусе водителя.</p>
          )}
        </div>
      ) : (
        <div className="assistant-box">
          <p className="smart-caption">
            Команда относится к текущему предложению этого водителя. На паузе время ответа не идёт.
          </p>
          <div className="command-presets">
            {['Бери', 'Пропусти', 'Подскажи ставку', 'Сколько заработал', 'Сбрось фильтры'].map((text) => (
              <button key={text} disabled={busy} onClick={() => void submit(text)}>
                {text}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submit(command)
            }}
          >
            <input
              aria-label="Команда помощнику"
              placeholder="Ставь четыреста…"
              value={command}
              maxLength={1000}
              onChange={(e) => setCommand(e.target.value)}
            />
            <button aria-label="Отправить команду" disabled={busy || !command.trim()}>
              <Send size={17} />
            </button>
          </form>
          {error && (
            <p className="command-error" role="alert">
              {error}
            </p>
          )}
          {latestReply && (
            <p className="assistant-reply" role="status">
              {latestReply.text}
            </p>
          )}
          <label className="auto-toggle">
            <span>
              <Volume2 size={14} /> Озвучивать предложения
            </span>
            <input
              type="checkbox"
              role="switch"
              disabled={!('speechSynthesis' in window)}
              checked={voice}
              onChange={(e) => setVoice(e.target.checked)}
            />
          </label>
          <p className="smart-caption">
            Озвучка браузером. Серверные ASR/TTS и импорт смен из jora сохранены в API Drivee.
          </p>
        </div>
      )}
    </section>
  )
}
