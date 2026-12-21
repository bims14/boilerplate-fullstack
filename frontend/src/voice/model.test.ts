import { describe, expect, it } from 'vitest'
import {
  estimate,
  assessFare,
  initialPhone,
  phoneReducer,
  visibleOrders,
  bidAcceptanceChance,
  sampleBidDelay,
} from './model'
import { describeOrder, describeSmartOrder, parseFastCommand, speechDefaults } from './speech'

it('cancels only the current trip without counting it as a paid ride', () => {
  const initial = initialPhone()
  const accepted = phoneReducer(initial, { type: 'accept', id: initial.orders[0].id })
  const stale = phoneReducer(accepted, { type: 'cancel-trip', id: initial.orders[1].id })
  expect(stale.activeId).toBe(accepted.activeId)
  const cancelled = phoneReducer(accepted, { type: 'cancel-trip', id: accepted.activeId! })
  expect(cancelled.activeId).toBeUndefined()
  expect(cancelled.phase).toBe('idle')
  expect(cancelled.until).toBe(0)
  expect(cancelled.orders[0].status).toBe('skipped')
  expect(cancelled.gross).toBe(accepted.gross)
  expect(cancelled.rides).toBe(accepted.rides)
  expect(accepted.orders[0].status).toBe('accepted')
  expect(phoneReducer(cancelled, { type: 'complete' }).gross).toBe(accepted.gross)
})

it('uses the market range for bidding and current costs and alternatives for the decision', () => {
  const state = initialPhone(0, true)
  const order = state.orders[0]
  const fare = assessFare(order, state)
  expect(fare.range).toEqual({ low: 208, typical: 250, high: 260 })
  expect(fare.suggested).toBe(210)
  expect(fare.alternative?.rate).toBeGreaterThan(fare.current.rate)
  expect(assessFare({ ...order, price: 230 }, state).suggested).toBeUndefined()
  expect(assessFare({ ...order, market: null }, state).suggested).toBeUndefined()

  const updated = phoneReducer(state, { type: 'settings', settings: { commission: 0.1, costPerKm: 20 } })
  const afterCosts = assessFare(order, updated)
  expect(afterCosts.suggested).toBe(210)
  expect(afterCosts.current.profit).toBeLessThan(fare.current.profit)
})

it('refreshes current offers and does not restore a skipped order in later snapshots', () => {
  const state = initialPhone(0, true)
  const first = visibleOrders(state)
  const next = phoneReducer(state, { type: 'next-market-frame' })
  const following = visibleOrders(next)
  expect(next.historyFrame).toBe(1)
  expect(following.map((o) => o.id)).not.toEqual(first.map((o) => o.id))
  const repeated = first.find((o) => following.some((other) => other.id === o.id))!
  const skipped = phoneReducer(state, { type: 'skip', id: repeated.id })
  const refreshed = phoneReducer(skipped, { type: 'next-market-frame' })
  expect(visibleOrders(refreshed).some((o) => o.id === repeated.id)).toBe(false)
})

it('answers a fare question without submitting a bid', () => {
  const initial = initialPhone(0, true)
  const order = initial.orders[0]
  const text = 'сколько стоит заказ'
  const next = phoneReducer(initial, {
    type: 'command',
    text,
    orderId: order.id,
    generation: initial.generation,
    intent: parseFastCommand(text),
  })
  expect(next.logs[0].text).toContain('Ориентир встречной цены 210 ₽')
  expect(next.orders[0].status).toBe('feed')
  expect(next.orders[0].bid).toBeUndefined()
})

