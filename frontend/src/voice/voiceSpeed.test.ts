import { expect, it } from 'vitest'
import { voiceSpeedStats } from './voiceSpeed'
import type { PhoneLog } from './model'

const log = (id: number, details: Record<string, unknown>): PhoneLog => ({
  id,
  at: id,
  kind: 'diagnostic',
  text: 'test',
  details: {
    provider: 'yandex',
    session_id: 's1',
    measurement_version: 2,
    measurement_source: 'local_silero_to_browser_output',
    ...details,
  },
})
it('excludes the invalid session-relative measurements from earlier versions', () => {
  expect(
    voiceSpeedStats([
      log(1, {
        item_id: 'old',
        real_ts: 20.12,
        measurement_version: undefined,
        measurement_source: 'audio_timeline_to_browser_output',
      }),
      log(2, { item_id: 'new', real_ts: 1.2 }),
    ]),
  ).toMatchObject({ last: 1200, median: 1200, count: 1 })
})
it('aggregates all measured responses, deduplicates events and exposes missing answers', () => {
  const logs = [
    log(10, { item_id: 'c', expects_response: true }),
    log(9, { item_id: 'b', real_ts: 2 }),
    log(8, { item_id: 'a', real_ts: 1 }),
    log(7, { item_id: 'a', real_ts: 1 }),
    log(6, { item_id: 'a', expects_response: true }),
    log(5, { stale_offer_started: true, offer_key: '0:order1' }),
    log(4, { stale_offer_started: true, offer_key: '0:order1' }),
    log(3, { item_id: 'bad', real_ts: -1 }),
  ]
  expect(voiceSpeedStats(logs)).toMatchObject({
    median: 1500,
    last: 2000,
    count: 2,
    unmeasured: 1,
  })
  expect(
    voiceSpeedStats(Array.from({ length: 40 }, (_, i) => log(i, { item_id: String(i), real_ts: 1 }))).count,
  ).toBe(40)
})

it('distinguishes missing endpoints, interruptions and queued output without counting silent commands', () => {
  expect(
    voiceSpeedStats([
      log(8, { item_id: 'measured', real_ts: 0.9 }),
      log(7, { item_id: 'measured', real_ts_missing_reason: 'local_segment_missing' }),
      log(6, { item_id: 'measured', expects_response: true }),
      log(5, { item_id: 'interrupted', real_ts_missing_reason: 'response_interrupted' }),
      log(4, { item_id: 'interrupted', expects_response: true }),
      log(3, { item_id: 'queued', expects_response: true }),
      log(2, { item_id: 'missing', expects_response: true, real_ts_missing_reason: 'local_vad_unavailable' }),
      log(1, { item_id: 'silent', response_intended: true }),
    ]),
  ).toMatchObject({
    count: 1,
    unmeasured: 3,
    missingReasons: { response_interrupted: 1, waiting_for_output: 1, local_vad_unavailable: 1 },
  })
})

it('preserves the original empty-audio reason in either export order', () => {
  const logs = [
    log(1, { item_id: 'a', expects_response: true }),
    log(2, { item_id: 'a', real_ts_missing_reason: 'empty_audio_response' }),
    log(3, { item_id: 'a', real_ts_missing_reason: 'response_interrupted' }),
  ]
  for (const input of [logs, [...logs].reverse()])
    expect(voiceSpeedStats(input).missingReasons).toEqual({ empty_audio_response: 1 })
})
