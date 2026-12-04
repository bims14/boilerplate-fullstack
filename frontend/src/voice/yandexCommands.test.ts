import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { initialPhone, phoneReducer, visibleOrders, type PhoneAction } from './model'
import { captureYandexBinding, executeYandexCommand, yandexVoiceContext } from './yandexCommands'
import { importVoiceScenarios } from './importScenario'

let state = initialPhone()
let calls: { url: string; body: Record<string, unknown> }[]
const apply = (action: PhoneAction) => {
  state = phoneReducer(state, action)
}
const command = (
  text: string,
  binding = captureYandexBinding(state),
  signal = new AbortController().signal,
) => executeYandexCommand(text, binding, signal, () => state, apply, '')

beforeEach(() => {
  state = initialPhone()
  state.modalId = undefined
  state.modalUntil = undefined
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      calls.push({ url, body })
      if (init.method === 'DELETE') return { ok: true, json: async () => ({}) }
      if (url.endsWith('/offers')) return { ok: true, json: async () => ({ token: 'lease' }) }
      const offer = calls.find((call) => call.url.endsWith('/offers'))!.body
      return {
        ok: true,
        json: async () => ({
          action: body.text === 'прими' ? 'ACCEPT' : body.text === 'пропусти' ? 'SKIP' : 'INCREASE',
          price: 600,
          order_id: offer.order_id,
          generation: offer.generation,
          revision: offer.revision,
          command_id: body.request_id,
        }),
      }
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

it('requires Дима in the idle feed and rejects ambiguous/negated speech', async () => {
  for (const text of [
    'возьми первый заказ',
    'Дима, не принимай первый заказ',
    'Дима, возьми первый или второй заказ',
  ]) {
    expect((await command(text)).ok).toBe(false)
  }
  expect(calls).toHaveLength(0)
  expect(state.activeId).toBeUndefined()
})

it.each([
  'Дима, подача до одного километра',
  'Дима, подача не больше 1 км',
  'Дима, подача 1',
  'Дима, максимальная подача 1000 метров',
])('applies pickup filtering to the feed through Yandex: %s', async (text) => {
  expect((await command(text)).ok).toBe(true)
  expect(state.settings.maxPickup).toBe(1)
  expect(visibleOrders(state).map((o) => o.id)).toEqual([state.orders[1].id])
  expect(visibleOrders(state).every((o) => o.pickupKm <= 1)).toBe(true)
  expect(state.activeId).toBeUndefined()
  expect(calls).toHaveLength(0)
})

it('binds an ordinal to its captured order and verifies mutations through Go', async () => {
  const binding = captureYandexBinding(state),
    id = binding.orders[1].id
  state.orders.reverse()
  const result = await command('Дима, возьми второй заказ', binding)
  expect(result.ok).toBe(true)
  expect(state.activeId).toBe(id)
  expect(calls[0].body.order_id).toBe(id)
  expect(calls[1].body.text).toBe('прими')
  expect(calls.at(-1)?.body.token).toBe('lease')
})

it('rejects stale orders after an asynchronous lease response', async () => {
  const binding = captureYandexBinding(state),
    originalFetch = fetch
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const response = await originalFetch(url, init)
      if (init.method === 'POST' && url.endsWith('/offers')) state.orders[0].status = 'expired'
      return response
    }),
  )
  expect((await command('Дима, возьми первый заказ', binding)).ok).toBe(false)
  expect(state.activeId).toBeUndefined()
  expect(calls.some((call) => call.url.endsWith('/commands'))).toBe(false)
})

it('rejects an aborted or reset utterance, including repeat', async () => {
  const binding = captureYandexBinding(state)
  const controller = new AbortController()
  controller.abort()
  expect((await command('Дима, возьми первый заказ', binding, controller.signal)).ok).toBe(false)
  state = initialPhone(state.generation + 1)
  expect((await command('Дима, повтори', binding)).ok).toBe(false)
  expect(calls).toHaveLength(0)
})

it('accepts a bare command only during a live incoming offer', async () => {
  state.modalId = state.orders[0].id
  state.modalUntil = state.time + 30
  expect((await command('прими')).ok).toBe(true)
  expect(state.activeId).toBe(state.orders[0].id)
})

