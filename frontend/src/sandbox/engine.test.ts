import { describe, expect, it } from 'vitest'
import { advance, createDriver, initialState, reduce, type Dataset, type State } from './engine'
export const data: Dataset = {
  offerPolicy: {
    pickupSpeedKmh: 25,
    minimumSeconds: 60,
    minimumRate: 600,
    maxBidIncrease: 0.15,
    notificationSeconds: 8,
  },
  start: '2025-12-01T00:00:00',
  duration: 60,
  reactionSeconds: 3,
  orders: [{ id: 'o1', at: 1, from: 1, to: 2, distance: 1, duration: 10, price: 250 }],
  zones: [
    { id: 1, demand: 1 },
    { id: 2, demand: 0 },
  ],
  drivers: [],
  distances: { '1:2': 5, '2:1': 5 },
  sources: [],
  historicalAcceptance: 50,
  historicalBidPrice: 250,
}
function setup(auto = true): State {
  return { ...initialState(data), running: true, drivers: [createDriver('d1', 'Айсен', 1, 10, auto, false)] }
}
describe('CSV dispatch simulation', () => {
  it('offers to the nearest driver, completes the ride and counts revenue once', () => {
    const s = setup()
    s.drivers.push(createDriver('d2', 'Иван', 2, 10, true, false))
    const offered = advance(s, data, 1)
    expect(offered.drivers[0].status).toBe('offered')
    expect(offered.drivers[1].status).toBe('idle')
    const complete = advance(offered, data, 40)
    expect(complete.completed).toBe(1)
    expect(complete.revenue).toBe(250)
    expect(complete.drivers[0]).toMatchObject({ zone: 2, earnings: 250, rides: 1, status: 'idle' })
    expect(advance(complete, data, 40).revenue).toBe(250)
    expect(s.cursor).toBe(0)
  })
  it('lets long trips finish after the CSV arrival window ends', () => {
    const longTrip = { ...data, orders: [{ ...data.orders[0], duration: 10000 }] }
    const done = advance(setup(), longTrip, 11000)
    expect(done.completed).toBe(1)
    expect(done.running).toBe(false)
    expect(done.drivers[0].status).toBe('idle')
  })
  it('handles acceleration identically to second-by-second replay', () => {
    const s = setup()
    let slow = s
    for (let i = 0; i < 50; i++) slow = advance(slow, data, 1)
    expect(advance(s, data, 50)).toEqual(slow)
  })
  it('does not assign orders outside a driver radius; expires unmatched orders', () => {
    const s = setup()
    s.drivers[0].zone = 2
    s.drivers[0].radius = 1
    const end = advance(s, data, 200)
    expect(end.expired).toBe(1)
    expect(end.completed).toBe(0)
    expect(end.drivers[0].status).toBe('idle')
  })
  it('supports manual acceptance, refusal and response timeout', () => {
    const offered = advance(setup(false), data, 1)
    const accepted = reduce(offered, { type: 'accept', id: 'd1' }, data)
    expect(accepted.drivers[0].status).toBe('pickup')
    const declined = reduce(offered, { type: 'decline', id: 'd1' }, data)
    expect(declined.orders[0].rejected).toEqual(['d1'])
    expect(advance(declined, data, 2).drivers[0].status).toBe('idle')
    const timedOut = advance(offered, data, 31)
    expect(timedOut.drivers[0].status).toBe('idle')
    expect(timedOut.orders[0].rejected).toContain('d1')
  })
  it('releases orders when a busy driver is removed; reset preserves configuration', () => {
    const offered = advance(setup(), data, 1)
    const removed = reduce(offered, { type: 'remove', id: 'd1' }, data)
    expect(removed.drivers).toHaveLength(0)
    expect(removed.orders[0].status).toBe('waiting')
    const reset = reduce(advance(offered, data, 40), { type: 'reset' }, data)
    expect(reset.time).toBe(0)
    expect(reset.orders).toHaveLength(0)
    expect(reset.drivers[0]).toEqual(setup().drivers[0])
  })
  it('does not advance while paused or dispatch to a busy driver twice', () => {
    const s = setup()
    expect(advance({ ...s, running: false }, data, 20).time).toBe(0)
    const more = { ...data, orders: [...data.orders, { ...data.orders[0], id: 'o2' }] }
    const offered = advance(s, more, 1)
    expect(offered.orders.filter((o) => o.status === 'offered')).toHaveLength(1)
    expect(offered.orders.filter((o) => o.status === 'waiting')).toHaveLength(1)
  })
})
