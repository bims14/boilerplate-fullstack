import type { CommandIntent } from '../sandbox/engine'
import type { MarketContext } from './market'
import { marketReplay } from './marketReplay.generated.ts'
import { defaults, expectedOrderIncome } from '../experiment/engine'
import type { VoiceScenario } from './importScenario'
// Round increases up so a percentage uplift never falls back to the base fare.
export function roundFare(price: number) {
  return Math.ceil(price / 10 - 1e-9) * 10
}
export function quickBidPrices(price: number) {
  return [5, 10, 20].map((percent) => roundFare(price * (1 + percent / 100)))
}
export const maximumBid = 10_000_000
export function sampleBidDelay(minSeconds: number, maxSeconds: number, roll: number) {
  return Math.round((minSeconds + (maxSeconds - minSeconds) * Math.min(1, Math.max(0, roll))) * 1000)
}
export interface PhoneOrder {
  id: string
  from: string
  to: string
  price: number
  pickupKm: number
  pickupMin: number
  tripKm: number
  tripMin: number
  comment: string
  customer: string
  rating?: number
  reviews?: string
  payment?: 'cash' | 'transfer'
  avatar?: string
  market?: MarketContext | null
  economics?: { nextWait: number }
  notificationUntil?: number
  born: number
  expires: number
  status: 'feed' | 'accepted' | 'skipped' | 'bid' | 'done' | 'expired'
  bid?: number
  originalPrice?: number
  bidAttempt?: number
  bidDelayMs?: number
  bidChance?: number
  bidResult?: 'pending' | 'accepted' | 'rejected' | 'expired'
}
export interface PhoneSettings {
  goodRate: number
  greatRate: number
  costPerKm: number
  commission: number
  minPrice: number
  maxPickup: number
  nearbyKm: number
  bidDelayMin: number
  bidDelayMax: number
}
export interface PhoneCommandIntent extends CommandIntent {
  settings?: Partial<PhoneSettings>
  orderIndex?: number
  bidChange?: { unit: 'percent' | 'rubles'; value: number }
}
// Synthetic passenger behaviour, not a model calibrated on real acceptances.
export function bidAcceptanceChance(original: number, offered: number): number {
  if (!Number.isFinite(original) || original <= 0 || !Number.isFinite(offered) || offered < original) return 0
  const uplift = (offered / original - 1) * 100
  const points = [
    [0, 0.98],
    [5, 0.9],
    [10, 0.8],
    [20, 0.55],
    [40, 0.2],
    [100, 0.02],
  ]
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i],
      [prevX, prevY] = points[i - 1]
    if (uplift <= x) return prevY + ((y - prevY) * (uplift - prevX)) / (x - prevX)
  }
  return 0.02
}
export function visibleOrders(s: PhoneState) {
  const available = s.orders.filter(
    (o) => o.status === 'feed' && o.expires > s.time && estimate(o, s.settings).fits,
  )
  if (s.historyFrame === undefined) return available
  const byID = new Map(available.map((order) => [order.id, order]))
  return (s.scenario?.frames ?? marketReplay)[s.historyFrame].orders
    .flatMap(({ id }) => {
      const order = byID.get(id)
      return order ? [order] : []
    })
    .concat(
      available.filter(
        (o) =>
          (o.notificationUntil ?? 0) > s.time &&
          !(s.scenario?.frames ?? marketReplay)[s.historyFrame!].orders.some((item) => item.id === o.id),
      ),
    )
}
export function rankedOrders(s: PhoneState) {
  const feed = visibleOrders(s)
  if (s.scenario) {
    // The full feed is ordered by the same expected net-income score shown
    // on each card. A high gross fare must not outrank a cheaper, better trip.
    return feed.sort(
      (a, b) =>
        Number(estimate(b, s.settings).tier !== 'ordinary') -
          Number(estimate(a, s.settings).tier !== 'ordinary') ||
        estimate(b, s.settings).rate - estimate(a, s.settings).rate ||
        a.pickupKm - b.pickupKm ||
        a.id.localeCompare(b.id),
    )
  }
  return s.tab === 'priority'
    ? feed.sort((a, b) => estimate(b, s.settings).rate - estimate(a, s.settings).rate)
    : feed
}
export function recordedOrders(s: PhoneState): PhoneOrder[] | undefined {
  const { scenario, historyFrame } = s
  if (!scenario?.semifinal || historyFrame === undefined) return undefined
  return scenario.frames[historyFrame].orders.map((order) => ({
    ...order,
    from: `Зона ${order.fromZone}`,
    to: `Зона ${order.toZone}`,
    customer: 'Пассажир',
    comment: '',
    born: s.orders.find((candidate) => candidate.id === order.id)?.born ?? s.time,
    expires: scenario.duration,
    status: 'feed',
  }))
}
export function loadBidTiming() {
  try {
    const raw = JSON.parse(localStorage.getItem('drivee.bid.v1') || '{}')
    const min =
      typeof raw.min === 'number' && Number.isFinite(raw.min) ? Math.min(30, Math.max(0.1, raw.min)) : 1
    const max =
      typeof raw.max === 'number' && Number.isFinite(raw.max)
        ? Math.min(30, Math.max(min, raw.max))
        : Math.max(3, min)
    return { bidDelayMin: min, bidDelayMax: max }
  } catch {
    return { bidDelayMin: 1, bidDelayMax: 3 }
  }
}
export function filterSummary(s: PhoneSettings) {
  return `Цена от ${s.minPrice} ₽; подача ${s.maxPickup ? `до ${s.maxPickup} км` : 'без ограничения'}`
}
function applySettings(s: PhoneState, settings: Partial<PhoneSettings>) {
  for (const key of Object.keys(defaultSettings) as (keyof PhoneSettings)[]) {
    const value = settings[key]
    if (value !== undefined && Number.isFinite(value) && value >= 0 && value <= 10000000)
      s.settings[key] = value
  }
  s.settings.greatRate = Math.max(s.settings.goodRate, s.settings.greatRate)
  s.settings.commission = Math.min(0.7, s.settings.commission)
  s.settings.bidDelayMin = Math.min(30, Math.max(0.1, s.settings.bidDelayMin))
  s.settings.bidDelayMax = Math.min(30, Math.max(0.1, s.settings.bidDelayMax))
  if (settings.bidDelayMin !== undefined)
    s.settings.bidDelayMax = Math.max(s.settings.bidDelayMin, s.settings.bidDelayMax)
  else s.settings.bidDelayMin = Math.min(s.settings.bidDelayMin, s.settings.bidDelayMax)
}
export interface PhoneLog {
  id: number
  at: number
  kind: 'incoming' | 'command' | 'assistant' | 'action' | 'diagnostic'
  text: string
  orderId?: string
  details?: Record<string, unknown>
}
export interface PhoneState {
  time: number
  running: boolean
  sequence: number
  generation: number
  appliedVoiceCommands: string[]
  orders: PhoneOrder[]
  modalId?: string
  modalUntil?: number
  modalReason?: 'profitable' | 'nearby'
  focusId?: string
  activeId?: string
  historyFrame?: number
  scenario?: VoiceScenario
  scenarioStartedAt?: number
  semifinalRestartUsed?: boolean
  lastSpokenOrderId?: string
  lastSpokenOffer?: { id: string; revision: number; price: number }
  contestSpeech?: PhoneLog[]
  notificationIndex?: number
  phase: 'idle' | 'pickup' | 'trip'
  until: number
  alerted: string[]
  settings: PhoneSettings
  logs: PhoneLog[]
  gross: number
  rides: number
  tab: 'feed' | 'income' | 'priority' | 'payment'
}
export const defaultSettings: PhoneSettings = {
  goodRate: 600,
  greatRate: 1800,
  costPerKm: 10,
  commission: 0,
  minPrice: 0,
  maxPickup: 0,
  nearbyKm: 0.5,
  bidDelayMin: 1,
  bidDelayMax: 3,
}
export const pricingPreferencesKey = 'drivee.pricing.v1'
export function loadPricingPreferences() {
  const { costPerKm, commission } = defaultSettings
  const defaults = { costPerKm, commission }
  try {
    const saved = JSON.parse(localStorage.getItem(pricingPreferencesKey) || '{}')
    if (!saved || typeof saved !== 'object') return defaults
    for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
      const value = saved[key]
      if (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= 0 &&
        value <= (key === 'commission' ? 0.7 : maximumBid)
      )
        defaults[key] = value
    }
  } catch {
    // A blocked or corrupted local store falls back to the demo preferences.
  }
  return defaults
}
const templates: Omit<PhoneOrder, 'id' | 'born' | 'expires' | 'status'>[] = [
  {
    from: 'Варшавский бизнес-центр, Варшавское шоссе, 118 к1',
    to: 'Южный, торговый центр, Кировоградская улица, 9 к4',
    price: 250,
    pickupKm: 1.6,
    pickupMin: 7,
    tripKm: 6,
    tripMin: 28,
    customer: 'Юлия',
    avatar: '/voice/nana.png',
    comment: 'От двери до двери. Пакет. Отправитель у входа.',
  },
  {
    from: 'Чертановская улица, 7',
    to: 'Балаклавский проспект, 5',
    price: 410,
    pickupKm: 0.7,
    pickupMin: 3,
    tripKm: 3.2,
    tripMin: 13,
    customer: 'Михаил',
    avatar: '/voice/mariana.png',
    comment: 'Небольшая посылка. Встречу у подъезда.',
  },
  {
    from: 'Сумская улица, 6',
    to: 'Варшавское шоссе, 125',
    price: 330,
    pickupKm: 0.3,
    pickupMin: 2,
    tripKm: 2.4,
    tripMin: 12,
    customer: 'Анна',
    avatar: '/voice/sofia.png',
    comment: 'Документы в конверте. Передать получателю.',
  },
  {
    from: 'Северное Чертаново, 2',
    to: 'Кировоградская улица, 15',
    price: 220,
    pickupKm: 3.4,
    pickupMin: 12,
    tripKm: 5.5,
    tripMin: 24,
    customer: 'Алексей',
    comment: 'Пакет до 5 кг. Домофон 12.',
  },
]
const great: Omit<PhoneOrder, 'id' | 'born' | 'expires' | 'status'> = {
  from: 'Варшавский бизнес-центр, Варшавское шоссе, 118 к1',
  to: 'Южный, торговый центр, Кировоградская улица, 9 к4',
  price: 250,
  pickupKm: 0.9,
  pickupMin: 3,
  tripKm: 1.6,
  tripMin: 4,
  customer: 'Юлия',
  comment: 'От двери до двери. Пакет. Отправитель: главный вход, получатель: вход у перекрёстка.',
}
export function estimate(o: PhoneOrder, s: PhoneSettings) {
  const profit = o.price * (1 - s.commission) - (o.pickupKm + o.tripKm) * s.costPerKm
  const rate = Math.floor(
    o.economics
      ? expectedOrderIncome(profit, o.pickupMin * 60, o.tripMin * 60, o.economics.nextWait, defaults)
      : (profit / Math.max(1, o.pickupMin + o.tripMin)) * 60,
  )
  const fits = o.price >= s.minPrice && (!s.maxPickup || o.pickupKm <= s.maxPickup)
  return {
    profit,
    rate,
    fits,
    tier: (!fits || profit <= 0 || rate < s.goodRate
      ? 'ordinary'
      : rate >= s.greatRate
        ? 'great'
        : 'good') as 'ordinary' | 'good' | 'great',
  }
}
export function assessFare(order: PhoneOrder, state: PhoneState) {
  const current = estimate(order, state.settings)
  const market = order.market
  const range =
    market?.low !== undefined && market.typical !== undefined && market.high !== undefined
      ? { low: market.low, typical: market.typical, high: market.high }
      : undefined
  // The lower edge gives the driver a market-supported starting price without asking for the median.
  const suggested = range && order.price < range.low ? roundFare(range.low) : undefined
  const alternative = visibleOrders(state).reduce<
    { order: PhoneOrder; net: number; rate: number; minutes: number } | undefined
  >((best, other) => {
    if (other.id === order.id) return best
    const score = estimate(other, state.settings)
    if (score.profit <= 0 || score.rate <= (best?.rate ?? current.rate)) return best
    return { order: other, net: score.profit, rate: score.rate, minutes: other.pickupMin + other.tripMin }
  }, undefined)
  return {
    current,
    market,
    range,
    suggested: suggested !== undefined && suggested <= maximumBid ? suggested : undefined,
    alternative,
  }
}