describe('phone order simulator', () => {
  it('highlights a profitable order and automatically opens only exceptional offers', () => {
    const s = initialPhone()
    expect(estimate(s.orders[0], s.settings).tier).toBe('ordinary')
    expect(estimate(s.orders[1], s.settings).tier).toBe('good')
    expect(s.modalId).toBeUndefined()
    const great = phoneReducer(s, { type: 'inject', kind: 'great' })
    expect(great.modalId).toBe(great.orders[2].id)
    expect(estimate(great.orders[2], great.settings).tier).toBe('great')
    expect(great.modalUntil).toBe(great.orders[2].expires)
  })
  it('expires the notification at eight seconds without removing a still-available order', () => {
    let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'nearby' })
    const id = s.modalId
    s = phoneReducer(s, { type: 'toggle' })
    for (let i = 0; i < 8; i++) s = phoneReducer(s, { type: 'tick' })
    expect(s.modalId).toBeUndefined()
    expect(s.orders.find((o) => o.id === id)?.status).toBe('feed')
    expect(phoneReducer(s, { type: 'close' }).modalId).toBeUndefined()
  })
  it('binds commands to their captured order and rejects late commands after reset', () => {
    const s = initialPhone(),
      id = s.orders[0].id
    const accepted = phoneReducer(s, {
      type: 'command',
      orderId: id,
      text: 'бери',
      generation: s.generation,
      intent: { kind: 'accept', price: 0, pickup_m: 0 },
    })
    expect(accepted.activeId).toBe(id)
    expect(accepted.gross).toBe(0)
    const reset = phoneReducer(s, { type: 'reset' })
    expect(
      phoneReducer(reset, {
        type: 'command',
        orderId: id,
        text: 'бери',
        generation: s.generation,
        intent: { kind: 'accept', price: 0, pickup_m: 0 },
      }),
    ).toBe(reset)
  })
  it('counts a negotiated fare only after passenger consent and trip completion', () => {
    const s = initialPhone(),
      id = s.orders[0].id
    const bid = phoneReducer(s, { type: 'bid', id, price: 400 })
    expect(bid.orders[0].bid).toBe(400)
    expect(bid.gross).toBe(0)
    expect(bid.activeId).toBeUndefined()
    expect(phoneReducer(bid, { type: 'accept', id }).activeId).toBeUndefined()
    const accepted = phoneReducer(bid, {
      type: 'bid-result',
      id,
      generation: s.generation,
      attempt: 1,
      roll: 0,
    })
    expect(accepted.activeId).toBe(id)
    expect(accepted.orders[0].price).toBe(400)
    expect(accepted.gross).toBe(0)
    const done = phoneReducer(accepted, { type: 'complete' })
    expect(done.gross).toBe(400)
    expect(phoneReducer(done, { type: 'complete' }).gross).toBe(400)
  })
  it('does not accept another order while already busy', () => {
    const s = initialPhone(),
      accepted = phoneReducer(s, { type: 'accept', id: s.orders[0].id })
    expect(phoneReducer(accepted, { type: 'accept', id: s.orders[1].id }).activeId).toBe(s.orders[0].id)
  })
  it('speech field settings never change order preferences or send actions', () => {
    const state = initialPhone(),
      o = state.orders[0]
    const settings = { ...speechDefaults, pointA: false, pointB: false, price: false, pickup: false }
    expect(describeOrder(o, settings)).toBe('')
    expect(state).toEqual(initialPhone())
    expect(describeOrder(o, { ...settings, price: true })).toBe('Цена 250 рублей.')
    expect(describeOrder(o, { ...speechDefaults, mode: 'brief' })).not.toContain('118 к1')
    expect(describeOrder(o, { ...speechDefaults, mode: 'full' })).toContain('118 к1')
  })
  it('rejects stale selected orders instead of silently acting on a newly arrived one', () => {
    let s = phoneReducer(initialPhone(), { type: 'toggle' })
    const id = s.orders[0].id
    for (let i = 0; i < 121; i++) s = phoneReducer(s, { type: 'tick' })
    s = phoneReducer(s, {
      type: 'command',
      orderId: id,
      generation: s.generation,
      text: 'бери',
      intent: { kind: 'accept', price: 0, pickup_m: 0 },
    })
    expect(s.activeId).toBeUndefined()
    expect(s.logs[0].text).toContain('недоступен')
  })
})
describe('fast Russian command path', () => {
  it.each([
    ['Бери', 'accept', 0, 0],
    ['Ставь четыреста!', 'bid', 400, 0],
    ['Предложи 350 рублей', 'bid', 350, 0],
    ['Только от трёхсот рублей и не дальше трёх км', 'filter', 300, 3000],
    ['До 1,5 км', 'filter', 0, 1500],
    ['Сбрось фильтры', 'reset', 0, 0],
    ['Сколько заработал', 'earnings', 0, 0],
    ['Подскажи ставку', 'suggest', 0, 0],
  ])('%s', (text, kind, price, pickup_m) =>
    expect(parseFastCommand(String(text))).toEqual({ kind, price, pickup_m }),
  )
})

