export type Point = [number, number]
export interface Source {
  name: string
  sampled: number
  bytes: number
}
export interface Dataset {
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
}
export interface Event {
  id: number
  at: number
  text: string
  kind: 'order' | 'offer' | 'done' | 'warning'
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
export function createDriver(id: string, name: string, zone: number, radius = 25, auto = true): Driver {
  return { id, name, zone, home: zone, radius, auto, status: 'idle', until: 0, earnings: 0, rides: 0 }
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
  if (!order) return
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
        if (d.auto) accept(s, d, data)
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
      const candidates = s.drivers.filter(
        (d) =>
          d.status === 'idle' &&
          !order.rejected.includes(d.id) &&
          distance(data, d.zone, order.from) <= d.radius,
      )
      candidates.sort(
        (a, b) =>
          distance(data, a.zone, order.from) - distance(data, b.zone, order.from) || a.id.localeCompare(b.id),
      )
      const d = candidates[0]
      if (!d) continue
      order.status = 'offered'
      order.driverId = d.id
      d.status = 'offered'
      d.orderId = order.id
      d.until = s.time + (d.auto ? data.reactionSeconds : 30)
      emit(s, `${d.name} получил заказ #${order.id} · ${order.price} ₽`, 'offer', d.id)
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
  | { type: 'reset' }
export function reduce(state: State, action: Action, data: Dataset): State {
  if (action.type === 'tick') return advance(state, data, action.seconds)
  if (action.type === 'toggle') return { ...state, running: !state.running }
  if (action.type === 'speed') return { ...state, speed: action.speed }
  if (action.type === 'reset')
    return {
      ...initialState(data),
      speed: state.speed,
      drivers: state.drivers.map((d) => createDriver(d.id, d.name, d.home, d.radius, d.auto)),
    }
  const s: State = structuredClone(state)
  if (action.type === 'add') {
    s.drivers.push(action.driver)
    emit(s, `${action.driver.name} вышел на линию`, 'offer', action.driver.id)
    return s
  }
  const d = s.drivers.find((d) => d.id === action.id)
  if (!d) return state
  if (action.type === 'accept' && d.status === 'offered') accept(s, d, data)
  if (action.type === 'decline' && d.status === 'offered') decline(s, d)
  if (action.type === 'auto') {
    d.auto = !d.auto
    if (d.status === 'offered') d.until = s.time + (d.auto ? data.reactionSeconds : 30)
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