function fareAdvice(order: PhoneOrder, state: PhoneState) {
  const { current, range, suggested, alternative } = assessFare(order, state)
  const net = `После комиссии и расходов останется около ${Math.round(current.profit)} ₽, это ${current.rate} ₽/ч за подачу и поездку.`
  const comparison = alternative ? ` В ленте есть заказ с оценкой ${alternative.rate} ₽/ч.` : ''
  if (!range) {
    const base = order.bidResult === 'rejected' ? (order.bid ?? order.price) : order.price
    return `Предложи ${quickBidPrices(base)[0]} рублей. Это ставка с надбавкой пять процентов и округлением.`
  }
  const price = suggested
    ? `Ориентир встречной цены ${suggested} ₽. Цена пассажира ниже типичного диапазона.`
    : `Обычный диапазон похожих поездок — от ${range.low} до ${range.high} ₽.`
  return `${price} ${net}${comparison}`
}
function log(
  s: PhoneState,
  kind: PhoneLog['kind'],
  text: string,
  orderId?: string,
  details?: Record<string, unknown>,
) {
  s.logs.unshift({ id: ++s.sequence, at: s.time, kind, text, orderId, ...(details ? { details } : {}) })
  s.logs = s.logs.slice(0, 5000)
}
function add(s: PhoneState, kind: 'next' | 'great' | 'nearby') {
  const count = s.orders.length,
    template =
      kind === 'great'
        ? great
        : kind === 'nearby'
          ? { ...templates[0], pickupKm: 0.3, pickupMin: 2 }
          : templates[count % templates.length]
  const o: PhoneOrder = {
    ...template,
    id: `${s.generation + 1}-${1001 + count}`,
    born: s.time,
    expires: s.time + 120,
    status: 'feed',
  }
  s.orders.push(o)
  log(s, 'incoming', `Новый заказ #${o.id} · ${o.price} ₽`, o.id)
}
function applyMarketFrame(s: PhoneState, index: number) {
  const frames = s.scenario?.frames ?? marketReplay
  const frame = frames[index]
  s.historyFrame = index
  const visibleIds = new Set(frame.orders.map((order) => order.id))
  for (const old of s.orders) {
    if (old.status === 'feed' && !visibleIds.has(old.id) && (old.notificationUntil ?? 0) <= s.time)
      old.status = 'expired'
  }
  // Keep the lease until this order actually leaves consecutive snapshots.
  const expiry = (id: string) => {
    if (s.scenario?.semifinal) return s.scenario.duration
    let next = index + 1
    while (next < frames.length && frames[next].orders.some((o) => o.id === id)) next++
    return frames[next]?.at ?? frames.at(-1)!.at + 30
  }
  for (const offer of frame.orders) {
    const old = s.orders.find((order) => order.id === offer.id)
    const expires = Math.min(expiry(offer.id), offer.expiresAt ?? Infinity)
    if (old?.status === 'bid') {
      old.expires = expires
      continue
    }
    if (old && old.status !== 'feed' && old.status !== 'expired') continue
    const order: PhoneOrder = {
      ...offer,
      born: old?.born ?? s.time,
      expires,
      status: 'feed',
      from: `Зона ${offer.fromZone}`,
      to: `Зона ${offer.toZone}`,
      customer: 'Пассажир',
      comment: '',
    }
    if (old) Object.assign(old, order)
    else {
      s.orders.push(order)
      log(s, 'incoming', `Новый заказ #${order.id} · ${order.price} ₽`, order.id)
    }
  }
}