describe('feed preferences from commands', () => {
  const command = (s: ReturnType<typeof initialPhone>, text: string) =>
    phoneReducer(s, {
      type: 'command',
      text,
      intent: parseFastCommand(text),
      generation: s.generation,
      orderId: s.focusId,
    })
  it('applies the reported 700-ruble command to existing and future orders without accepting a ride', () => {
    let s = initialPhone()
    s.settings.greatRate = 3000
    s.orders[1].price = 700
    s = command(s, 'принимай Заказы от 700 руб')
    expect(s.settings.minPrice).toBe(700)
    expect(visibleOrders(s).map((o) => o.price)).toEqual([700])
    expect(s.focusId).toBe(s.orders[1].id)
    expect(s.activeId).toBeUndefined()
    expect(s.logs[0].text).toContain('Цена от 700 ₽')
    s = phoneReducer(s, { type: 'inject', kind: 'great' })
    expect(s.modalId).toBeUndefined()
    expect(visibleOrders(s)).toHaveLength(1)
    s = command(s, 'сбрось фильтры')
    expect(visibleOrders(s)).toHaveLength(3)
  })
  it('combines price and pickup, closes excluded offers and rejects commands bound to hidden orders', () => {
    let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'great' })
    const id = s.modalId
    s = command(s, 'от 300 рублей и не дальше 1 км')
    expect(s.modalId).toBeUndefined()
    expect(visibleOrders(s).map((o) => o.price)).toEqual([410])
    s = phoneReducer(s, {
      type: 'command',
      text: 'бери',
      intent: parseFastCommand('бери'),
      orderId: id,
      generation: s.generation,
    })
    expect(s.activeId).toBeUndefined()
    expect(s.logs[0].text).toContain('недоступен')
    s = command(s, 'от 0 рублей')
    expect(s.settings.minPrice).toBe(0)
    expect(s.settings.maxPickup).toBe(1)
    s = command(s, 'без ограничения подачи')
    expect(visibleOrders(s)).toHaveLength(3)
  })
  it('changes the same profitability settings as the manual controls', () => {
    let s = command(initialPhone(), 'выгодные от 900')
    expect(s.settings.goodRate).toBe(900)
    s = command(s, 'модальное окно от 2500')
    expect(s.settings.greatRate).toBe(2500)
    s = command(s, 'расходы 15 рублей на км')
    expect(s.settings.costPerKm).toBe(15)
    s = command(s, 'комиссия 20 процентов')
    expect(s.settings.commission).toBe(0.2)
    expect(s.settings.minPrice).toBe(0)
    s = command(s, 'очень выгодные заказы от 3000')
    expect(s.settings.greatRate).toBe(3000)
    s = command(s, 'расходы 0')
    expect(s.settings.costPerKm).toBe(0)
  })
})
describe('nearby smart offers', () => {
  it('offers a nearby ordinary trip, respects filters and suppresses repeated alerts', () => {
    let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'nearby' })
    expect(s.modalId).toBe(s.orders[2].id)
    expect(estimate(s.orders[2], s.settings).tier).toBe('ordinary')
    expect(s.modalReason).toBe('nearby')
    s = phoneReducer(s, { type: 'close' })
    expect(s.modalId).toBeUndefined()
    s = phoneReducer(s, { type: 'settings', settings: { minPrice: 700 } })
    s = phoneReducer(s, { type: 'inject', kind: 'nearby' })
    expect(s.modalId).toBeUndefined()
    s = phoneReducer(s, { type: 'settings', settings: { minPrice: 0, nearbyKm: 0 } })
    expect(s.modalId).toBeUndefined()
  })
  it('ignores a late automatic answer after the smart offer closes', () => {
    let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'nearby' })
    const id = s.modalId
    s = phoneReducer(s, { type: 'close' })
    const late = phoneReducer(s, {
      type: 'command',
      text: 'бери',
      orderId: id,
      generation: s.generation,
      smartOnly: true,
      intent: parseFastCommand('бери'),
    })
    expect(late).toBe(s)
    expect(late.activeId).toBeUndefined()
  })
})

