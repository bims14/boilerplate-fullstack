import { describe, expect, it } from 'vitest'
import { estimate, initialPhone, phoneReducer, visibleOrders } from './model'
import { describeOrder, describeSmartOrder, parseFastCommand, speechDefaults } from './speech'
describe('phone order simulator', () => {
  it('highlights a profitable order and automatically opens only exceptional offers', () => {
    const s = initialPhone()
    expect(estimate(s.orders[0], s.settings).tier).toBe('ordinary')
    expect(estimate(s.orders[1], s.settings).tier).toBe('good')
    expect(s.modalId).toBeUndefined()
    const great = phoneReducer(s, { type: 'inject', kind: 'great' })
    expect(great.modalId).toBe(great.orders[2].id)
    expect(estimate(great.orders[2], great.settings).tier).toBe('great')
    expect(great.modalUntil).toBe(8)
  })
  it('expires the notification at eight seconds without removing a still-available order', () => {
    let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'great' })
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
  it('does not count counteroffers as won trips, and pays accepted orders only on completion', () => {
    const s = initialPhone(),
      id = s.orders[0].id,
      bid = phoneReducer(s, { type: 'bid', id, price: 400 })
    expect(bid.orders[0].bid).toBe(400)
    expect(bid.gross).toBe(0)
    expect(bid.activeId).toBeUndefined()
    const accepted = phoneReducer(s, { type: 'accept', id }),
      done = phoneReducer(accepted, { type: 'complete' })
    expect(done.gross).toBe(250)
    expect(phoneReducer(done, { type: 'complete' }).gross).toBe(250)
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
    let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'great' })
    const shown = s.modalId!
    s = phoneReducer(s, { type: 'inject', kind: 'great' })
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
  let s = phoneReducer(initialPhone(), { type: 'inject', kind: 'great' })
  const id = s.modalId
  s = phoneReducer(s, { type: 'toggle' })
  for (let i = 0; i < 8; i++) s = phoneReducer(s, { type: 'tick', holdOffer: true })
  expect(s.modalId).toBe(id)
  expect(s.modalUntil! - s.time).toBe(8)
  for (let i = 0; i < 8; i++) s = phoneReducer(s, { type: 'tick' })
  expect(s.modalId).toBeUndefined()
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
