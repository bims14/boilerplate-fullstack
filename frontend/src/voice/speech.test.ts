import { afterEach, expect, it } from 'vitest'
import { loadSpeechSettings, speechDefaults } from './speech'
afterEach(() => localStorage.clear())
it('defaults to Yandex and migrates legacy settings while preserving preferences', () => {
  expect(loadSpeechSettings().engine).toBe('yandex')
  localStorage.setItem('drivee.speech.v1', JSON.stringify({ engine: 'routerai', enabled: true, rate: 1.5 }))
  expect(loadSpeechSettings()).toMatchObject({ engine: 'yandex', engineVersion: 1, enabled: true, rate: 1.5 })
})
it('preserves a subsequent explicit RouterAI selection', () => {
  localStorage.setItem('drivee.speech.v1', JSON.stringify({ ...speechDefaults, engine: 'routerai' }))
  expect(loadSpeechSettings().engine).toBe('routerai')
})
it('uses Whisper on first launch', () => {
  expect(loadSpeechSettings().sttModel).toBe('openai/whisper-large-v3-turbo')
})
it('migrates the former saved Mini default without resetting other settings', () => {
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      sttModel: 'openai/gpt-4o-mini-transcribe',
      sttModelVersion: 1,
      enabled: true,
      rate: 1.5,
    }),
  )
  const settings = loadSpeechSettings()
  expect(settings.sttModel).toBe('openai/whisper-large-v3-turbo')
  expect(settings.sttModelVersion).toBe(2)
  expect(settings.enabled).toBe(true)
  expect(settings.rate).toBe(1.5)
})
it.each(['openai/whisper-large-v3-turbo', 'openai/gpt-4o-mini-transcribe'])(
  'preserves a subsequent explicit choice of %s',
  (model) => {
    localStorage.setItem('drivee.speech.v1', JSON.stringify({ ...speechDefaults, sttModel: model }))
    expect(loadSpeechSettings().sttModel).toBe(model)
  },
)