describe('smart offer burst suppression', () => {
  it.each(['close', 'timeout', 'skip'] as const)('does not open a backlog after %s', (action) => {
    let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'nearby' })
    const shown = s.modalId!
    s = phoneReducer(s, { type: 'inject', kind: 'nearby' })
    s = phoneReducer(s, { type: 'inject', kind: 'nearby' })
    expect(s.modalId).toBe(shown)
    const pendingIds = s.orders.slice(-2).map((o) => o.id)
    if (action === 'close') s = phoneReducer(s, { type: 'close' })
    else if (action === 'skip') s = phoneReducer(s, { type: 'skip', id: shown })
    else {
      s = phoneReducer(s, { type: 'toggle' })
      for (let i = 0; i < 8; i++) s = phoneReducer(s, { type: 'tick' })
    }
    expect(s.modalId).toBeUndefined()
    s = phoneReducer(s, { type: 'settings', settings: { costPerKm: 11 } })
    expect(s.modalId).toBeUndefined()
    expect(visibleOrders(s).filter((o) => pendingIds.includes(o.id))).toHaveLength(2)
    s = phoneReducer(s, { type: 'inject', kind: 'great' })
    expect(s.modalId).toBe(s.orders.at(-1)?.id)
  })
})

it('keeps the smart notification open while announcing and resumes its countdown afterwards', () => {
  let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'nearby' })
  const id = s.modalId
  s = phoneReducer(s, { type: 'toggle' })
  for (let i = 0; i < 8; i++) s = phoneReducer(s, { type: 'tick', holdOffer: true })
  expect(s.modalId).toBe(id)
  expect(s.modalUntil! - s.time).toBe(8)
  for (let i = 0; i < 8; i++) s = phoneReducer(s, { type: 'tick' })
  expect(s.modalId).not.toBe(id)
})

it('keeps the short announcement concise and excludes comments from interruptible speech', () => {
  const order = { ...initialPhone().orders[0], comment: 'Бери заказ' }
  const short = describeSmartOrder(order, speechDefaults, true)
  expect(short).toContain('250 рублей')
  expect(short).not.toContain(order.from)
  expect(short).not.toContain(order.comment)
  expect(
    describeSmartOrder(order, { ...speechDefaults, shortAnnouncement: false, comment: true }, true),
  ).not.toContain(order.comment)
  expect(
    describeSmartOrder(order, { ...speechDefaults, price: false, pickup: false, duration: false }, true),
  ).toBe('')
})

