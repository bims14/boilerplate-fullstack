export type Point = [number, number]
export interface Source {
  name: string
  sampled: number
  bytes: number
}
export interface OfferPolicy {
  pickupSpeedKmh: number
  minimumSeconds: number
  minimumRate: number
  maxBidIncrease: number
  notificationSeconds: number
}
export interface Dataset {
  offerPolicy: OfferPolicy
  start: string
  duration: number
  orders: {
    id: string
    at: number
    from: number
    to: number
    distance: number
    duration: number
    price: number
    recommended?: number
  }[]
  zones: { id: number; demand: number }[]
  drivers: { id: string; zone: number }[]
  distances: Record<string, number>
  sources: Source[]
  reactionSeconds: number
  historicalAcceptance: number
  historicalBidPrice: number
}
export type DriverStatus = 'idle' | 'offered' | 'pickup' | 'trip'
export interface Driver {
  id: string
  name: string
  zone: number
  home: number
  radius: number
  auto: boolean
  smart: boolean
  minPrice: number
  maxPickupKm: number
  offerExpiresAt: number
  status: DriverStatus
  orderId?: string
  until: number
  earnings: number
  rides: number
}
export type Order = Dataset['orders'][number] & {
  status: 'waiting' | 'offered' | 'pickup' | 'trip' | 'done' | 'expired'
  driverId?: string
  rejected: string[]
  smart?: boolean
  bids?: { driverId: string; price: number; at: number }[]
}
export interface Event {
  id: number
  at: number
  text: string
  kind: 'order' | 'offer' | 'done' | 'warning' | 'assistant' | 'command'
  driverId?: string
}
export interface State {
  time: number
  cursor: number
  drivers: Driver[]
  orders: Order[]
  events: Event[]
  sequence: number
  running: boolean
  speed: number
  completed: number
  expired: number
  revenue: number
}
export const CENTER: Point = [129.732, 62.035]
// The source contains zone IDs, not coordinates. This stable layout is explicitly illustrative.
export function position(zone: number): Point {
  const angle = zone * 2.3999632297
  const radius = 0.015 + Math.sqrt((zone % 57) / 57) * 0.053
  return [CENTER[0] + Math.cos(angle) * radius * 1.7, CENTER[1] + Math.sin(angle) * radius * 0.65]
}
const names = [
  'Александр',
  'Михаил',
  'Сардана',
  'Дмитрий',
  'Айсен',
  'Анна',
  'Николай',
  'Иван',
  'Алексей',
  'Елена',
  'Денис',
  'Павел',
]
export function createDriver(
  id: string,
  name: string,
  zone: number,
  radius = 25,
  auto = true,
  smart = true,
): Driver {
  return {
    id,
    name,
    zone,
    home: zone,
    radius,
    auto,
    smart,
    minPrice: 0,
    maxPickupKm: 0,
    offerExpiresAt: 0,
    status: 'idle',
    until: 0,
    earnings: 0,
    rides: 0,
  }
}
export interface OfferCard {
  order: Order
  pickup: number
  rate: number
  bid: number
  fits: boolean
  recommended: boolean
}
export function offerRevenue(
  price: number,
  pickupM: number,
  tripSeconds: number,
  policy: Pick<OfferPolicy, 'pickupSpeedKmh' | 'minimumSeconds'>,
) {
  const pickupSeconds = (pickupM * 3.6) / policy.pickupSpeedKmh
  const cycleSeconds = Math.max(policy.minimumSeconds, pickupSeconds + tripSeconds)
  return { pickupSeconds, cycleSeconds, perMinute: (price * 60) / cycleSeconds }
}

