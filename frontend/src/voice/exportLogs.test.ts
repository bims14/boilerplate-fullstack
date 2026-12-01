import { expect, it } from 'vitest'
import { initialPhone, phoneReducer } from './model'
import { speechDefaults, parseFastCommand } from './speech'
import { serializeVoiceLogs } from './exportLogs'
it('exports chronological structured commands, diagnostics, settings and orders without mutating the journal', () => {
  let state = initialPhone()
  state = phoneReducer(state, { type: 'diagnostic', text: 'Activated', details: { transcript: 'повысь' } })
  state = phoneReducer(state, {
    type: 'command',
    text: 'на 50 руб первый заказ',
    orderId: state.orders[0].id,
    generation: state.generation,
    intent: parseFastCommand('на 50 руб первый заказ'),
  })
  const before = [...state.logs]
  const data = JSON.parse(serializeVoiceLogs(state, speechDefaults, [12, 20], 100))
  expect(data.schemaVersion).toBe(1)
  expect(data.logs.map((log: { id: number }) => log.id)).toEqual([...before].reverse().map((log) => log.id))
  expect(data.logs.find((log: { kind: string }) => log.kind === 'command').details.intent).toMatchObject({
    kind: 'bid',
    orderIndex: 1,
  })
  expect(data.logs.find((log: { kind: string }) => log.kind === 'diagnostic').details.transcript).toBe(
    'повысь',
  )
  expect(data.orders[0].bid).toBe(300)
  expect(data.metrics.commandCommitMs).toEqual([12, 20])
  expect(state.logs).toEqual(before)
})
