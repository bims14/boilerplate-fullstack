import { expect, it } from 'vitest'
import { importVoiceScenarios, parseCSV } from './importScenario'
import { initialPhone, phoneReducer, rankedOrders, recordedOrders, estimate, visibleOrders } from './model'
import { captureYandexBinding, yandexVoiceContext } from './yandexCommands'
import { defaults, expectedOrderIncome } from '../experiment/engine'

const files = {
  'orders.csv':
    'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,cancel_ts\n2043770,2025-12-01 00:00:06,27,27,1873,270,150,\n1644959,2025-12-01 00:00:07,5,53,2481,415,200,2025-12-01 00:09:14\n3,2025-12-01 00:00:08,5,27,2000,300,700,',
  'feed_snapshots.csv':
    'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n40792,250,2025-12-01 00:00:12,5,2043770,4136\n40792,250,2025-12-01 00:00:14,5,1644959;2043770,977;4136\n40792,250,2025-12-01 00:01:12,5,3,2000',
  'smart_notifications.csv':
    'shift_id,driver_id,order_id,sent_ts,price,pickup_m\n40792,250,3,2025-12-01 00:05:22,700,240',
}
const imported = () => importVoiceScenarios(files)[0]
it('runs the official files without pausing, jumping or filtering the recorded feed', () => {
  const [scenario] = importVoiceScenarios({
    ...files,
    'orders.csv': files['orders.csv']
      .split('\n')
      .map((line) => line.slice(0, line.lastIndexOf(',')))
      .join('\n'),
    'zone_distances.csv': 'zone_a,zone_b,distance_km\n5,27,3',
  })
  expect(scenario).toMatchObject({ semifinal: true, duration: 600 })
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state = phoneReducer(state, { type: 'toggle', startedAt: 12345 })
  expect(phoneReducer(state, { type: 'toggle' })).toBe(state)
  expect(phoneReducer(state, { type: 'next-market-frame' })).toBe(state)
  for (let i = 0; i < 2; i++) state = phoneReducer(state, { type: 'tick', pauseScenario: true })
  expect(state).toMatchObject({ time: 2, historyFrame: 1 })
  state = phoneReducer(state, { type: 'settings', settings: { minPrice: 1000 } })
  expect(visibleOrders(state)).toHaveLength(0)
  expect(recordedOrders(state)?.map((order) => order.id)).toEqual(['1644959', '2043770'])
  for (let i = 2; i < 600; i++) state = phoneReducer(state, { type: 'tick' })
  expect(state).toMatchObject({ time: 600, running: false })
})
it('imports the supplied shift and pickup alignment without future order results', () => {
  const scenario = imported()
  expect(scenario.shiftId).toBe('40792')
  expect(scenario.frames).toHaveLength(3)
  expect(scenario.notifications).toHaveLength(1)
  expect(scenario.frames[0].at).toBe(0)
  expect(scenario.frames[0].orders[0]).toMatchObject({
    id: '2043770',
    price: 150,
    pickupKm: 4.136,
    tripKm: 1.873,
  })
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  expect(visibleOrders(state).map((o) => o.id)).toEqual(['2043770'])
  expect(state.running).toBe(false)
  state = phoneReducer(state, { type: 'next-market-frame' })
  expect(visibleOrders(state).map((o) => o.id)).toEqual(['1644959', '2043770'])
  const order = state.orders.find((o) => o.id === '1644959')!
  const net = order.price - (order.pickupKm + order.tripKm) * state.settings.costPerKm
  expect(estimate(order, state.settings).rate).toBe(
    Math.floor(expectedOrderIncome(net, order.pickupMin * 60, order.tripMin * 60, 300, defaults)),
  )
  expect(order.status).toBe('feed')
})
it('waits beyond eight seconds and keeps its recommended order binding', () => {
  const scenario = imported()
  scenario.frames = [
    { ...scenario.frames[0], orders: scenario.orders.slice(0, 3) },
    { ...scenario.frames[0], at: 60, orders: [] },
  ]
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state = phoneReducer(state, { type: 'toggle' })
  state = phoneReducer(state, { type: 'tick' })
  const id = state.modalId!
  expect(id).toBe(rankedOrders(state)[0].id)
  expect(state.modalReason).toBe('profitable')
  expect(yandexVoiceContext(state)).toMatchObject({
    screen_mode: 'recommendation',
    active_order_id: id,
    order_reference_required: false,
    wake_word_required: false,
  })
  expect(captureYandexBinding(state).activeOffer).toBe(true)
  for (let i = 0; i < 10; i++) state = phoneReducer(state, { type: 'tick' })
  expect(state.modalId).toBe(id)
  state = phoneReducer(state, { type: 'skip', id })
  expect(state.orders.find((o) => o.id === id)?.status).toBe('skipped')
  state = phoneReducer(state, { type: 'tick' })
  expect(state.modalId).not.toBe(id)
})
it('revokes disappeared recommendations and rejects a late bound action', () => {
  const scenario = imported()
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state = phoneReducer(state, { type: 'toggle' })
  state = phoneReducer(state, { type: 'tick' })
  const id = state.modalId!
  state.scenario = { ...scenario, frames: [scenario.frames[0], { ...scenario.frames[0], at: 2, orders: [] }] }
  state = phoneReducer(state, { type: 'tick' })
  expect(state.modalId).toBeUndefined()
  const late = phoneReducer(state, {
    type: 'command',
    text: 'бери',
    orderId: id,
    generation: state.generation,
    smartOnly: true,
    intent: { kind: 'accept', price: 0, pickup_m: 0 },
  })
  expect(late).toBe(state)
})
it('supports quoted CSV, BOM and CRLF, and rejects broken references or pickup lists', () => {
  expect(parseCSV('\uFEFFid,text\r\n1,"два, три"\r\n')).toEqual([{ id: '1', text: 'два, три' }])
  expect(() =>
    importVoiceScenarios({
      ...files,
      'feed_snapshots.csv':
        'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 00:00:12,5,missing,100',
    }),
  ).toThrow('отсутствует')
  expect(() =>
    importVoiceScenarios({
      ...files,
      'feed_snapshots.csv':
        'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 00:00:12,5,2043770;1644959,100',
    }),
  ).toThrow('не совпадают')
  expect(() => importVoiceScenarios({})).toThrow('все три')
})

