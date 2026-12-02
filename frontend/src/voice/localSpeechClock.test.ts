import { expect, it } from 'vitest'
import { LocalSpeechClock } from './localSpeechClock'

it('tracks each utterance in the local clock without accumulating pauses between commands', () => {
  let time = 1000
  const clock = new LocalSpeechClock(() => time)
  clock.frame(0.9)
  clock.start()
  clock.confirm()
  const first = clock.claim()!
  time = 1600
  clock.frame(0.9)
  time = 2300
  clock.frame(0.05)
  clock.end()
  expect(first.endedAt).toBe(1600)
  expect(first.valid).toBe(true)
  expect(clock.claim()).toBeUndefined()
  // A 60-second pause must not be added to the next command's latency.
  time = 62000
  clock.frame(0.9)
  clock.start()
  clock.confirm()
  const second = clock.claim()!
  time = 62800
  clock.frame(0.9)
  time = 63500
  clock.frame(0.05)
  clock.end()
  expect(second.endedAt).toBe(62800)
  expect(63800 - second.endedAt).toBe(1000)
  expect(first.endedAt).toBe(1600)
})
it('does not measure a short VAD misfire as a valid utterance', () => {
  const clock = new LocalSpeechClock(() => 1000)
  clock.frame(0.9)
  clock.start()
  clock.misfire()
  expect(clock.claim()?.valid).toBe(false)
})
