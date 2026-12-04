import { expect, it } from 'vitest'
import { initialPhone, phoneReducer } from './model'
import { speechDefaults, parseFastCommand } from './speech'
import { auditSemifinalLog, serializeSemifinalLog, serializeVoiceLogs } from './exportLogs'
import { importVoiceScenarios, parseCSV } from './importScenario'

it('exports spoken events with official CSV columns, shift time and audio times', () => {
  const [scenario] = importVoiceScenarios({
    'orders.csv':
      'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price\n42,2025-12-01 09:00:00,1,2,2000,300,400',
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 09:00:00,1,42,200',
    'smart_notifications.csv': 'shift_id,driver_id,order_id,sent_ts,price,pickup_m',
  })
  const origin = Date.parse('2026-12-04T10:00:00Z')
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state = phoneReducer(state, { type: 'toggle', startedAt: origin + 100 })
  for (const details of [
    { event: 'offer_presented', order_id: '42' },
    {
      event: 'recommend',
      utterance_id: 'u',
      order_id: '42',
      playback_start_perf_ms: 1450,
      requested_text: 'Сценарий',
    },
    { event: 'speech_transcript', utterance_id: 'u', generated_text: 'Четыреста, бери.' },
    { event: 'speech_finished', utterance_id: 'u' },
    {
      event: 'driver_speech',
      item_id: 'i',
      order_id: '42',
      bid: 450,
      transcript: 'Ставь 450',
      speech_end_perf_ms: 3060,
    },
    {
      event: 'speech_started',
      utterance_id: 'r',
      item_id: 'i',
      playback_start_perf_ms: 3410,
      requested_text: 'Поставил.',
    },
    { event: 'speech_finished', utterance_id: 'r' },
  ])
    state = phoneReducer(state, { type: 'diagnostic', text: 'audit', details })
  const csv = serializeSemifinalLog(state, origin)!
  expect(csv.split('\r\n')[0]).toBe('ts,speaker,order_id,action,bid,text,real_ts')
  const [offer, driver, reply] = parseCSV(csv)
  expect(offer).toMatchObject({
    ts: '2025-12-01 09:00:01',
    speaker: 'assistant',
    order_id: '42',
    action: 'recommend',
    text: 'Четыреста, бери.',
  })
  expect(driver).toMatchObject({
    ts: '2025-12-01 09:00:02',
    speaker: 'driver',
    order_id: '42',
    action: 'command',
    bid: '450',
  })
  expect(reply).toMatchObject({
    ts: '2025-12-01 09:00:03',
    action: 'info',
    order_id: '42',
    text: 'Поставил.',
  })
  expect([offer, driver, reply].map(({ real_ts }) => real_ts.slice(-4))).toEqual(['.450', '.060', '.410'])
  expect(parseCSV(csv)).toHaveLength(3)
  expect(auditSemifinalLog(csv)).toEqual({ rows: 3, commands: 1, replies: 2, missingRealTs: 0 })
  const [fastOffer, fastDriver] = parseCSV(serializeSemifinalLog(state, origin, 2)!)
  expect(fastOffer.ts).toBe('2025-12-01 09:00:02')
  expect(fastDriver.ts).toBe('2025-12-01 09:00:05')
})

it('flags missing real timestamps before the team submits the semifinal log', () => {
  expect(
    auditSemifinalLog(
      'ts,speaker,order_id,action,bid,text,real_ts\n2025-12-01 09:00:02,driver,42,command,,Ставь 450,',
    ),
  ).toEqual({ rows: 1, commands: 1, replies: 0, missingRealTs: 1 })
})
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

it('records and exports CSV speech logs for ordinary uploaded scenarios too', () => {
  const [scenario] = importVoiceScenarios({
    'orders.csv':
      'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,cancel_ts\n42,2025-12-01 09:00:00,1,2,2000,300,400,',
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 09:00:00,1,42,200',
    'smart_notifications.csv': 'shift_id,driver_id,order_id,sent_ts,price,pickup_m',
  })
  expect(scenario.semifinal).toBe(false)
  const origin = Date.parse('2026-12-04T10:00:00Z')
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state = phoneReducer(state, { type: 'toggle', startedAt: origin })
  state = phoneReducer(state, {
    type: 'diagnostic',
    text: 'речь',
    details: {
      event: 'driver_speech',
      item_id: 'u1',
      transcript: 'Дима бери',
      speech_end_perf_ms: 1000,
      order_id: '42',
    },
  })
  expect(state.contestSpeech).toHaveLength(1)
  const csv = serializeSemifinalLog(state, origin)
  expect(csv).toContain('ts,speaker,order_id,action,bid,text,real_ts')
  expect(csv).toContain('Дима бери')
})