it.each([0.24, 2])('opens an imported smart popup only for a nearby notification: %s km', (pickupKm) => {
  const scenario = imported()
  scenario.frames = [{ ...scenario.frames[0], orders: [] }]
  scenario.notifications = [{ at: 5, orderId: '3', price: 700, pickupKm }]
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state = phoneReducer(state, { type: 'toggle' })
  for (let i = 0; i < 5; i++) state = phoneReducer(state, { type: 'tick' })
  expect(state.modalId).toBe('3')
  expect(state.modalReason).toBe(pickupKm < 0.5 ? 'nearby' : 'profitable')
  expect(visibleOrders(state).map((o) => o.id)).toContain('3')
})

it('separates drivers and shifts instead of mixing their order streams', () => {
  const scenarios = importVoiceScenarios({
    ...files,
    'feed_snapshots.csv': files['feed_snapshots.csv'] + '\n99,42,2025-12-01 01:00:12,27,3,200',
  })
  expect(scenarios.map((s) => [s.shiftId, s.driverId])).toEqual([
    ['40792', '250'],
    ['99', '42'],
  ])
  expect(scenarios[1].notifications).toHaveLength(0)
  expect(scenarios[1].frames[0].orders.map((o) => o.id)).toEqual(['3'])
})

it('ranks by expected net income rather than a high fare with large costs', () => {
  const scenario = imported()
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  const first = state.orders[0]
  state = {
    ...state,
    historyFrame: undefined,
    orders: [
      { ...first, id: 'expensive', price: 1000, tripKm: 90, tripMin: 10, pickupKm: 0, pickupMin: 0 },
      { ...first, id: 'efficient', price: 300, tripKm: 1, tripMin: 10, pickupKm: 0, pickupMin: 0 },
    ],
  }
  expect(rankedOrders(state)[0].id).toBe('efficient')
})

it('replaces an expired recommendation with the next live candidate in the same tick', () => {
  const scenario = imported()
  scenario.frames = [
    { ...scenario.frames[0], orders: [scenario.orders[0]] },
    { ...scenario.frames[0], at: 3, orders: [scenario.orders[1]] },
  ]
  let s = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  s = phoneReducer(s, { type: 'toggle' })
  s = phoneReducer(s, { type: 'tick' })
  const old = s.modalId
  s = phoneReducer(s, { type: 'tick' })
  s = phoneReducer(s, { type: 'tick' })
  expect(s.modalId).toBe(scenario.orders[1].id)
  expect(s.modalId).not.toBe(old)
  expect(s.logs.some((l) => l.details?.event === 'offer_revoked' && l.details.order_id === old)).toBe(true)
})

it('pauses imported replay while deciding, preserving the original order and expiry', () => {
  const scenario = imported()
  scenario.frames = [scenario.frames[0], { ...scenario.frames[0], at: 2, orders: [] }]
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  expect(state.logs[0]).toMatchObject({
    kind: 'diagnostic',
    details: { event: 'scenario_loaded', silent: true },
  })
  state = phoneReducer(state, { type: 'toggle' })
  state = phoneReducer(state, { type: 'tick' })
  const id = state.modalId!,
    before = state.time
  expect(id).toBeTruthy()
  const expiry = state.orders.find((o) => o.id === id)!.expires
  expect(expiry).toBe(2)
  for (let i = 0; i < 30; i++)
    state = phoneReducer(state, { type: 'tick', pauseScenario: true, holdOffer: true })
  expect(state.time).toBe(before)
  expect(state.modalId).toBe(id)
  expect(state.orders.find((o) => o.id === id)!.expires).toBe(expiry)
  state = phoneReducer(state, { type: 'accept', id })
  expect(state.activeId).toBe(id)
  state = phoneReducer(state, { type: 'tick', pauseScenario: true })
  expect(state.time).toBe(before + 1)
})

it('resumes replay after skipping and keeps normal expiry when no decision pause is requested', () => {
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario: imported() })
  state = phoneReducer(state, { type: 'toggle' })
  state = phoneReducer(state, { type: 'tick' })
  const id = state.modalId!
  state = phoneReducer(state, { type: 'skip', id })
  state = phoneReducer(state, { type: 'tick' })
  expect(state.time).toBe(2)
  expect(state.orders.find((o) => o.id === id)?.status).toBe('skipped')
  let live = phoneReducer(initialPhone(), { type: 'inject', kind: 'great' })
  live = phoneReducer(live, { type: 'toggle' })
  const time = live.time
  live = phoneReducer(live, { type: 'tick', pauseScenario: true })
  expect(live.time).toBe(time + 1)
})
