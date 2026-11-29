/// <reference types="node" />
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
// Read at test runtime: the frontend Docker build does not require backend files.
const cases: {
  price: number
  suggested: number
  duration: number
  pickup: number
  minPrice: number
  maxPickup: number
  rate: number
  bid: number
  fits: boolean
}[] = JSON.parse(
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../backend/internal/modules/drivee/testdata/offer_cases.json',
    ),
    'utf8',
  ),
)
import {
  advance,
  assessOffer,
  createDriver,
  driverFeed,
  initialState,
  reduce,
  shortlistOffers,
  type Dataset,
  type Order,
  type State,
} from './engine'
const data: Dataset = {
  offerPolicy: {
    pickupSpeedKmh: 25,
    minimumSeconds: 60,
    minimumRate: 600,
    maxBidIncrease: 0.15,
    notificationSeconds: 8,
  },
  start: '2025-12-01T00:00:00',
  duration: 300,
  reactionSeconds: 3,
  orders: [
    { id: 'low', at: 1, from: 1, to: 2, distance: 2, duration: 1800, price: 150, recommended: 200 },
    { id: 'high', at: 1, from: 1, to: 2, distance: 2, duration: 600, price: 400, recommended: 500 },
  ],
  zones: [
    { id: 1, demand: 2 },
    { id: 2, demand: 0 },
  ],
  drivers: [],
  distances: { '1:2': 2, '2:1': 2 },
  sources: [],
  historicalAcceptance: 0,
  historicalBidPrice: 0,
}
function setup(): State {
  return { ...initialState(data), running: true, drivers: [createDriver('d', 'Айсен', 1, 25, false)] }
}
describe('jora smart offers', () => {
  it('matches the same scoring fixture as the original Go implementation', () => {
    for (const c of cases) {
      const d = createDriver('d', 'Айсен', 1)
      d.minPrice = c.minPrice
      d.maxPickupKm = c.maxPickup / 1000
      const o: Order = {
        id: '1',
        at: 0,
        from: 2,
        to: 1,
        distance: 1,
        duration: c.duration,
        price: c.price,
        recommended: c.suggested,
        status: 'waiting',
        rejected: [],
      }
      const assessment = assessOffer({ ...data, distances: { '1:2': c.pickup / 1000 } }, d, o)
      expect(assessment).toMatchObject({ rate: c.rate, bid: c.bid, fits: c.fits })
    }
  })
  it('ranks by profitability, skips low-profit recommendations, and retains full manual feed', () => {
    const s = advance(setup(), data, 1)
    expect(s.drivers[0].orderId).toBe('high')
    const cards = driverFeed(s, data, s.drivers[0])
    expect(cards.map((c) => c.order.id)).toEqual(['high', 'low'])
    expect(cards[1].recommended).toBe(false)
  })
  it('shortlists the three nearest eligible orders and puts the best rate first', () => {
    const driver = createDriver('d', 'Айсен', 1)
    driver.minPrice = 100
    const scenario = { ...data, distances: { '1:2': 1, '1:3': 2, '1:4': 3, '1:5': 8 } }
    const offers = [
      { id: 'closest', from: 2, price: 210, duration: 1800 },
      { id: 'better-rate', from: 3, price: 350, duration: 900 },
      { id: 'third-nearest', from: 4, price: 200, duration: 1500 },
      { id: 'distant', from: 5, price: 1500, duration: 600 },
      { id: 'out-of-filter', from: 1, price: 50, duration: 60 },
    ]
    const state = setup()
    state.orders = offers.map((order) => ({
      ...data.orders[0],
      ...order,
      status: 'waiting',
      rejected: [],
    }))
    const feed = driverFeed(state, scenario, driver)
    const savedIds = feed.map(({ order }) => order.id)
    const shortlist = shortlistOffers(feed, scenario.offerPolicy)
    expect(shortlist.map(({ order }) => order.id)).toEqual(['better-rate', 'closest', 'third-nearest'])
    expect(shortlist[0].perHour).toBeCloseTo((350 * 3600) / (900 + 288))
    expect(feed.map(({ order }) => order.id)).toEqual(savedIds)
    expect(feed).toHaveLength(5)
  })

  it('applies filters only to smart recommendations and preserves them on reset', () => {
    const s = setup()
    s.drivers[0].minPrice = 500
    const noOffers = advance(s, data, 1)
    expect(noOffers.drivers[0].status).toBe('idle')
    expect(driverFeed(noOffers, data, noOffers.drivers[0])).toHaveLength(2)
    const manual = reduce(noOffers, { type: 'select-offer', id: 'd', orderId: 'low' }, data)
    expect(manual.drivers[0].orderId).toBe('low')
    expect(reduce(manual, { type: 'reset' }, data).drivers[0].minPrice).toBe(500)
  })
  it('expires smart notifications exactly at eight seconds and never repeats rejected orders', () => {
    const s = advance(setup(), data, 1)
    expect(s.drivers[0].offerExpiresAt).toBe(9)
    expect(advance(s, data, 7).drivers[0].status).toBe('offered')
    const expired = advance(s, data, 8)
    expect(expired.drivers[0].status).toBe('idle')
    expect(expired.orders.find((o) => o.id === 'high')?.rejected).toContain('d')
    expect(advance(expired, data, 1).drivers[0].status).toBe('idle')
  })
  it('records a bid without turning it into a won trip or earnings', () => {
    const s = advance(setup(), data, 1)
    const bid = reduce(s, { type: 'bid', id: 'd', orderId: 'high', price: 460 }, data)
    expect(bid.orders.find((o) => o.id === 'high')?.bids).toEqual([{ driverId: 'd', price: 460, at: 1 }])
    expect(bid.revenue).toBe(0)
    expect(bid.completed).toBe(0)
    expect(bid.drivers[0].status).toBe('idle')
  })
  it('binds delayed commands to the offered order at submission time', () => {
    const s = advance(setup(), data, 1)
    const expired = advance(s, data, 8)
    const result = reduce(
      expired,
      {
        type: 'command',
        id: 'd',
        orderId: 'high',
        text: 'Бери',
        intent: { kind: 'accept', price: 0, pickup_m: 0 },
      },
      data,
    )
    expect(result.drivers[0].status).toBe('idle')
    expect(result.events[0].text).toContain('уже недоступен')
  })
  it('does not reserve the same order for two smart drivers', () => {
    const s = setup()
    s.drivers.push(createDriver('other', 'Михаил', 1, 25, false))
    const offered = advance(s, data, 1)
    expect(offered.drivers.filter((d) => d.status === 'offered')).toHaveLength(1)
  })
  it('uses ordinary nearest-driver mode when smart suggestions are disabled', () => {
    const s = setup()
    s.drivers[0].smart = false
    const offered = advance(s, data, 1)
    expect(offered.drivers[0].orderId).toBe('low')
    expect(offered.drivers[0].offerExpiresAt).toBe(31)
  })
})