it('round-trips CSV quotes, commas, multiline Russian text, empty order references and millisecond timing', () => {
  const [scenario] = importVoiceScenarios({
    'orders.csv':
      'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price\n42,2025-12-01 09:00:00,1,2,2000,300,400',
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 09:00:00,1,42,200',
    'smart_notifications.csv': 'shift_id,driver_id,order_id,sent_ts,price,pickup_m',
  })
  const origin = Date.parse('2026-12-04T10:00:00Z')
  const events = [
    {
      event: 'driver_speech',
      item_id: 'command',
      transcript: 'Дима, скажи "доход"\nза сегодня',
      speech_end_perf_ms: 1000,
    },
    {
      event: 'speech_started',
      utterance_id: 'reply',
      item_id: 'command',
      requested_text: 'Неверный сценарий',
      playback_start_perf_ms: 1350,
    },
    {
      event: 'speech_transcript',
      utterance_id: 'reply',
      generated_text: 'Доход — 450 рублей, без комиссии.',
    },
    { event: 'speech_finished', utterance_id: 'reply' },
    { event: 'speech_started', utterance_id: 'reply', playback_start_perf_ms: 1350 },
  ]
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state = phoneReducer(state, { type: 'toggle', startedAt: origin })
  for (const details of events) state = phoneReducer(state, { type: 'diagnostic', text: 'audit', details })
  const csv = serializeSemifinalLog(state, origin)!
  const rows = parseCSV(csv)
  expect(rows).toHaveLength(2)
  expect(Object.keys(rows[0])).toEqual(['ts', 'speaker', 'order_id', 'action', 'bid', 'text', 'real_ts'])
  expect(rows[0]).toMatchObject({
    speaker: 'driver',
    order_id: '',
    bid: '',
    text: 'Дима, скажи "доход"\nза сегодня',
  })
  expect(rows[1]).toMatchObject({
    speaker: 'assistant',
    action: 'info',
    order_id: '',
    text: 'Доход — 450 рублей, без комиссии.',
  })
  expect(Date.parse(rows[1].real_ts.replace(' ', 'T')) - Date.parse(rows[0].real_ts.replace(' ', 'T'))).toBe(
    350,
  )
  expect(csv).toContain('""доход""')
})

it('leaves unmeasured endpoints and interrupted speech empty rather than inventing evidence', () => {
  const [scenario] = importVoiceScenarios({
    'orders.csv':
      'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price\n42,2025-12-01 09:00:00,1,2,2000,300,400',
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 09:00:00,1,42,200',
    'smart_notifications.csv': 'shift_id,driver_id,order_id,sent_ts,price,pickup_m',
  })
  const origin = Date.parse('2026-12-04T10:00:00Z')
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state = phoneReducer(state, { type: 'toggle', startedAt: origin })
  for (const details of [
    { event: 'driver_speech', item_id: 'missing', transcript: 'Дима бери', order_id: '42' },
    {
      event: 'recommend',
      utterance_id: 'interrupted',
      order_id: '42',
      requested_text: 'Полный текст не был произнесён.',
      playback_start_perf_ms: 1500,
    },
    {
      event: 'speech_transcript',
      utterance_id: 'interrupted',
      generated_text: 'Полный текст не был произнесён.',
    },
    { event: 'speech_interrupted', utterance_id: 'interrupted' },
    { event: 'speech_requested', utterance_id: 'never-started', requested_text: 'Не было звука' },
  ])
    state = phoneReducer(state, { type: 'diagnostic', text: 'audit', details })
  const rows = parseCSV(serializeSemifinalLog(state, origin)!)
  expect(rows).toHaveLength(2)
  expect(rows[0].real_ts).toBe('')
  expect(rows[1]).toMatchObject({ action: 'recommend', order_id: '42', text: '' })
})
