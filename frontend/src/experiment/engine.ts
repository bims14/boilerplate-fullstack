import { offerRevenue, shortlistOffers } from '../sandbox/engine.ts'

export interface Shift {
  id: string
  driver: string
  start: string
  end: string
  rides: number
  earnings: number
}
export interface MarketOrder {
  id: string
  at: number
  from: string
  to: string
  distance: number
  duration: number
  price: number
  cancelAt?: number
  competitorAt?: number
}
export interface HistoricalBid {
  orderId: string
  at: number
  acceptAt?: number
  doneAt?: number
  pickupKm: number
  pickupSeconds: number
  price: number
  outcome: string
  source: string
}
export interface Scenario {
  shift: Shift
  duration: number
  initialZone: string
  initialZoneAt: number
  radius: number
  orders: MarketOrder[]
  bids: HistoricalBid[]
  snapshots: { at: number; zone: string; orders: string[] }[]
  demand: { zone: string; at: number; orders: number; drivers: number }[]
  distances: Record<string, number>
  zones: string[]
  excludedZones: number
  sources: { name: string; sampled: number; bytes: number }[]
}
export interface Config {
  seed: number
  costPerKm: number
  commission: number
  fixedPerHour: number
  speedKmh: number
  acceptProbability: number
  winProbability: number
  adherence: number
  decisionInterval: number
  orderLifetime: number
  radius: number
  minPrice: number
  minRate: number
}
export const defaults: Config = {
  seed: 42,
  costPerKm: 10,
  commission: 0,
  fixedPerHour: 70,
  speedKmh: 25,
  acceptProbability: 0.7,
  winProbability: 0.65,
  adherence: 0.75,
  decisionInterval: 15,
  orderLifetime: 180,
  radius: 15,
  minPrice: 0,
  minRate: 0,
}
export interface Metrics {
  gross: number
  emptyKm: number
  tripKm: number
  idleSeconds: number
  pickupSeconds: number
  tripSeconds: number
  completed: number
  notifications: number
  accepted: number
  lost: number
  declined: number
  passengerWait: number
  pickups: number
}
export interface RunEvent {
  at: number
  type: 'offer' | 'decline' | 'lost' | 'accept' | 'pickup' | 'done'
  orderId: string
  text: string
  reason?: string
}
export interface Choice {
  orderId: string
  pickup: number
  tripSeconds: number
  price: number
  grossPerHour: number
  net: number
  rate: number
  nextWait: number
  reason: string
}
export interface World {
  strategy: 'baseline' | 'smart'
  zone: string
  phase: 'idle' | 'offered' | 'pickup' | 'trip'
  until: number
  current?: string
  offer?: Choice
  movement?: { from: string; to: string; start: number; duration: number; km: number }
  seen: string[]
  taken: string[]
  metrics: Metrics
  events: RunEvent[]
  alternatives: Choice[]
  availableOptions: number
}
export interface History {
  zone: string
  phase: World['phase']
  current?: string
  metrics: Metrics
  movement?: World['movement']
}
export interface Sample {
  at: number
  history: number
  baseline: number
  smart: number
}
export interface DecisionDifference {
  at: number
  baseline?: RunEvent
  smart?: RunEvent
  smartAvailable: number
  smartRanked: number
}
export interface Experiment {
  time: number
  running: boolean
  speed: number
  config: Config
  baseline: World
  smart: World
  samples: Sample[]
  generation: number
  firstDifference?: DecisionDifference
}
const freshMetrics = (): Metrics => ({
  gross: 0,
  emptyKm: 0,
  tripKm: 0,
  idleSeconds: 0,
  pickupSeconds: 0,
  tripSeconds: 0,
  completed: 0,
  notifications: 0,
  accepted: 0,
  lost: 0,
  declined: 0,
  passengerWait: 0,
  pickups: 0,
})
export function createExperiment(
  s: Scenario,
  config: Config = { ...defaults, radius: s.radius },
): Experiment {
  const world = (strategy: World['strategy']): World => ({
    strategy,
    zone: s.initialZone,
    phase: 'idle',
    until: 0,
    seen: [],
    taken: [],
    metrics: freshMetrics(),
    events: [],
    alternatives: [],
    availableOptions: 0,
  })
  return {
    time: 0,
    running: false,
    speed: 30,
    config: { ...config },
    baseline: world('baseline'),
    smart: world('smart'),
    samples: [{ at: 0, history: 0, baseline: 0, smart: 0 }],
    generation: 0,
  }
}
// Keyed draws do not depend on iteration order or how many calls another policy made.
export function draw(seed: number, ...keys: (string | number)[]): number {
  let hash = 2166136261
  for (const char of [seed, ...keys].join('|')) {
    hash ^= char.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x7feb352d)
  hash ^= hash >>> 15
  return (hash >>> 0) / 4294967296
}
export function pickupKm(s: Scenario, from: string, to: string): number {
  const km = s.distances[`${from}:${to}`] ?? s.distances[`${to}:${from}`]
  return km === undefined ? Infinity : Math.max(0.3, km)
}
export function available(
  o: MarketOrder,
  time: number,
  w: World,
  lifetime = defaults.orderLifetime,
): boolean {
  return (
    o.at <= time &&
    time - o.at < lifetime &&
    (o.cancelAt === undefined || o.cancelAt > time) &&
    (o.competitorAt === undefined || o.competitorAt > time) &&
    !w.seen.includes(o.id) &&
    !w.taken.includes(o.id)
  )
}
// Only completed 15-minute slots are visible. Future aggregates never enter a recommendation.
export function expectedWait(s: Scenario, zone: string, time: number): number {
  const past = s.demand
    .filter((slot) => slot.zone === zone && slot.at + 900 <= time)
    .sort((a, b) => b.at - a.at)
    .slice(0, 4)
  if (!past.length) return 300
  const orders = past.reduce((n, x) => n + x.orders, 0),
    drivers = past.reduce((n, x) => n + x.drivers, 0)
  return Math.round(Math.max(60, Math.min(1800, (900 * Math.max(1, drivers)) / Math.max(1, orders))))
}
const detailFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })

function revenuePolicy(c: Config) {
  return { pickupSpeedKmh: c.speedKmh, minimumSeconds: 60 }
}

export function expectedOrderIncome(
  net: number,
  pickupSeconds: number,
  tripSeconds: number,
  nextWait: number,
  c: Pick<Config, 'winProbability' | 'fixedPerHour' | 'decisionInterval'>,
) {
  const seconds =
    5 +
    c.winProbability * (pickupSeconds + tripSeconds + nextWait) +
    (1 - c.winProbability) * c.decisionInterval
  return ((c.winProbability * net - (c.fixedPerHour * seconds) / 3600) / Math.max(60, seconds)) * 3600
}

export function choices(s: Scenario, w: World, c: Config, time: number): Choice[] {
  const policy = revenuePolicy(c)
  return s.orders
    .filter(
      (o) => available(o, time, w, c.orderLifetime) && s.zones.includes(o.from) && s.zones.includes(o.to),
    )
    .map((o) => {
      const pickup = pickupKm(s, w.zone, o.from)
      const { pickupSeconds, perHour: grossPerHour } = offerRevenue(
        o.price,
        pickup * 1000,
        o.duration,
        policy,
      )
      const nextWait = expectedWait(s, o.to, time)
      const net = o.price * (1 - c.commission) - (pickup + o.distance) * c.costPerKm
      const rate = expectedOrderIncome(net, pickupSeconds, o.duration, nextWait, c)
      const reason = `${detailFormatter.format(o.price)} ₽ · подача ${detailFormatter.format(pickupSeconds / 60)} мин (${detailFormatter.format(pickup)} км) · поездка ${detailFormatter.format(o.duration / 60)} мин`
      return {
        orderId: o.id,
        pickup,
        tripSeconds: o.duration,
        price: o.price,
        grossPerHour,
        net,
        rate,
        nextWait,
        reason,
      }
    })
    .filter((card) => Number.isFinite(card.pickup) && card.pickup <= c.radius)
}
function note(
  w: World,
  time: number,
  type: RunEvent['type'],
  orderId: string,
  text: string,
  reason?: string,
) {
  w.events.unshift({ at: time, type, orderId, text, reason })
}
function simulateSecond(s: Scenario, w: World, c: Config, time: number) {
  const m = w.metrics
  if (w.phase === 'pickup') {
    m.pickupSeconds++
    m.emptyKm += (w.movement?.km ?? 0) / Math.max(1, w.movement?.duration ?? 1)
  } else if (w.phase === 'trip') {
    m.tripSeconds++
    m.tripKm += (w.movement?.km ?? 0) / Math.max(1, w.movement?.duration ?? 1)
  } else m.idleSeconds++
  if (w.phase !== 'idle' && time >= w.until) {
    const o = s.orders.find((o) => o.id === w.current)
    if (!o) {
      w.phase = 'idle'
      w.current = undefined
      return
    }
    if (w.phase === 'offered') {
      const responded = draw(c.seed, o.id, 'respond') < c.acceptProbability
      const marketOpen = available(
        o,
        time,
        { ...w, seen: w.seen.filter((id) => id !== o.id) },
        c.orderLifetime,
      )
      if (!responded) {
        m.declined++
        note(w, time, 'decline', o.id, 'Водитель отклонил предложение')
      } else if (!marketOpen || draw(c.seed, o.id, 'win') >= c.winProbability) {
        m.lost++
        note(
          w,
          time,
          'lost',
          o.id,
          marketOpen ? 'Заказ не получен по модели вероятности' : 'Заказ уже недоступен на рынке',
        )
      } else {
        m.accepted++
        w.taken.push(o.id)
        w.phase = 'pickup'
        const km = pickupKm(s, w.zone, o.from),
          duration = Math.max(1, Math.ceil((km / c.speedKmh) * 3600))
        w.until = time + duration
        w.movement = { from: w.zone, to: o.from, start: time, duration, km }
        note(w, time, 'accept', o.id, `Принят по цене пассажира ${o.price} ₽`)
        return
      }
      w.phase = 'idle'
      w.current = undefined
      w.movement = undefined
    } else if (w.phase === 'pickup') {
      w.zone = o.from
      w.phase = 'trip'
      w.until = time + Math.max(1, o.duration)
      w.movement = { from: o.from, to: o.to, start: time, duration: Math.max(1, o.duration), km: o.distance }
      m.passengerWait += Math.max(0, time - o.at)
      m.pickups++
      note(w, time, 'pickup', o.id, 'Пассажир в машине')
      return
    } else {
      w.zone = o.to
      w.phase = 'idle'
      w.current = undefined
      w.movement = undefined
      m.completed++
      m.gross += o.price
      note(w, time, 'done', o.id, `Поездка завершена · ${o.price} ₽`)
    }
  }
  if (w.phase !== 'idle' || time % c.decisionInterval !== 0) return
  const candidates = choices(s, w, c, time)
  const nearest = [...candidates].sort((a, b) => a.pickup - b.pickup || a.orderId.localeCompare(b.orderId))
  const ranked =
    w.strategy === 'smart'
      ? shortlistOffers(
          candidates.map((card) => ({
            card,
            order: { id: card.orderId, price: card.price, duration: card.tripSeconds },
            pickup: card.pickup * 1000,
            fits: card.price >= c.minPrice && card.net > 0 && card.rate >= c.minRate,
          })),
          revenuePolicy(c),
        ).map(({ card }) => card)
      : []
  const follows = w.strategy === 'smart' && draw(c.seed, time, 'follow') < c.adherence
  const selected = follows ? ranked[0] : nearest[0]
  w.alternatives = w.strategy === 'smart' ? ranked : nearest.slice(0, 3)
  w.availableOptions = candidates.length
  if (!selected) return
  w.seen.push(selected.orderId)
  w.current = selected.orderId
  w.offer = selected
  w.phase = 'offered'
  w.until = time + 3 + Math.floor(draw(c.seed, selected.orderId, 'reaction') * 5)
  m.notifications++
  note(
    w,
    time,
    'offer',
    selected.orderId,
    `${w.strategy === 'smart' && follows ? 'Рекомендация' : 'Обычный выбор'} · ${Math.round(selected.grossPerHour).toLocaleString('ru-RU')} ₽/ч`,
    selected.reason,
  )
}
export function historical(s: Scenario, time: number): History {
  const t = Math.max(0, Math.min(time, s.duration)),
    m = freshMetrics()
  let zone = s.initialZone,
    phase: World['phase'] = 'idle',
    current: string | undefined,
    movement: World['movement']
  const last = s.snapshots.filter((x) => x.at <= t).at(-1)
  if (last) zone = last.zone
  const occupied: [number, number][] = []
  for (const b of s.bids) {
    if (b.at <= t) {
      m.notifications++
      if (b.outcome === 'decline') m.declined++
    }
    if (b.acceptAt === undefined || b.acceptAt > t) continue
    const o = s.orders.find((o) => o.id === b.orderId)
    if (!o) continue
    const stop = b.doneAt ?? o.cancelAt
    if (stop === undefined) continue
    const tripStart = Math.min(stop, b.acceptAt + Math.max(0, b.pickupSeconds))
    const pickupDuration = Math.max(0, tripStart - b.acceptAt),
      rideDuration = Math.max(0, stop - tripStart)
    const pickupSpent = Math.max(0, Math.min(t, tripStart) - Math.max(0, b.acceptAt)),
      tripSpent = Math.max(0, Math.min(t, stop) - Math.max(0, tripStart))
    m.accepted++
    m.pickupSeconds += pickupSpent
    m.tripSeconds += tripSpent
    m.emptyKm += pickupDuration ? (b.pickupKm * pickupSpent) / pickupDuration : 0
    m.tripKm += rideDuration ? (o.distance * tripSpent) / rideDuration : 0
    occupied.push([Math.max(0, b.acceptAt), Math.min(t, stop)])
    if (tripStart <= t) {
      m.pickups++
      m.passengerWait += Math.max(0, tripStart - o.at)
    }
    if (b.outcome === 'done' && b.doneAt !== undefined && b.doneAt <= t) {
      m.completed++
      m.gross += b.price
    }
    if (t >= b.acceptAt && t < stop) {
      current = o.id
      phase = t < tripStart ? 'pickup' : 'trip'
      zone = phase === 'pickup' ? zone : o.from
      movement =
        phase === 'pickup'
          ? {
              from: zone,
              to: o.from,
              start: b.acceptAt,
              duration: Math.max(1, pickupDuration),
              km: b.pickupKm,
            }
          : { from: o.from, to: o.to, start: tripStart, duration: Math.max(1, rideDuration), km: o.distance }
    }
  }
  occupied.sort((a, b) => a[0] - b[0])
  let busy = 0,
    end = 0
  for (const [a, b] of occupied) {
    if (b > a) {
      busy += Math.max(0, b - Math.max(end, a))
      end = Math.max(end, b)
    }
  }
  m.idleSeconds = Math.max(0, t - busy)
  return { zone, phase, current, metrics: m, movement }
}
export function net(m: Metrics, c: Config, time: number): number {
  return m.gross * (1 - c.commission) - (m.emptyKm + m.tripKm) * c.costPerKm - (c.fixedPerHour * time) / 3600
}
export function netPerHour(m: Metrics, c: Config, time: number): number {
  return time > 0 ? (net(m, c, time) * 3600) / time : 0
}
export function advanceExperiment(
  state: Experiment,
  s: Scenario,
  seconds: number,
  { stopAtDifference = false, recordSamples = true } = {},
): Experiment {
  if (!state.running) return state
  const e = structuredClone(state),
    end = Math.min(s.duration, e.time + seconds)
  while (e.time < end) {
    e.time++
    simulateSecond(s, e.baseline, e.config, e.time)
    simulateSecond(s, e.smart, e.config, e.time)
    if (!e.firstDifference) {
      const baseline = e.baseline.events[0],
        smart = e.smart.events[0]
      const baseOffer = baseline?.type === 'offer' && baseline.at === e.time ? baseline : undefined
      const smartOffer = smart?.type === 'offer' && smart.at === e.time ? smart : undefined
      if (baseOffer?.orderId !== smartOffer?.orderId)
        e.firstDifference = {
          at: e.time,
          baseline: baseOffer,
          smart: smartOffer,
          smartAvailable: e.smart.availableOptions,
          smartRanked: e.smart.alternatives.length,
        }
    }
    if (recordSamples && (e.time % 30 === 0 || e.time === s.duration || e.firstDifference?.at === e.time)) {
      const h = historical(s, e.time)
      e.samples.push({
        at: e.time,
        history: net(h.metrics, e.config, e.time),
        baseline: net(e.baseline.metrics, e.config, e.time),
        smart: net(e.smart.metrics, e.config, e.time),
      })
    }
    if (stopAtDifference && e.firstDifference) break
  }
  if (e.time >= s.duration || (stopAtDifference && e.firstDifference)) e.running = false
  return e
}
export type LabAction =
  | { type: 'tick'; seconds: number }
  | { type: 'toggle' }
  | { type: 'speed'; speed: number }
  | { type: 'seek'; time: number }
  | { type: 'firstDifference' }
  | { type: 'configure'; config: Config }
  | { type: 'reset' }
