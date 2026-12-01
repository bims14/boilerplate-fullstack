import { describe, expect, it } from 'vitest'
import { evaluateShift, spreadShifts } from './comparison'
import {
  advanceExperiment,
  choices,
  createExperiment,
  defaults,
  draw,
  expectedWait,
  historical,
  labReducer,
  net,
  type Scenario,
} from './engine'
const scenario: Scenario = {
  shift: {
    id: 's1',
    driver: '7',
    start: '2025-12-01 00:00:00',
    end: '2025-12-01 00:03:00',
    rides: 1,
    earnings: 300,
  },
  duration: 180,
  initialZone: '1',
  initialZoneAt: 0,
  radius: 10,
  orders: [
    { id: 'cheap', at: 1, from: '1', to: '2', distance: 2, duration: 30, price: 150 },
    { id: 'better', at: 1, from: '2', to: '1', distance: 2, duration: 30, price: 400 },
  ],
  bids: [
    {
      orderId: 'cheap',
      at: 5,
      acceptAt: 10,
      doneAt: 50,
      pickupKm: 1,
      pickupSeconds: 10,
      price: 300,
      outcome: 'done',
      source: 'feed',
    },
  ],
  snapshots: [
    { at: 0, zone: '1', orders: [] },
    { at: 60, zone: '2', orders: ['cheap'] },
  ],
  demand: [],
  distances: { '1:1': 0, '2:2': 0, '1:2': 1, '2:1': 1 },
  zones: ['1', '2'],
  excludedZones: 0,
  sources: [],
}
const config = { ...defaults, acceptProbability: 1, winProbability: 1, adherence: 1, radius: 10 }
const running = () => ({ ...createExperiment(scenario, config), running: true })
describe('one-driver paired experiment', () => {
  it('owns independent states with identical initial conditions', () => {
    const e = running()
    e.baseline.metrics.gross = 123
    e.baseline.seen.push('x')
    expect(e.smart.metrics.gross).toBe(0)
    expect(e.smart.seen).toEqual([])
    expect(e.smart.zone).toBe(e.baseline.zone)
  })
  it('is reproducible across clock speeds and seek', () => {
    const fast = advanceExperiment(running(), scenario, 180)
    let slow = running()
    for (let i = 0; i < 180; i++) slow = advanceExperiment(slow, scenario, 1)
    expect(fast).toEqual(slow)
    const seek = labReducer(running(), { type: 'seek', time: 180 }, scenario)
    expect(seek.smart).toEqual(fast.smart)
    expect(seek.samples).toEqual(fast.samples)
    expect(advanceExperiment(running(), scenario, 180)).toEqual(fast)
  })
  it('produces identical results when nobody follows recommendations', () => {
    const e = advanceExperiment(
      { ...createExperiment(scenario, { ...config, adherence: 0 }), running: true },
      scenario,
      180,
    )
    expect(e.smart.metrics).toEqual(e.baseline.metrics)
    expect(e.smart.taken).toEqual(e.baseline.taken)
    expect(e.firstDifference).toBeUndefined()
  })
  it('stops at the first differing proposal and also detects a filtered-out proposal', () => {
    const stopped = labReducer(createExperiment(scenario, config), { type: 'firstDifference' }, scenario)
    expect(stopped.time).toBe(15)
    expect(stopped.running).toBe(false)
    expect(stopped.firstDifference?.baseline?.orderId).toBe('cheap')
    expect(stopped.firstDifference?.smart?.orderId).toBe('better')
    const advanced = advanceExperiment(running(), scenario, scenario.duration)
    expect(labReducer(advanced, { type: 'firstDifference' }, scenario)).toEqual(stopped)
    const filtered = labReducer(
      createExperiment(scenario, { ...config, minPrice: 1000 }),
      { type: 'firstDifference' },
      scenario,
    )
    expect(filtered.firstDifference?.smart).toBeUndefined()
    expect(filtered.firstDifference?.smartAvailable).toBe(2)
    expect(filtered.firstDifference?.smartRanked).toBe(0)
  })
  it('applies changed decision intervals and order age limits to both strategies', () => {
    const slower = { ...config, decisionInterval: 30, orderLifetime: 40 }
    const stopped = labReducer(createExperiment(scenario, slower), { type: 'firstDifference' }, scenario)
    expect(stopped.time).toBe(30)
    const expired = advanceExperiment(
      { ...createExperiment(scenario, { ...slower, orderLifetime: 15 }), running: true },
      scenario,
      30,
    )
    expect(expired.baseline.events).toEqual([])
    expect(expired.smart.events).toEqual([])
  })
  it('samples distinct catalog shifts and averages reproducible paired trials', () => {
    const catalog = Array.from({ length: 15 }, (_, i) => ({
      ...scenario.shift,
      id: String(i),
      start: `2025-12-${String(i + 1).padStart(2, '0')} 00:00:00`,
    })).reverse()
    expect(spreadShifts(catalog).map(({ id }) => id)).toEqual(['1', '4', '7', '10', '13'])
    const reference = advanceExperiment(running(), scenario, scenario.duration)
    const trial = evaluateShift({ scenario, config, repeats: 1 })
    expect(trial.baseline).toBe(net(reference.baseline.metrics, config, scenario.duration))
    expect(trial.smart).toBe(net(reference.smart.metrics, config, scenario.duration))
    expect(trial.differences).toEqual([trial.smart - trial.baseline])
  })
  it('changes choice, not the market or winning rules', () => {
    const e = advanceExperiment(running(), scenario, 15)
    expect(e.baseline.current).toBe('cheap')
    expect(e.smart.current).toBe('better')
    expect(e.baseline.taken).toEqual([])
    expect(e.smart.taken).toEqual([])
    const taken = advanceExperiment(e, scenario, 8)
    expect(taken.baseline.metrics.accepted).toBe(1)
    expect(taken.smart.metrics.accepted).toBe(1)
  })
  it('ranks the three nearest eligible orders by fare per hour', () => {
    const example: Scenario = {
      ...scenario,
      zones: ['1', '2', '3', '4'],
      distances: { '1:1': 0, '1:2': 1, '1:3': 2, '1:4': 4 },
      orders: [
        { id: 'near', at: 1, from: '1', to: '1', distance: 3, duration: 1200, price: 240 },
        { id: 'best-nearby', at: 1, from: '2', to: '1', distance: 3, duration: 550, price: 350 },
        { id: 'third', at: 1, from: '3', to: '1', distance: 3, duration: 700, price: 300 },
        { id: 'far', at: 1, from: '4', to: '1', distance: 3, duration: 60, price: 1500 },
      ],
    }
    const run = (minPrice: number) =>
      advanceExperiment(
        { ...createExperiment(example, { ...config, minPrice }), running: true },
        example,
        15,
      )
    const e = run(0)
    expect(e.baseline.current).toBe('near')
    expect(e.smart.current).toBe('best-nearby')
    expect(e.smart.availableOptions).toBe(4)
    expect(e.smart.alternatives.map(({ orderId }) => orderId)).toEqual(['best-nearby', 'third', 'near'])
    expect(e.smart.alternatives[0].grossPerHour).toBeCloseTo((350 * 3600) / (550 + 144))
    const filtered = run(500)
    expect(filtered.smart.alternatives.map(({ orderId }) => orderId)).toEqual(['far'])
    expect(filtered.baseline.current).toBe('near')
  })
  it('lets competitors take a recommended order before the driver responds', () => {
    const s = { ...scenario, orders: [{ ...scenario.orders[0], competitorAt: 16 }] }
    const e = advanceExperiment({ ...createExperiment(s, config), running: true }, s, 30)
    expect(e.smart.metrics.accepted).toBe(0)
    expect(e.baseline.metrics.accepted).toBe(0)
    expect(e.smart.metrics.lost).toBe(1)
    expect(e.smart.metrics.gross).toBe(0)
  })
  it('shares random draws by event identity, independent of call order', () => {
    const first = draw(42, 'cheap', 'win')
    draw(42, 'other', 'win')
    expect(draw(42, 'cheap', 'win')).toBe(first)
    expect(draw(43, 'cheap', 'win')).not.toBe(first)
    expect(draw(42, 'cheap', 'respond')).not.toBe(first)
  })
  it('does not leak future demand slots into current recommendations', () => {
    const future = { ...scenario, demand: [{ zone: '1', at: 0, orders: 100000, drivers: 1 }] }
    expect(expectedWait(future, '1', 899)).toBe(300)
    expect(expectedWait(future, '1', 900)).toBe(60)
    expect(choices(future, running().smart, config, 15)).toEqual(
      choices(scenario, running().smart, config, 15),
    )
  })
  it('reconstructs observed earnings only after completion with shared cost assumptions', () => {
    const before = historical(scenario, 49),
      after = historical(scenario, 50)
    expect(before.metrics.gross).toBe(0)
    expect(after.metrics.gross).toBe(300)
    expect(after.metrics.completed).toBe(1)
    expect(after.metrics.emptyKm).toBe(1)
    expect(after.metrics.tripKm).toBe(2)
    expect(net(after.metrics, { ...config, commission: 0.1, fixedPerHour: 0 }, 50)).toBe(240)
    expect(historical(scenario, 30).zone).toBe('1')
  })
  it('does not use historical outcomes to assign experimental earnings', () => {
    const changed = {
      ...scenario,
      bids: [],
      snapshots: [],
      shift: { ...scenario.shift, earnings: 999999, rides: 999 },
    }
    const e = advanceExperiment(running(), scenario, 180),
      other = advanceExperiment(running(), changed, 180)
    expect(e.smart).toEqual(other.smart)
    expect(e.baseline).toEqual(other.baseline)
  })
  it('includes idle cost and stops exactly at shift end without paying incomplete trips', () => {
    const s = { ...scenario, duration: 25, orders: [{ ...scenario.orders[0], duration: 1000 }] }
    const e = advanceExperiment({ ...createExperiment(s, config), running: true }, s, 1000)
    expect(e.time).toBe(25)
    expect(e.running).toBe(false)
    expect(e.smart.metrics.gross).toBe(0)
    expect(net(e.smart.metrics, config, 25)).toBeLessThan(0)
    const m = e.smart.metrics
    expect(m.idleSeconds + m.pickupSeconds + m.tripSeconds).toBe(25)
  })
  it('keeps unknown zones distinct and excludes them from simulation choices', () => {
    const s = { ...scenario, orders: [{ ...scenario.orders[0], from: 'other' }] }
    expect(choices(s, running().smart, config, 15)).toEqual([])
  })
  it('applies configuration by resetting both copies and retains it on reset', () => {
    const e = advanceExperiment(running(), scenario, 50),
      c = { ...config, seed: 99, costPerKm: 15 }
    const reset = labReducer(e, { type: 'configure', config: c }, scenario)
    expect(reset.time).toBe(0)
    expect(reset.running).toBe(false)
    expect(reset.baseline.metrics.gross).toBe(0)
    expect(labReducer(reset, { type: 'reset' }, scenario).config).toEqual(c)
  })
})