it('does not execute a second mutation for an already accepted order', async () => {
  const binding = captureYandexBinding(state)
  await command('Дима, возьми первый заказ', binding)
  const count = calls.length
  expect((await command('Дима, возьми первый заказ', binding)).ok).toBe(false)
  expect(calls).toHaveLength(count)
})

it('keeps STOP and REPEAT free of order mutations', async () => {
  state.modalId = state.orders[0].id
  const initial = structuredClone(state)
  expect(await command('Дима, стоп')).toMatchObject({ ok: true, silent: true })
  expect(await command('Дима, повтори')).toMatchObject({ ok: true, repeat: true })
  expect(state).toEqual(initial)
  expect(calls).toHaveLength(0)
})

it('requires an explicit order in the feed even when the UI has a focused order', async () => {
  state.focusId = state.orders[0].id
  expect(yandexVoiceContext(state)).toMatchObject({
    screen_mode: 'feed',
    active_order_id: null,
    order_reference_required: true,
  })
  expect(await command('Дима, прими')).toMatchObject({ ok: false, clarification: true })
  expect(await command('Дима, повысь на 50 рублей')).toMatchObject({ ok: false, clarification: true })
  expect(calls).toHaveLength(0)
  expect(state.activeId).toBeUndefined()
})

it('binds a manually opened card without an ordinal while still requiring Дима', async () => {
  state.modalId = state.orders[1].id
  expect(yandexVoiceContext(state)).toMatchObject({
    screen_mode: 'order_card',
    active_order_id: state.orders[1].id,
    order_reference_required: false,
    wake_word_required: true,
  })
  expect((await command('прими')).ok).toBe(false)
  expect((await command('Дима, прими')).ok).toBe(true)
  expect(state.activeId).toBe(state.orders[1].id)
})

it('does not retarget an interrupted smart notification to a new one', async () => {
  state.modalId = state.orders[0].id
  state.modalUntil = state.time + 30
  const binding = captureYandexBinding(state)
  expect(yandexVoiceContext(state)).toMatchObject({
    screen_mode: 'smart_notification',
    order_reference_required: false,
    wake_word_required: false,
  })
  state.modalId = state.orders[1].id
  expect((await command('прими', binding)).ok).toBe(false)
  expect(calls).toHaveLength(0)
})

it('rejects a feed command if a smart notification appeared while waiting for Go', async () => {
  const binding = captureYandexBinding(state),
    originalFetch = fetch
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const response = await originalFetch(url, init)
      if (init.method === 'POST' && url.endsWith('/offers')) {
        state.modalId = state.orders[1].id
        state.modalUntil = state.time + 30
      }
      return response
    }),
  )
  expect((await command('Дима, прими первый заказ', binding)).ok).toBe(false)
  expect(state.activeId).toBeUndefined()
  expect(calls.some((call) => call.url.endsWith('/commands'))).toBe(false)
})

it.each(['pickup', 'trip'] as const)('blocks order actions during %s', async (phase) => {
  state.activeId = state.orders[0].id
  state.orders[0].status = 'accepted'
  state.phase = phase
  expect(yandexVoiceContext(state)).toMatchObject({
    screen_mode: phase,
    active_order_id: null,
    order_actions_enabled: false,
    allowed_commands: ['STOP'],
  })
  expect((await command('Дима, прими второй заказ')).ok).toBe(false)
  expect(calls).toHaveLength(0)
})

it.each(['взять', 'брать', 'беру', 'пропустить'])(
  'binds a recommendation decision without an ordinal: %s',
  async (text) => {
    state = phoneReducer(state, { type: 'inject', kind: 'great' })
    const id = state.modalId!
    expect(yandexVoiceContext(state).screen_mode).toBe('recommendation')
    const captured = captureYandexBinding(state)
    expect((await command(text, captured)).ok).toBe(true)
    expect(calls[0].body.order_id).toBe(id)
    expect(state.orders.find((o) => o.id === id)?.status).toBe(text === 'пропустить' ? 'skipped' : 'accepted')
    expect((await command(text, captured)).ok).toBe(false)
  },
)