export function labReducer(e: Experiment, a: LabAction, s: Scenario): Experiment {
  if (a.type === 'tick') return advanceExperiment(e, s, a.seconds)
  if (a.type === 'toggle') return e.time >= s.duration ? e : { ...e, running: !e.running }
  if (a.type === 'speed') return { ...e, speed: a.speed }
  if (a.type === 'reset' || a.type === 'configure') {
    const next = createExperiment(s, a.type === 'configure' ? a.config : e.config)
    return { ...next, speed: e.speed, generation: e.generation + 1 }
  }
  if (a.type === 'firstDifference') {
    if (e.firstDifference) return labReducer(e, { type: 'seek', time: e.firstDifference.at }, s)
    return advanceExperiment({ ...e, running: true }, s, s.duration - e.time, { stopAtDifference: true })
  }
  if (a.type === 'seek') {
    const target = Math.max(0, Math.min(s.duration, Math.round(a.time)))
    const start = target >= e.time ? e : createExperiment(s, e.config)
    const next = advanceExperiment({ ...start, running: true }, s, target - start.time)
    return { ...next, running: false, speed: e.speed, generation: e.generation }
  }
  return e
}
export function timeLabel(s: Scenario, time: number): string {
  const d = new Date(s.shift.start.replace(' ', 'T') + 'Z')
  d.setUTCSeconds(d.getUTCSeconds() + time)
  return d.toLocaleTimeString('ru-RU', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}