export function shortlistOffers<T extends Pick<OfferCard, 'fits' | 'pickup'> & {
  order: Pick<Order, 'id' | 'price' | 'duration'>
}>(
  cards: readonly T[],
  policy: Pick<OfferPolicy, 'pickupSpeedKmh' | 'minimumSeconds'>,
  pool: 'nearby' | 'all' = 'nearby',
) {
  const scored = cards
    .filter(({ fits, order, pickup }) => fits && order.price > 0 && order.duration > 0 && pickup >= 0)
    .map((card) => ({
      ...card,
      ...offerRevenue(card.order.price, card.pickup, card.order.duration, policy),
    }))
    .filter((card) => Number.isFinite(card.perMinute) && card.perMinute > 0)
  const candidates =
    pool === 'nearby'
      ? scored.sort((a, b) => a.pickup - b.pickup || a.order.id.localeCompare(b.order.id)).slice(0, 3)
      : scored
  return candidates
    .sort(
      (a, b) =>
        b.perMinute - a.perMinute ||
        a.pickup - b.pickup ||
        b.order.price - a.order.price ||
        a.order.id.localeCompare(b.order.id),
    )
    .slice(0, 3)
}

// Port of drivee.AssessOffer from jora. The constants come from the same Go policy.
export function assessOffer(data: Dataset, d: Driver, order: Order): OfferCard {
  const policy = data.offerPolicy
  const pickup = Math.round(distance(data, d.zone, order.from) * 1000)
  const { cycleSeconds } = offerRevenue(order.price, pickup, order.duration, policy)
  const rate = Math.floor((order.price * 3600) / cycleSeconds)
  const bid = Math.max(
    order.price,
    Math.min(order.recommended ?? order.price, Math.round(order.price * (1 + policy.maxBidIncrease))),
  )
  const fits = order.price >= d.minPrice && (!d.maxPickupKm || pickup <= d.maxPickupKm * 1000)
  return { order, pickup, rate, bid, fits, recommended: fits && rate >= policy.minimumRate }
}
export function driverFeed(state: State, data: Dataset, d: Driver): OfferCard[] {
  const cards = state.orders
    .filter(
      (o) =>
        (o.status === 'waiting' || (o.status === 'offered' && o.driverId === d.id)) &&
        !o.rejected.includes(d.id) &&
        distance(data, d.zone, o.from) <= d.radius,
    )
    .map((o) => assessOffer(data, d, o))
  if (d.smart)
    cards.sort(
      (a, b) =>
        Number(b.fits) - Number(a.fits) ||
        b.rate - a.rate ||
        a.order.at - b.order.at ||
        a.order.id.localeCompare(b.order.id),
    )
  return cards
}
function offer(s: State, data: Dataset, d: Driver, order: Order) {
  order.status = 'offered'
  order.driverId = d.id
  order.smart = d.smart
  d.status = 'offered'
  d.orderId = order.id
  const ttl = d.smart ? data.offerPolicy.notificationSeconds : 30
  d.offerExpiresAt = s.time + ttl
  d.until = d.auto ? s.time + Math.min(data.reactionSeconds, ttl - 1) : d.offerExpiresAt
  const card = assessOffer(data, d, order)
  emit(
    s,
    d.smart
      ? `${d.name}: умное предложение #${order.id} · ${card.rate} ₽/ч · ставка ${card.bid} ₽`
      : `${d.name} получил заказ #${order.id} · ${order.price} ₽`,
    'offer',
    d.id,
  )
}
export function initialState(data: Dataset): State {
  const seeds = data.drivers.length ? data.drivers : data.zones.map((z) => ({ id: String(z.id), zone: z.id }))
  return {
    time: 0,
    cursor: 0,
    drivers: seeds.slice(0, 8).map((d, i) => createDriver(`driver-${i + 1}`, names[i], d.zone)),
    orders: [],
    events: [],
    sequence: 0,
    running: false,
    speed: 10,
    completed: 0,
    expired: 0,
    revenue: 0,
  }
}
function emit(s: State, text: string, kind: Event['kind'], driverId?: string) {
  s.events.unshift({ id: ++s.sequence, at: s.time, text, kind, driverId })
  s.events = s.events.slice(0, 100)
}
export function distance(data: Dataset, a: number, b: number) {
  if (a === b) return 0
  return data.distances[`${a}:${b}`] ?? data.distances[`${b}:${a}`] ?? Infinity
}
function accept(s: State, driver: Driver, data: Dataset) {
  const order = s.orders.find((o) => o.id === driver.orderId && o.status === 'offered')
  if (!order || s.time >= driver.offerExpiresAt) return
  order.status = 'pickup'
  driver.status = 'pickup'
  driver.until = s.time + Math.max(15, Math.round((distance(data, driver.zone, order.from) / 30) * 3600))
  emit(s, `${driver.name} принял заказ #${order.id}`, 'offer', driver.id)
}
function decline(s: State, driver: Driver) {
  const order = s.orders.find((o) => o.id === driver.orderId)
  if (order) {
    order.rejected.push(driver.id)
    order.status = 'waiting'
    order.driverId = undefined
  }
  driver.status = 'idle'
  driver.orderId = undefined
  emit(s, `${driver.name}: предложение отклонено`, 'warning', driver.id)
}
// Copy once per real-time tick; process every simulated second so acceleration cannot skip transitions.
export function advance(state: State, data: Dataset, seconds: number): State {
  if (!state.running) return state
  const s: State = structuredClone(state)
  const target = s.time + seconds
  while (s.time < target) {
    s.time++
    while (s.cursor < data.orders.length && data.orders[s.cursor].at <= s.time) {
      const order = data.orders[s.cursor++]
      s.orders.push({ ...order, status: 'waiting', rejected: [] })
      emit(s, `Новый заказ #${order.id} · зона ${order.from} → ${order.to}`, 'order')
    }
    for (const d of s.drivers) {
      if (d.status === 'idle' || d.until > s.time) continue
      if (d.status === 'offered') {
        if (d.auto && s.time < d.offerExpiresAt) accept(s, d, data)
        else decline(s, d)
        continue
      }
      const order = s.orders.find((o) => o.id === d.orderId)
      if (!order) {
        d.status = 'idle'
        d.orderId = undefined
        continue
      }
      if (d.status === 'pickup') {
        d.zone = order.from
        d.status = 'trip'
        order.status = 'trip'
        d.until = s.time + order.duration
        emit(s, `${d.name}: пассажир в машине`, 'offer', d.id)
      } else {
        d.zone = order.to
        d.status = 'idle'
        d.orderId = undefined
        d.rides++
        d.earnings += order.price
        order.status = 'done'
        s.completed++
        s.revenue += order.price
        emit(s, `${d.name} завершил заказ · +${order.price} ₽`, 'done', d.id)
      }
    }
    for (const order of s.orders) {
      if (order.status !== 'waiting') continue
      if (s.time - order.at >= 180) {
        order.status = 'expired'
        s.expired++
        emit(s, `Заказ #${order.id}: водитель не найден`, 'warning')
        continue
      }
    }
    // Smart mode ranks all available pairs by profitability, instead of taking
    // the first order in the CSV. A reservation prevents duplicate assignment.
    const smartPairs = s.drivers
      .filter((d) => d.status === 'idle' && d.smart)
      .flatMap((d) =>
        driverFeed(s, data, d)
          .filter((c) => c.order.status === 'waiting' && c.recommended)
          .map((card) => ({ d, card })),
      )
      .sort(
        (a, b) =>
          b.card.rate - a.card.rate ||
          a.card.pickup - b.card.pickup ||
          a.d.id.localeCompare(b.d.id) ||
          a.card.order.id.localeCompare(b.card.order.id),
      )
    for (const { d, card } of smartPairs)
      if (d.status === 'idle' && card.order.status === 'waiting') offer(s, data, d, card.order)
    for (const order of s.orders) {
      if (order.status !== 'waiting') continue
      const candidates = s.drivers
        .filter(
          (d) =>
            !d.smart &&
            d.status === 'idle' &&
            !order.rejected.includes(d.id) &&
            distance(data, d.zone, order.from) <= d.radius,
        )
        .sort(
          (a, b) =>
            distance(data, a.zone, order.from) - distance(data, b.zone, order.from) ||
            a.id.localeCompare(b.id),
        )
      if (candidates[0]) offer(s, data, candidates[0], order)
    }

    if (s.time >= data.duration && s.orders.every((o) => o.status === 'done' || o.status === 'expired')) {
      s.running = false
      break
    }
  }
  return s
}
export type Action =
  | { type: 'tick'; seconds: number }
  | { type: 'toggle' }
  | { type: 'speed'; speed: number }
  | { type: 'add'; driver: Driver }
  | { type: 'remove'; id: string }
  | { type: 'accept' | 'decline'; id: string }
  | { type: 'auto'; id: string }
  | { type: 'settings'; id: string; smart?: boolean; minPrice?: number; maxPickupKm?: number }
  | { type: 'select-offer'; id: string; orderId: string }
  | { type: 'bid'; id: string; orderId: string; price: number }
  | { type: 'command'; id: string; orderId?: string; text: string; intent: CommandIntent }
  | { type: 'reset' }
