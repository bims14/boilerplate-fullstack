import type { CommandIntent } from '../sandbox/engine'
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
  born: number
  expires: number
  status: 'feed' | 'accepted' | 'skipped' | 'bid' | 'done' | 'expired'
  bid?: number
}
export interface PhoneSettings {
  goodRate: number
  greatRate: number
  costPerKm: number
  commission: number
  minPrice: number
  maxPickup: number
  nearbyKm: number
}
export interface PhoneCommandIntent extends CommandIntent {
  settings?: Partial<PhoneSettings>
}
export function visibleOrders(s: PhoneState) {
  return s.orders.filter((o) => o.status === 'feed' && o.expires > s.time && estimate(o, s.settings).fits)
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
}
export interface PhoneLog {
  id: number
  at: number
  kind: 'incoming' | 'command' | 'assistant' | 'action'
  text: string
  orderId?: string
}
export interface PhoneState {
  time: number
  running: boolean
  sequence: number
  generation: number
  orders: PhoneOrder[]
  modalId?: string
  modalUntil?: number
  modalReason?: 'profitable' | 'nearby'
  focusId?: string
  activeId?: string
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
  const rate = Math.floor((profit / Math.max(1, o.pickupMin + o.tripMin)) * 60)
  const fits = o.price >= s.minPrice && (!s.maxPickup || o.pickupKm <= s.maxPickup)
  return {
    profit,
    rate,
    fits,
    tier: (!fits || rate < s.goodRate ? 'ordinary' : rate >= s.greatRate ? 'great' : 'good') as
      'ordinary' | 'good' | 'great',
  }
}
function log(s: PhoneState, kind: PhoneLog['kind'], text: string, orderId?: string) {
  s.logs.unshift({ id: ++s.sequence, at: s.time, kind, text, orderId })
  s.logs = s.logs.slice(0, 100)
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
function reconcile(s: PhoneState, allowOffer: boolean) {
  if (s.modalId) {
    const o = s.orders.find((o) => o.id === s.modalId)
    if (
      !o ||
      o.status !== 'feed' ||
      !estimate(o, s.settings).fits ||
      s.time >= (s.modalUntil ?? Infinity) ||
      (s.modalUntil !== undefined &&
        estimate(o, s.settings).tier !== 'great' &&
        !(s.settings.nearbyKm > 0 && o.pickupKm <= s.settings.nearbyKm))
    ) {
      s.modalId = undefined
      s.modalUntil = undefined
    }
  }
  if (!visibleOrders(s).some((o) => o.id === s.focusId)) s.focusId = visibleOrders(s)[0]?.id
  {
    const candidates = s.orders.filter(
      (o) =>
        o.status === 'feed' &&
        o.expires > s.time &&
        !s.alerted.includes(o.id) &&
        estimate(o, s.settings).fits &&
        (estimate(o, s.settings).tier === 'great' ||
          (s.settings.nearbyKm > 0 && o.pickupKm <= s.settings.nearbyKm)),
    )
    // Offers arriving while the driver is deciding stay in the feed; never queue dialogs.
    if (!allowOffer || s.modalId || s.activeId) {
      s.alerted.push(...candidates.map((o) => o.id))
      return
    }
    const best = candidates.sort(
      (a, b) =>
        Number(estimate(b, s.settings).tier === 'great') - Number(estimate(a, s.settings).tier === 'great') ||
        a.pickupKm - b.pickupKm ||
        estimate(b, s.settings).rate - estimate(a, s.settings).rate,
    )[0]
    if (best) {
      s.modalReason = estimate(best, s.settings).tier === 'great' ? 'profitable' : 'nearby'
      s.modalId = best.id
      s.focusId = best.id
      s.modalUntil = s.time + 8
      s.alerted.push(best.id)
      log(
        s,
        'assistant',
        `${s.modalReason === 'profitable' ? 'Очень выгодный заказ' : 'Заказ рядом'} #${best.id}: ${estimate(best, s.settings).rate} ₽/ч. Подача ${best.pickupMin} мин.`,
        best.id,
      )
    }
  }
}
export function initialPhone(generation = 0): PhoneState {
  const s: PhoneState = {
    time: 0,
    running: false,
    sequence: 0,
    generation,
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
  add(s, 'next')
  add(s, 'next')
  s.focusId = s.orders[0].id
  return s
}
export type PhoneAction =
  | { type: 'toggle' }
  | { type: 'tick'; holdOffer?: boolean }
  | { type: 'inject'; kind: 'next' | 'great' | 'nearby' }
  | { type: 'select'; id: string }
  | { type: 'close'; id?: string; generation?: number }
  | { type: 'accept' | 'skip'; id: string }
  | { type: 'bid'; id: string; price: number }
  | { type: 'complete' }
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
    }
function act(s: PhoneState, id: string | undefined, kind: 'accept' | 'skip' | 'bid', price = 0): string {
  const o = s.orders.find((o) => o.id === id)
  if (!o || o.status !== 'feed' || o.expires <= s.time || !estimate(o, s.settings).fits)
    return 'Этот заказ уже недоступен. Выберите заказ в ленте.'
  if (s.activeId) return 'Уже есть активная поездка. Сначала завершите её.'
  if (kind === 'accept') {
    o.status = 'accepted'
    s.activeId = o.id
    s.phase = 'pickup'
    s.until = s.time + o.pickupMin * 60
    s.modalId = undefined
    s.modalUntil = undefined
    return `Заказ #${o.id} принят за ${o.price} ₽. Едем к отправителю.`
  }
  if (kind === 'skip') {
    o.status = 'skipped'
    if (s.modalId === o.id) {
      s.modalId = undefined
      s.modalUntil = undefined
    }
    return `Заказ #${o.id} пропущен.`
  }
  if (!Number.isFinite(price) || price <= 0 || price > 10000000) return 'Некорректная ставка.'
  o.bid = Math.round(price)
  o.status = 'bid'
  s.modalId = undefined
  s.modalUntil = undefined
  return `Ставка ${o.bid} ₽ по #${o.id} отправлена. Результат торгов не моделируется.`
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
  if (a.type === 'reset') return initialPhone(state.generation + 1)
  if (a.type === 'tick' && !state.running) return state
  if (a.type === 'command' && a.generation !== state.generation) return state
  if (a.type === 'command' && a.smartOnly && (state.modalId !== a.orderId || state.modalUntil === undefined))
    return state
  if (
    a.type === 'close' &&
    ((a.id && a.id !== state.modalId) || (a.generation !== undefined && a.generation !== state.generation))
  )
    return state
  const s = structuredClone(state)
  if (a.type === 'toggle') s.running = !s.running
  if (a.type === 'tab') s.tab = a.tab
  if (a.type === 'inject') add(s, a.kind)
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
    log(s, 'action', act(s, a.id, a.type, a.type === 'bid' ? a.price : 0), a.id)
  if (a.type === 'complete') finish(s)
  if (a.type === 'tick') {
    if (a.holdOffer && s.modalUntil !== undefined) s.modalUntil++
    s.time++
    for (const o of s.orders) if (o.status === 'feed' && o.expires <= s.time) o.status = 'expired'
    if (s.activeId && s.time >= s.until) {
      const o = s.orders.find((o) => o.id === s.activeId)!
      if (s.phase === 'pickup') {
        s.phase = 'trip'
        s.until = s.time + o.tripMin * 60
        log(s, 'action', 'Посылка получена, едем к получателю', o.id)
      } else finish(s)
    }
    if (s.time % 8 === 0 && s.orders.length < 50) add(s, s.orders.length % 5 === 4 ? 'great' : 'next')
  }
  if (a.type === 'command') {
    log(s, 'command', a.text, a.orderId)
    let response = 'Не распознано. Скажите «бери», «пропусти», «ставь четыреста» или задайте фильтры.'
    const c = a.intent,
      o = s.orders.find((o) => o.id === a.orderId)
    if (c.kind === 'accept' || c.kind === 'skip' || c.kind === 'bid')
      response = act(s, a.orderId, c.kind, c.price)
    else if (c.kind === 'earnings') response = `Заработано ${s.gross} ₽, завершено ${s.rides} поездок.`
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
      response = `Настройки ленты: выгодные от ${s.settings.goodRate} ₽/ч, модальное окно от ${s.settings.greatRate} ₽/ч, расходы ${s.settings.costPerKm} ₽/км, комиссия ${Math.round(s.settings.commission * 100)}%.`
    } else if (c.kind === 'reset') {
      s.settings.minPrice = 0
      s.settings.maxPickup = 0
      response = `Фильтры сброшены. ${filterSummary(s.settings)}. В ленте: ${visibleOrders(s).length}.`
    } else if (c.kind === 'announce' || c.kind === 'suggest')
      response =
        o?.status === 'feed' && o.expires > s.time
          ? c.kind === 'suggest'
            ? `Предлагаю ставку ${Math.min(Math.round(o.price * 1.15), o.price + 50)} ₽. Победа не гарантирована.`
            : `Заказ #${o.id}: ${o.price} ₽, подача ${o.pickupMin} мин, ожидаемый доход ${estimate(o, s.settings).rate} ₽/ч.`
          : 'Этот заказ уже недоступен. Выберите заказ в ленте.'
    log(s, 'assistant', response, a.orderId)
  }
  reconcile(s, !state.modalId && !state.activeId)
  return s
}