function reconcile(s: PhoneState, allowOffer: boolean) {
  if (s.modalId) {
    const o = s.orders.find((o) => o.id === s.modalId)
    if (
      !o ||
      (o.status === 'feed' && o.expires <= s.time) ||
      !['feed', 'bid'].includes(o.status) ||
      (o.status !== 'bid' &&
        (!estimate(o, s.settings).fits ||
          s.time >= (s.modalUntil ?? Infinity) ||
          (s.modalUntil !== undefined &&
            ((s.modalReason === 'profitable' && estimate(o, s.settings).tier === 'ordinary') ||
              (s.modalReason === 'nearby' &&
                !(s.settings.nearbyKm > 0 && o.pickupKm <= s.settings.nearbyKm))))))
    ) {
      log(s, 'diagnostic', 'Предложение отозвано.', s.modalId, {
        event: 'offer_revoked',
        order_id: s.modalId,
        reason:
          !o || o.status === 'expired' || (o && o.expires <= s.time)
            ? 'order_unavailable'
            : 'offer_or_filters_changed',
      })
      s.modalId = undefined
      s.modalUntil = undefined
      s.modalReason = undefined
    }
  }
  if (!visibleOrders(s).some((o) => o.id === s.focusId)) s.focusId = visibleOrders(s)[0]?.id
  {
    const candidates = rankedOrders(s).filter(
      (o) =>
        o.status === 'feed' &&
        o.expires > s.time &&
        !s.alerted.includes(o.id) &&
        estimate(o, s.settings).fits &&
        ((s.scenario
          ? estimate(o, s.settings).tier !== 'ordinary'
          : estimate(o, s.settings).tier === 'great') ||
          (s.settings.nearbyKm > 0 &&
            o.pickupKm <= s.settings.nearbyKm &&
            (!s.scenario || (o.notificationUntil ?? 0) > s.time))),
    )
    // Offers arriving while the driver is deciding stay in the feed; never queue dialogs.
    if (!allowOffer || s.modalId || s.activeId || s.orders.some((o) => o.status === 'bid')) {
      // Nearby notifications are fleeting; profitable feed candidates can be
      // considered again after the current decision, while still available.
      s.alerted.push(
        ...candidates
          .filter((o) => o.pickupKm <= s.settings.nearbyKm && estimate(o, s.settings).tier === 'ordinary')
          .map((o) => o.id),
      )
      return
    }
    const best = s.scenario
      ? candidates[0]
      : candidates.sort(
          (a, b) =>
            Number(estimate(b, s.settings).tier === 'great') -
              Number(estimate(a, s.settings).tier === 'great') ||
            a.pickupKm - b.pickupKm ||
            estimate(b, s.settings).rate - estimate(a, s.settings).rate,
        )[0]
    if (best) {
      const nearby =
        best.pickupKm <= s.settings.nearbyKm &&
        s.settings.nearbyKm > 0 &&
        (!s.scenario || (best.notificationUntil ?? 0) > s.time)
      s.modalReason = nearby ? 'nearby' : 'profitable'
      s.modalId = best.id
      s.focusId = best.id
      s.modalUntil = nearby ? Math.min(best.expires, best.notificationUntil ?? s.time + 8) : best.expires
      s.alerted.push(best.id)
      log(
        s,
        'assistant',
        `${s.modalReason === 'profitable' ? 'Очень выгодный заказ' : 'Заказ рядом'} #${best.id}: ${estimate(best, s.settings).rate} ₽/ч. Подача ${best.pickupMin} мин.`,
        best.id,
        {
          event: 'offer_presented',
          order_id: best.id,
          reason: s.modalReason,
          profitable: estimate(best, s.settings).tier !== 'ordinary',
          expected_income_per_hour: estimate(best, s.settings).rate,
          net_profit: estimate(best, s.settings).profit,
          voice_eligible: estimate(best, s.settings).tier !== 'ordinary',
        },
      )
    }
  }
}
export function initialPhone(generation = 0, historical = false): PhoneState {
  const s: PhoneState = {
    time: 0,
    running: false,
    sequence: 0,
    generation,
    appliedVoiceCommands: [],
    orders: [],
    phase: 'idle',
    until: 0,
    alerted: [],
    settings: { ...defaultSettings },
    logs: [],
    gross: 0,
    rides: 0,
    tab: 'feed',
  }
  if (historical) applyMarketFrame(s, 0)
  else {
    add(s, 'next')
    add(s, 'next')
  }
  s.focusId = s.orders[0]?.id
  return s
}
export type PhoneAction =
  | { type: 'load-scenario'; scenario: VoiceScenario }
  | { type: 'diagnostic'; text: string; details?: Record<string, unknown> }
  | { type: 'toggle'; startedAt?: number }
  | { type: 'source'; historical: boolean }
  | { type: 'next-market-frame' }
  | { type: 'tick'; holdOffer?: boolean; pauseScenario?: boolean }
  | { type: 'inject'; kind: 'next' | 'great' | 'nearby' }
  | { type: 'select'; id: string }
  | { type: 'close'; id?: string; generation?: number; automatic?: boolean }
  | { type: 'accept' | 'skip'; id: string }
  | { type: 'bid'; id: string; price: number; bidDelayRoll?: number }
  | { type: 'bid-result'; id: string; generation: number; attempt: number; roll: number }
  | { type: 'complete' }
  | { type: 'cancel-trip'; id: string }
  | { type: 'reset' }
  | { type: 'settings'; settings: Partial<PhoneSettings> }
  | { type: 'tab'; tab: PhoneState['tab'] }
  | {
      type: 'command'
      text: string
      orderId?: string
      generation: number
      intent: PhoneCommandIntent
      smartOnly?: boolean
      commandId?: string
      expectedRevision?: number
      bidDelayRoll?: number
    }