it('recognizes the earnings wording used in the acceptance scenario', async () => {
  expect((await command('Дима, сколько я зарабатываю?')).ok).toBe(true)
  expect(state.logs.find((l) => l.kind === 'assistant')?.text).toContain('Заработано')
  expect(state.activeId).toBeUndefined()
  expect(calls).toHaveLength(0)
})

it('binds a semifinal command to what was heard and still answers earnings during pickup', async () => {
  const [scenario] = importVoiceScenarios({
    'orders.csv':
      'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price\n42,2025-12-01 09:00:00,1,2,2000,300,400\n43,2025-12-01 09:00:00,1,2,2000,300,800',
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 09:00:00,1,42;43,200;200',
    'smart_notifications.csv': 'shift_id,driver_id,order_id,sent_ts,price,pickup_m',
  })
  apply({ type: 'load-scenario', scenario })
  apply({ type: 'toggle', startedAt: 12345 })
  expect(state.modalId).toBe('43')
  apply({ type: 'diagnostic', text: 'Озвучено', details: { event: 'recommend', order_id: '42', price: 400 } })
  expect((await command('бери')).ok).toBe(true)
  expect(state.activeId).toBe('42')
  expect((await command('сколько я зарабатываю')).ok).toBe(true)
})

it.each(['Дима очисти фильтр', 'Дима очисти фильтры', 'Дима сбрось фильтр'])(
  'accepts the clear reset alias %s without order mutations',
  async (text) => {
    state.settings.minPrice = 999
    expect((await command(text)).ok).toBe(true)
    expect(state.settings.minPrice).not.toBe(999)
    expect(calls).toHaveLength(0)
  },
)

it('explains an expired bound order instead of reporting an ended session', async () => {
  const order = visibleOrders(state)[0]
  state.modalId = order.id
  const binding = captureYandexBinding(state)
  order.status = 'expired'
  expect(await command('Дима бери', binding)).toMatchObject({
    ok: false,
    clarification: true,
    message: expect.stringContaining('недоступен'),
  })
  expect(calls).toHaveLength(0)
})

it('refuses a short decision just after revocation without retargeting another order', async () => {
  state.time = 26
  apply({
    type: 'diagnostic',
    text: 'Предложение отозвано.',
    details: { event: 'offer_revoked', order_id: 'gone', reason: 'order_unavailable' },
  })
  expect(await command('Дима бери')).toMatchObject({
    ok: false,
    clarification: true,
    message: expect.stringContaining('недоступен'),
  })
  expect(calls).toHaveLength(0)
  state.time = 30
  expect(await command('Дима бери')).toMatchObject({ ok: false, message: expect.stringContaining('номер') })
})

it.each(['Дима сбылась фильтры', 'Дима сбылось фильтры'])(
  'does not guess a filter action from corrupted transcription %s',
  async (text) => {
    const settings = { ...state.settings }
    expect((await command(text)).ok).toBe(false)
    expect(state.settings).toEqual(settings)
    expect(calls).toHaveLength(0)
  },
)

it('binds a silent incoming notification to the open order instead of a previously spoken recommendation', async () => {
  const [scenario] = importVoiceScenarios({
    'orders.csv':
      'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price\n42,2025-12-01 09:00:00,1,2,2000,300,50\n43,2025-12-01 09:00:00,1,2,2000,300,800',
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 09:00:00,1,43,200',
    'smart_notifications.csv':
      'shift_id,driver_id,order_id,sent_ts,price,pickup_m\n1,2,42,2025-12-01 09:00:01,50,1500',
  })
  apply({ type: 'load-scenario', scenario })
  apply({ type: 'toggle' })
  apply({ type: 'diagnostic', text: 'Озвучено', details: { event: 'recommend', order_id: '43', price: 800 } })
  apply({ type: 'tick' })
  expect(state.modalId).toBe('42')
  expect(captureYandexBinding(state).orderId).toBe('42')
  expect((await command('бери')).ok).toBe(true)
  expect(state.activeId).toBe('42')
  expect(state.orders.find((o) => o.id === '43')?.status).toBe('feed')
})