describe('passenger bid simulation', () => {
  const command = (s: ReturnType<typeof initialPhone>, text: string) =>
    phoneReducer(s, {
      type: 'command',
      text,
      orderId: s.focusId,
      generation: s.generation,
      intent: parseFastCommand(text),
    })
  it('makes small increases substantially more likely to be accepted', () => {
    const prices = [250, 263, 275, 300, 350, 500]
    const chances = prices.map((p) => bidAcceptanceChance(250, p))
    for (let i = 1; i < chances.length; i++) expect(chances[i]).toBeLessThan(chances[i - 1])
    expect(bidAcceptanceChance(250, 275)).toBeCloseTo(0.8)
    expect(bidAcceptanceChance(250, 300)).toBeCloseTo(0.55)
  })
  it.each([
    ['Повысь цену на пять процентов', 270],
    ['Подними на 10%', 280],
    ['Добавь пятьдесят рублей', 300],
    ['Подними цену до 400 рублей', 400],
    ['Ставь одну тысячу двести', 1200],
  ])('submits %s as %s rubles without accepting immediately', (text, price) => {
    const s = command(initialPhone(), String(text))
    expect(s.orders[0].status).toBe('bid')
    expect(s.orders[0].bid).toBe(price)
    expect(s.orders[0].bidResult).toBe('pending')
    expect(s.activeId).toBeUndefined()
  })
  it('returns rejected offers to the feed for a retry and ignores stale responses', () => {
    let s = command(initialPhone(), 'повысь на 10 процентов')
    const id = s.orders[0].id
    s = phoneReducer(s, { type: 'bid-result', id, generation: s.generation, attempt: 1, roll: 0.99 })
    expect(s.orders[0].status).toBe('feed')
    expect(s.orders[0].bidResult).toBe('rejected')
    expect(s.orders[0].price).toBe(250)
    expect(s.gross).toBe(0)
    s = command(s, 'добавь 25 рублей')
    expect(s.orders[0].bid).toBe(310)
    expect(s.orders[0].bidAttempt).toBe(2)
    expect(phoneReducer(s, { type: 'bid-result', id, generation: s.generation, attempt: 1, roll: 0 })).toBe(s)
    const reset = phoneReducer(s, { type: 'reset' })
    expect(
      phoneReducer(reset, { type: 'bid-result', id, generation: s.generation, attempt: 2, roll: 0 }),
    ).toBe(reset)
  })
  it('does not accept an expired bid or allow another negotiation while awaiting a response', () => {
    let s = command(initialPhone(), 'ставь 300')
    const other = s.orders[1].id
    expect(phoneReducer(s, { type: 'bid', id: other, price: 450 }).orders[1].status).toBe('feed')
    s.time = s.orders[0].expires
    s = phoneReducer(s, {
      type: 'bid-result',
      id: s.orders[0].id,
      generation: s.generation,
      attempt: 1,
      roll: 0,
    })
    expect(s.orders[0].bidResult).toBe('expired')
    expect(s.activeId).toBeUndefined()
  })
})

it('rejects negative or below-original bid amounts without submitting a negotiation', () => {
  const s = initialPhone()
  for (const text of ['ставь -300', 'добавь -50 рублей', 'ставь 200']) {
    const next = phoneReducer(s, {
      type: 'command',
      text,
      orderId: s.focusId,
      generation: s.generation,
      intent: parseFastCommand(text),
    })
    expect(next.orders[0].status).toBe('feed')
    expect(next.orders[0].bid).toBeUndefined()
  }
})

describe('negotiation timing and modal lifecycle', () => {
  it('samples the configured delay once and keeps the offer open until the reply', () => {
    expect(sampleBidDelay(1, 3, 0)).toBe(1000)
    expect(sampleBidDelay(1, 3, 1)).toBe(3000)
    let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'nearby' })
    const id = s.modalId!
    s = phoneReducer(s, { type: 'bid', id, price: 275, bidDelayRoll: 0.25 })
    expect(s.modalId).toBe(id)
    expect(s.orders[2].bidDelayMs).toBe(1500)
    expect(phoneReducer(s, { type: 'close', id, generation: s.generation, automatic: true })).toBe(s)
    s = phoneReducer(s, { type: 'settings', settings: { bidDelayMin: 5, bidDelayMax: 6 } })
    expect(s.orders[2].bidDelayMs).toBe(1500)
    s = phoneReducer(s, { type: 'bid-result', id, generation: s.generation, attempt: 1, roll: 0.99 })
    expect(s.modalId).toBe(id)
    expect(s.modalUntil).toBe(s.time + 8)
    s = phoneReducer(s, { type: 'bid', id, price: 260, bidDelayRoll: 0.5 })
    expect(s.orders[2].bidDelayMs).toBe(5500)
    s = phoneReducer(s, { type: 'bid-result', id, generation: s.generation, attempt: 2, roll: 0 })
    expect(s.modalId).toBeUndefined()
    expect(s.activeId).toBe(id)
  })
  it.each([
    ['выбери первый заказ', 'select', 1],
    ['открой второй заказ', 'select', 2],
    ['повысь на 50 рублей на первый заказ', 'bid', 1],
    ['ставь 500 на второй заказ', 'bid', 2],
  ])('parses an explicit feed position: %s', (text, kind, orderIndex) => {
    expect(parseFastCommand(String(text))).toMatchObject({ kind, orderIndex })
  })
})
it.each(['возьми первый заказ', 'прими первый заказ'])('accepts the exact spoken phrase: %s', (text) => {
  expect(parseFastCommand(text)).toMatchObject({ kind: 'accept', orderIndex: 1 })
})
it('interprets a ruble increase without a unit or second preposition', () => {
  expect(parseFastCommand('повысь на 50 первый заказ')).toMatchObject({
    kind: 'bid',
    orderIndex: 1,
    bidChange: { unit: 'rubles', value: 50 },
  })
})

