import { afterEach, expect, it } from 'vitest'
import { loadSpeechSettings, speechDefaults } from './speech'
afterEach(() => localStorage.clear())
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