function act(
  s: PhoneState,
  id: string | undefined,
  kind: 'accept' | 'skip' | 'bid',
  price = 0,
  delayRoll = 0.5,
): string {
  const o = s.orders.find((o) => o.id === id)
  if (!o || o.status !== 'feed' || o.expires <= s.time || !estimate(o, s.settings).fits)
    return 'Этот заказ уже недоступен. Выберите заказ в ленте.'
  if (s.activeId) return 'Уже есть активная поездка. Сначала завершите её.'
  if (s.orders.some((order) => order.status === 'bid'))
    return 'Дождитесь ответа пассажира на отправленную ставку.'
  if (kind === 'accept') {
    takeOrder(s, o)
    return `Заказ #${o.id} принят за ${o.price} ₽. Едем ${o.market === undefined ? 'к отправителю' : 'к пассажиру'}.`
  }
  if (kind === 'skip') {
    o.status = 'skipped'
    if (s.modalId === o.id) {
      s.modalId = undefined
      s.modalUntil = undefined
    }
    return `Заказ #${o.id} пропущен.`
  }
  if (
    !Number.isFinite(price) ||
    Math.round(price) < (o.originalPrice ?? o.price) ||
    price <= 0 ||
    roundFare(price) > maximumBid
  )
    return 'Предложите цену не ниже исходной, до 10 000 000 ₽.'
  o.originalPrice ??= o.price
  o.bid = roundFare(price)
  o.bidAttempt = (o.bidAttempt ?? 0) + 1
  o.bidChance = bidAcceptanceChance(o.originalPrice, o.bid)
  o.bidResult = 'pending'
  o.bidDelayMs = sampleBidDelay(s.settings.bidDelayMin, s.settings.bidDelayMax, delayRoll)
  o.status = 'bid'
  if (s.modalId !== o.id) s.modalReason = undefined
  s.modalId = o.id
  s.modalUntil = undefined
  if (o.market !== undefined) return `Демо-ставка ${o.bid} ₽ по #${o.id} отправлена. Ждём ответ.`
  return `Ставка ${o.bid} ₽ по #${o.id} отправлена. Шанс согласия ${Math.round(o.bidChance * 100)}%. Ждём ответ пассажира.`
}
function takeOrder(s: PhoneState, o: PhoneOrder) {
  o.status = 'accepted'
  s.activeId = o.id
  s.phase = 'pickup'
  s.until = s.time + o.pickupMin * 60
  s.modalId = undefined
  s.modalUntil = undefined
}
function resolveBid(s: PhoneState, a: Extract<PhoneAction, { type: 'bid-result' }>) {
  const o = s.orders.find((order) => order.id === a.id)
  if (
    !o ||
    o.status !== 'bid' ||
    o.bidAttempt !== a.attempt ||
    a.generation !== s.generation ||
    !Number.isFinite(a.roll) ||
    a.roll < 0 ||
    a.roll >= 1
  )
    return
  if (o.expires <= s.time) {
    o.status = 'expired'
    o.bidResult = 'expired'
    log(s, 'action', `Заказ #${o.id} истёк до ответа на ставку.`, o.id)
  } else if (!s.activeId && a.roll < (o.bidChance ?? 0)) {
    o.price = o.bid!
    o.bidResult = 'accepted'
    takeOrder(s, o)
    log(s, 'action', `Пассажир согласился на ${o.price} ₽. Заказ #${o.id} принят. Едем к отправителю.`, o.id)
  } else {
    o.status = 'feed'
    o.bidResult = 'rejected'
    s.focusId = o.id
    if (s.modalId === o.id && s.modalReason)
      s.modalUntil = s.modalReason === 'profitable' ? o.expires : s.time + 8
    log(
      s,
      'action',
      `Пассажир отклонил ${o.bid} ₽ по #${o.id}. Можно предложить другую цену или принять исходные ${o.price} ₽.`,
      o.id,
    )
  }
}
function finish(s: PhoneState) {
  const o = s.orders.find((o) => o.id === s.activeId)
  if (!o) return
  o.status = 'done'
  s.gross += o.price
  s.rides++
  s.activeId = undefined
  s.phase = 'idle'
  s.until = 0
  log(s, 'action', `Заказ #${o.id} завершён · +${o.price} ₽`, o.id)
}
export function phoneReducer(state: PhoneState, a: PhoneAction): PhoneState {
  // Interactive CSV replay pauses its clock, rather than extending an expired
  // order lease or applying a spoken decision to a different snapshot.
  if (
    a.type === 'tick' &&
    a.pauseScenario &&
    state.scenario &&
    !state.scenario.semifinal &&
    state.modalUntil !== undefined &&
    !state.activeId &&
    state.orders.some((o) => o.id === state.modalId && o.status === 'feed' && o.expires > state.time)
  )
    return state

  if (a.type === 'load-scenario' || (a.type === 'reset' && state.scenario)) {
    const scenario = a.type === 'load-scenario' ? a.scenario : state.scenario!
    const earlyRestart = a.type === 'reset' && scenario.semifinal && state.running
    if (earlyRestart && (state.time >= 120 || state.semifinalRestartUsed)) return state
    const fresh = initialPhone(state.generation + 1)
    fresh.orders = []
    fresh.logs = []
    fresh.settings = { ...state.settings }
    if (a.type === 'load-scenario')
      fresh.settings.goodRate = scenario.semifinal ? defaultSettings.goodRate : defaults.minRate
    fresh.scenario = scenario
    fresh.semifinalRestartUsed = Boolean(earlyRestart)
    fresh.notificationIndex = 0
    applyMarketFrame(fresh, 0)
    fresh.tab = 'priority'
    log(
      fresh,
      'diagnostic',
      `Загружен сценарий: ${scenario.name}. ${scenario.orders.length} заказов, ${scenario.frames.length} снимков.`,
      undefined,
      { event: 'scenario_loaded', silent: true },
    )
    return fresh
  }
  if (a.type === 'reset' || a.type === 'source') {
    const historical = a.type === 'source' ? a.historical : state.historyFrame !== undefined
    const fresh = initialPhone(state.generation + 1, historical)
    if (a.type === 'source') fresh.settings = { ...state.settings }
    fresh.settings.bidDelayMin = state.settings.bidDelayMin
    fresh.settings.bidDelayMax = state.settings.bidDelayMax
    fresh.settings.costPerKm = state.settings.costPerKm
    fresh.settings.commission = state.settings.commission
    return fresh
  }
  if (a.type === 'tick' && !state.running) return state
  if (
    state.scenario?.semifinal &&
    (a.type === 'next-market-frame' || (a.type === 'toggle' && state.scenarioStartedAt !== undefined))
  )
    return state
  if (
    a.type === 'close' &&
    a.automatic &&
    state.orders.some(
      (o) =>
        o.id === state.modalId &&
        (o.status === 'bid' ||
          (state.modalReason === 'profitable' && o.status === 'feed' && o.expires > state.time)),
    )
  )
    return state
  if (a.type === 'command' && a.generation !== state.generation) return state
  if (a.type === 'command' && a.commandId) {
    const order = state.orders.find((o) => o.id === a.orderId)
    if (
      state.appliedVoiceCommands.includes(a.commandId) ||
      !order ||
      order.status !== 'feed' ||
      order.expires <= state.time ||
      state.activeId ||
      state.orders.some((o) => o.status === 'bid') ||
      a.expectedRevision !== (order.bidAttempt ?? 0) ||
      !estimate(order, state.settings).fits
    )
      return state
  }
  if (
    a.type === 'command' &&
    a.smartOnly &&
    (state.modalId !== a.orderId || state.modalUntil === undefined || state.time >= state.modalUntil)
  )
    return state
  if (
    a.type === 'close' &&
    ((a.id && a.id !== state.modalId) || (a.generation !== undefined && a.generation !== state.generation))
  )
    return state
  if (
    a.type === 'bid-result' &&
    (a.generation !== state.generation ||
      !state.orders.some((o) => o.id === a.id && o.status === 'bid' && o.bidAttempt === a.attempt))
  )
    return state
  const s = structuredClone({ ...state, scenario: undefined, contestSpeech: undefined }) as PhoneState
  s.scenario = state.scenario
  s.contestSpeech = state.contestSpeech
  if (a.type === 'diagnostic') {
    log(s, 'diagnostic', a.text, undefined, a.details)
    if (
      s.scenario?.semifinal &&
      s.scenarioStartedAt !== undefined &&
      (a.details?.generation === undefined || a.details.generation === s.generation)
    ) {
      const event = a.details?.event
      if (
        event === 'recommend' ||
        event === 'announce' ||
        event === 'speech_started' ||
        event === 'speech_finished' ||
        event === 'speech_transcript' ||
        event === 'speech_interrupted' ||
        event === 'driver_speech'
      ) {
        s.contestSpeech = [...(s.contestSpeech ?? []), s.logs[0]]
      }
      if ((event === 'recommend' || event === 'announce') && typeof a.details?.order_id === 'string') {
        s.lastSpokenOrderId = a.details.order_id
        const order = s.orders.find((candidate) => candidate.id === s.lastSpokenOrderId)
        s.lastSpokenOffer = order
          ? {
              id: order.id,
              revision: typeof a.details.revision === 'number' ? a.details.revision : (order.bidAttempt ?? 0),
              price: typeof a.details.price === 'number' ? a.details.price : order.price,
            }
          : undefined
      }
    }
    return s
  }
  if (a.type === 'bid-result') resolveBid(s, a)
  if (a.type === 'toggle') {
    s.running = !s.running
    if (s.scenario?.semifinal) s.scenarioStartedAt = a.startedAt ?? Date.now()
  }
  if (a.type === 'tab') s.tab = a.tab
  if (a.type === 'inject' && s.historyFrame === undefined) add(s, a.kind)
  if (
    a.type === 'next-market-frame' &&
    s.historyFrame !== undefined &&
    !s.activeId &&
    !s.orders.some((o) => o.status === 'bid')
  ) {
    const next = (s.scenario?.frames ?? marketReplay)[s.historyFrame + 1]
    if (next) {
      s.time = next.at
      applyMarketFrame(s, s.historyFrame + 1)
    }
  }
  if (a.type === 'settings') applySettings(s, a.settings)
  if (a.type === 'select') {
    const o = s.orders.find((o) => o.id === a.id)
    if (o?.status === 'feed' && estimate(o, s.settings).fits) {
      s.focusId = o.id
      s.modalId = o.id
      s.modalUntil = undefined
      s.modalReason = undefined
      if (!s.alerted.includes(o.id)) s.alerted.push(o.id)
    }
  }
  if (a.type === 'close') {
    s.modalId = undefined
    s.modalUntil = undefined
  }
  if (a.type === 'accept' || a.type === 'skip' || a.type === 'bid')
    log(
      s,
      'action',
      act(s, a.id, a.type, a.type === 'bid' ? a.price : 0, a.type === 'bid' ? a.bidDelayRoll : undefined),
      a.id,
    )
  if (a.type === 'complete') finish(s)
  if (a.type === 'cancel-trip' && s.activeId === a.id) {
    const order = s.orders.find((o) => o.id === a.id && o.status === 'accepted')
    if (order) {
      order.status = 'skipped'
      s.activeId = undefined
      s.phase = 'idle'
      s.until = 0
      s.modalId = undefined
      s.modalUntil = undefined
      s.modalReason = undefined
      log(s, 'action', `Поездка по заказу #${order.id} отменена.`, order.id)
    }
  }
  if (a.type === 'tick') {
    if (a.holdOffer && !s.scenario?.semifinal && s.modalUntil !== undefined && s.modalReason !== 'profitable')
      s.modalUntil++
    s.time++
    for (const o of s.orders) if (o.status === 'feed' && o.expires <= s.time) o.status = 'expired'
    if (s.activeId && s.time >= s.until) {
      const o = s.orders.find((o) => o.id === s.activeId)!
      if (s.phase === 'pickup') {
        s.phase = 'trip'
        s.until = s.time + o.tripMin * 60
        log(
          s,
          'action',
          o.market === undefined ? 'Посылка получена, едем к получателю' : 'Поездка началась',
          o.id,
        )
      } else finish(s)
    }
    if (s.historyFrame !== undefined) {
      const frames = s.scenario?.frames ?? marketReplay
      while (frames[s.historyFrame + 1] && s.time >= frames[s.historyFrame + 1].at)
        applyMarketFrame(s, s.historyFrame + 1)
      if (
        !frames[s.historyFrame + 1] &&
        (!s.activeId || s.scenario?.semifinal) &&
        s.time >= (s.scenario?.duration ?? frames[s.historyFrame].at + 30)
      )
        s.running = false
      if (s.scenario) {
        while (s.scenario.notifications[s.notificationIndex ?? 0]?.at <= s.time) {
          const event = s.scenario.notifications[s.notificationIndex ?? 0]
          s.notificationIndex = (s.notificationIndex ?? 0) + 1
          if (event.at + 8 <= s.time) continue
          const template = s.scenario.orders.find((o) => o.id === event.orderId)
          let order = s.orders.find((o) => o.id === event.orderId)
          if (
            template &&
            (!order || order.status === 'expired') &&
            (template.expiresAt ?? Infinity) > s.time
          ) {
            const incoming: PhoneOrder = {
              ...template,
              price: event.price,
              pickupKm: event.pickupKm,
              pickupMin: (event.pickupKm / defaults.speedKmh) * 60,
              id: event.orderId,
              from: `Зона ${template.fromZone}`,
              to: `Зона ${template.toZone}`,
              customer: 'Пассажир',
              comment: '',
              born: s.time,
              expires: Math.min(event.at + 8, template.expiresAt ?? Infinity),
              status: 'feed',
            }
            if (order) Object.assign(order, incoming)
            else {
              s.orders.push(incoming)
              order = incoming
            }
          }
          if (order?.status === 'feed') {
            order.price = event.price
            order.pickupKm = event.pickupKm
            order.pickupMin = (event.pickupKm / defaults.speedKmh) * 60
            order.notificationUntil = event.at + 8
            if (
              order.pickupKm <= s.settings.nearbyKm &&
              !a.holdOffer &&
              !s.modalId &&
              !s.activeId &&
              !s.orders.some((o) => o.status === 'bid') &&
              estimate(order, s.settings).fits
            ) {
              s.modalId = order.id
              s.modalReason = 'nearby'
              s.modalUntil = Math.min(order.expires, event.at + 8)
              s.focusId = order.id
              if (!s.alerted.includes(order.id)) s.alerted.push(order.id)
              log(s, 'assistant', `Заказ рядом #${order.id}: ${event.price} ₽.`, order.id, {
                event: 'offer_presented',
                order_id: order.id,
                reason: 'nearby',
                profitable: estimate(order, s.settings).tier !== 'ordinary',
                voice_eligible: estimate(order, s.settings).tier !== 'ordinary',
              })
            }
          }
        }
        if (s.scenario.semifinal) {
          const currentIds = new Set(s.scenario.frames[s.historyFrame].orders.map((order) => order.id))
          for (const order of s.orders) {
            if (!currentIds.has(order.id) && (order.notificationUntil ?? 0) <= s.time) {
              if (order.status === 'feed') order.status = 'expired'
              if (order.status === 'bid') order.expires = Math.min(order.expires, s.time)
            }
          }
        }
      }
    } else if (s.time % 8 === 0 && s.orders.length < 50) {
      add(s, s.orders.length % 5 === 4 ? 'great' : 'next')
    }
  }
  if (a.type === 'command') {
    if (a.commandId) s.appliedVoiceCommands = [...s.appliedVoiceCommands.slice(-127), a.commandId]
    log(s, 'command', a.text, a.orderId, {
      intent: a.intent,
      generation: a.generation,
      smartOnly: Boolean(a.smartOnly),
    })
    let response = 'Не распознано. Скажите «бери», «пропусти», «ставь четыреста» или задайте фильтры.'
    const c = a.intent,
      o = s.orders.find((o) => o.id === a.orderId)
    if (c.kind === 'accept' || c.kind === 'skip' || c.kind === 'bid')
      response = act(
        s,
        a.orderId,
        c.kind,
        c.bidChange && o
          ? Math.round(
              (o.bidResult === 'rejected' ? (o.bid ?? o.price) : o.price) *
                (c.bidChange.unit === 'percent' ? 1 + c.bidChange.value / 100 : 1) +
                (c.bidChange.unit === 'rubles' ? c.bidChange.value : 0),
            )
          : c.price,
        a.bidDelayRoll,
      )
    else if (c.kind === 'select') {
      if (o?.status === 'feed' && o.expires > s.time && estimate(o, s.settings).fits) {
        s.focusId = o.id
        s.modalId = o.id
        s.modalUntil = undefined
        s.modalReason = undefined
        if (!s.alerted.includes(o.id)) s.alerted.push(o.id)
        response = `Выбран заказ #${o.id}, ${o.price} ₽.`
      } else response = 'Этот заказ уже недоступен. Обновите выбор в ленте.'
    } else if (c.kind === 'earnings') response = `Заработано ${s.gross} ₽, завершено ${s.rides} поездок.`
    else if (c.kind === 'filter') {
      applySettings(
        s,
        c.settings ?? {
          ...(c.price > 0 ? { minPrice: c.price } : {}),
          ...(c.pickup_m > 0 ? { maxPickup: c.pickup_m / 1000 } : {}),
        },
      )
      response = `Фильтры обновлены. ${filterSummary(s.settings)}. В ленте: ${visibleOrders(s).length}. Автоматическое принятие не включено.`
    } else if (c.kind === 'settings' && c.settings) {
      applySettings(s, c.settings)
      response = `Настройки ленты: выгодные от ${s.settings.goodRate} ₽/ч, очень выгодные от ${s.settings.greatRate} ₽/ч, расходы ${s.settings.costPerKm} ₽/км, комиссия ${Math.round(s.settings.commission * 100)}%.`
    } else if (c.kind === 'reset') {
      s.settings.minPrice = 0
      s.settings.maxPickup = 0
      response = `Фильтры сброшены. ${filterSummary(s.settings)}. В ленте: ${visibleOrders(s).length}.`
    } else if (c.kind === 'announce' || c.kind === 'suggest')
      response =
        o?.status === 'feed' && o.expires > s.time
          ? c.kind === 'suggest'
            ? fareAdvice(o, s)
            : `Заказ #${o.id}: ${o.price} ₽, подача ${o.pickupMin} мин, ожидаемый доход ${estimate(o, s.settings).rate} ₽/ч.`
          : 'Этот заказ уже недоступен. Выберите заказ в ленте.'
    log(s, 'assistant', response, a.orderId, { intent: c.kind })
  }
  reconcile(
    s,
    (a.type === 'tick' || !state.modalId) &&
      !state.activeId &&
      !state.orders.some((o) => o.status === 'bid') &&
      !(a.type === 'tick' && (a.holdOffer || (s.scenario?.semifinal && !s.running))),
  )
  return s
}