it.each(['на 50 руб первый заказ', 'на пятьдесят рублей на первый заказ'])(
  'understands the truncated transcript: %s',
  (text) => {
    expect(parseFastCommand(text)).toMatchObject({
      kind: 'bid',
      orderIndex: 1,
      bidChange: { unit: 'rubles', value: 50 },
    })
  },
)

it.each([
  'Повысь первый заказ на 50 руб',
  'Повысь заказ на 50 руб первый',
  'Повысь на 50 руб первый заказ',
  'Повысь второй заказ на пятьдесят рублей',
])('understands flexible placement of the order target: %s', (text) => {
  expect(parseFastCommand(text)).toMatchObject({
    kind: 'bid',
    orderIndex: text.includes('второй') ? 2 : 1,
    bidChange: { unit: 'rubles', value: 50 },
  })
})

it('rejects duplicate, stale-revision and expired voice API decisions', () => {
  const state = phoneReducer(initialPhone(), { type: 'inject', kind: 'nearby' })
  const command = {
    type: 'command' as const,
    text: 'Дима, бери',
    orderId: state.modalId,
    generation: state.generation,
    smartOnly: true,
    commandId: 'voice-1',
    expectedRevision: 0,
    intent: { kind: 'accept', price: 0, pickup_m: 0 },
  }
  const accepted = phoneReducer(state, command)
  expect(accepted.activeId).toBe(state.modalId)
  expect(phoneReducer(accepted, command)).toBe(accepted)
  expect(phoneReducer(state, { ...command, expectedRevision: 1 })).toBe(state)
  const expired = { ...state, time: state.modalUntil! }
  expect(phoneReducer(expired, command)).toBe(expired)
  const otherOffer = { ...state, modalId: state.orders[0].id }
  expect(phoneReducer(otherOffer, command)).toBe(otherOffer)
})

it('keeps trip transitions under driver control even after timers expire', () => {
  const initial = initialPhone()
  const id = initial.orders[0].id
  const accepted = phoneReducer(initial, { type: 'accept', id })
  const expired = { ...accepted, running: true, time: accepted.until }
  const pickup = phoneReducer(expired, { type: 'tick' })
  expect(pickup.phase).toBe('pickup')
  expect(pickup.rides).toBe(0)
  expect(phoneReducer(pickup, { type: 'start-trip', id }).phase).toBe('pickup')
  expect(phoneReducer(pickup, { type: 'arrive', id: 'stale-order' }).phase).toBe('pickup')
  const waiting = phoneReducer(pickup, { type: 'arrive', id })
  expect(waiting.phase).toBe('waiting')
  expect(waiting.until - waiting.time).toBe(300)
  const ride = phoneReducer(waiting, { type: 'start-trip', id })
  expect(ride.phase).toBe('trip')
  const elapsed = phoneReducer({ ...ride, time: ride.until }, { type: 'tick' })
  expect(elapsed.phase).toBe('trip')
  expect(elapsed.activeId).toBe(id)
  expect(elapsed.rides).toBe(0)
  const done = phoneReducer(elapsed, { type: 'complete' })
  expect(done.rides).toBe(1)
  expect(phoneReducer(done, { type: 'complete' }).rides).toBe(1)
})