export function reduce(state: State, action: Action, data: Dataset): State {
  if (action.type === 'tick') return advance(state, data, action.seconds)
  if (action.type === 'toggle') return { ...state, running: !state.running }
  if (action.type === 'speed') return { ...state, speed: action.speed }
  if (action.type === 'reset')
    return {
      ...initialState(data),
      speed: state.speed,
      drivers: state.drivers.map((d) => ({
        ...createDriver(d.id, d.name, d.home, d.radius, d.auto, d.smart),
        minPrice: d.minPrice,
        maxPickupKm: d.maxPickupKm,
      })),
    }
  const s: State = structuredClone(state)
  if (action.type === 'add') {
    s.drivers.push(action.driver)
    emit(s, `${action.driver.name} вышел на линию`, 'offer', action.driver.id)
    return s
  }
  const d = s.drivers.find((d) => d.id === action.id)
  if (!d) return state
  if (action.type === 'settings') {
    if (action.smart !== undefined) d.smart = action.smart
    if (action.minPrice !== undefined && Number.isFinite(action.minPrice))
      d.minPrice = Math.max(0, Math.min(10000000, action.minPrice))
    if (action.maxPickupKm !== undefined && Number.isFinite(action.maxPickupKm))
      d.maxPickupKm = Math.max(0, Math.min(1000, action.maxPickupKm))
  }
  if (action.type === 'select-offer') {
    const o = s.orders.find((o) => o.id === action.orderId)
    if (
      d.status === 'idle' &&
      o?.status === 'waiting' &&
      !o.rejected.includes(d.id) &&
      distance(data, d.zone, o.from) <= d.radius
    )
      offer(s, data, d, o)
  }
  if (action.type === 'bid') placeBid(s, data, d, action.orderId, action.price)
  if (action.type === 'command') applyCommand(s, data, d, action)
  if (action.type === 'accept' && d.status === 'offered') accept(s, d, data)
  if (action.type === 'decline' && d.status === 'offered') decline(s, d)
  if (action.type === 'auto') {
    d.auto = !d.auto
    if (d.status === 'offered')
      d.until = d.auto ? Math.min(d.offerExpiresAt - 1, s.time + data.reactionSeconds) : d.offerExpiresAt
  }
  if (action.type === 'remove') {
    if (d.orderId) {
      const o = s.orders.find((o) => o.id === d.orderId)
      if (o) {
        o.status = 'waiting'
        o.driverId = undefined
        o.rejected.push(d.id)
      }
    }
    s.drivers = s.drivers.filter((driver) => driver.id !== d.id)
    emit(s, `${d.name} снят с линии`, 'warning')
  }
  return s
}
export interface CommandIntent {
  kind: string
  price: number
  pickup_m: number
}
function placeBid(s: State, data: Dataset, d: Driver, orderId: string, price: number): boolean {
  const o = s.orders.find((o) => o.id === orderId)
  if (
    !o ||
    !Number.isFinite(price) ||
    price <= 0 ||
    price > 10000000 ||
    !['idle', 'offered'].includes(d.status) ||
    !driverFeed(s, data, d).some((c) => c.order.id === o.id) ||
    (d.status === 'offered' && (d.orderId !== o.id || s.time >= d.offerExpiresAt))
  )
    return false
  o.bids ??= []
  o.bids.push({ driverId: d.id, price: Math.round(price), at: s.time })
  if (d.orderId === o.id) decline(s, d)
  else o.rejected.push(d.id)
  emit(
    s,
    `${d.name}: отправлена ставка ${Math.round(price)} ₽ по #${o.id}. Результат торгов не моделируется.`,
    'assistant',
    d.id,
  )
  return true
}
function applyCommand(s: State, data: Dataset, d: Driver, action: Extract<Action, { type: 'command' }>) {
  const { intent: command } = action
  emit(s, `${d.name}: «${action.text}»`, 'command', d.id)
  let response =
    'Команда не распознана. Примеры: «бери», «пропусти», «ставь четыреста», «от трёхсот рублей», «не дальше трёх км».'
  if (command.kind === 'earnings') response = `Заработано ${d.earnings} ₽ · ${d.rides} завершённых поездок.`
  else if (command.kind === 'reset') {
    d.minPrice = 0
    d.maxPickupKm = 0
    response = 'Ограничения цены и подачи сняты.'
  } else if (command.kind === 'filter') {
    if (command.price > 0 && command.price <= 10000000) d.minPrice = command.price
    if (command.pickup_m > 0 && command.pickup_m <= 1000000) d.maxPickupKm = command.pickup_m / 1000
    response = 'Условия рекомендаций обновлены.'
  } else if (['accept', 'skip', 'bid', 'suggest', 'announce'].includes(command.kind)) {
    const o = s.orders.find((o) => o.id === action.orderId)
    if (!o || d.orderId !== o.id || d.status !== 'offered' || s.time >= d.offerExpiresAt)
      response = 'Этот заказ уже недоступен. Выберите текущее предложение.'
    else if (command.kind === 'accept') {
      accept(s, d, data)
      response = `Принят заказ #${o.id} по цене пассажира ${o.price} ₽.`
    } else if (command.kind === 'skip') {
      decline(s, d)
      response = `Заказ #${o.id} пропущен.`
    } else if (command.kind === 'bid') {
      if (placeBid(s, data, d, o.id, command.price)) return
      response = 'Некорректная сумма ставки.'
    } else {
      const card = assessOffer(data, d, o)
      response =
        command.kind === 'suggest'
          ? `Советую ставку ${card.bid} ₽. Победа в торгах не гарантирована.`
          : `Заказ #${o.id}: подача ${card.pickup} м, цена ${o.price} ₽, доходность ${card.rate} ₽/ч.`
    }
  }
  emit(s, response, 'assistant', d.id)
}
export function clock(data: Dataset, time: number) {
  const date = new Date(`${data.start}Z`)
  date.setUTCSeconds(date.getUTCSeconds() + time)
  return date.toLocaleTimeString('ru-RU', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}
export function driverPoint(d: Driver, s: State, data: Dataset): Point {
  const o = s.orders.find((o) => o.id === d.orderId)
  if (!o || (d.status !== 'trip' && d.status !== 'pickup')) return position(d.zone)
  const from = position(d.zone),
    to = position(d.status === 'pickup' ? o.from : o.to)
  const duration =
    d.status === 'pickup'
      ? Math.max(15, Math.round((distance(data, d.zone, o.from) / 30) * 3600))
      : o.duration
  const progress = Math.max(0, Math.min(1, 1 - (d.until - s.time) / duration))
  return [from[0] + (to[0] - from[0]) * progress, from[1] + (to[1] - from[1]) * progress]
}
