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
  expect(data.schemaVersion).toBe(2)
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

it('exports auditable speech and missing latency separately without calculating points', () => {
  let s = initialPhone()
  for (const details of [
    { event: 'offer_presented', order_id: 'a' },
    {
      event: 'recommend',
      utterance_id: 'u1',
      order_id: 'a',
      word_count: 4,
      requested_text: 'Выгодный заказ. 300 рублей.',
      order_available: true,
      expected_income_per_hour: 900,
    },
    { provider: 'yandex', measurement_version: 2, session_id: 's', item_id: 'c', expects_response: true },
    {
      provider: 'yandex',
      measurement_version: 2,
      session_id: 's',
      item_id: 'c',
      real_ts_missing_reason: 'local_segment_missing',
    },
  ])
    s = phoneReducer(s, { type: 'diagnostic', text: 'audit', details })
  const data = JSON.parse(serializeVoiceLogs(s, speechDefaults, [], null))
  expect(data.events.find((e: { event: string }) => e.event === 'recommend')).toMatchObject({
    order_id: 'a',
    order_available: true,
    requested_text: expect.any(String),
    model_ts: 0,
  })
  expect(data.metrics.speech).toMatchObject({ utterances: 1, averageWords: 4, estimatedTexts: 1 })
  expect(data.metrics.real_ts).toMatchObject({
    count: 0,
    unmeasured: 1,
    missingReasons: { local_segment_missing: 1 },
  })
  expect(data.metrics).not.toHaveProperty('points')
})
