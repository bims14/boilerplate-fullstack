import type { PhoneState } from './model'
import type { SpeechSettings } from './speech'
export function serializeVoiceLogs(
  state: PhoneState,
  speech: SpeechSettings,
  timings: number[],
  speechLatency: number | null,
) {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      generation: state.generation,
      modelTimeSeconds: state.time,
      settings: state.settings,
      speechSettings: speech,
      metrics: { commandCommitMs: timings, speechStartMs: speechLatency },
      logLimit: 5000,
      logs: [...state.logs].reverse(),
      orders: state.orders,
    },
    null,
    2,
  )
}
export function downloadVoiceLogs(
  state: PhoneState,
  speech: SpeechSettings,
  timings: number[],
  speechLatency: number | null,
) {
  const url = URL.createObjectURL(
    new Blob([serializeVoiceLogs(state, speech, timings, speechLatency)], {
      type: 'application/json;charset=utf-8',
    }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = `smart-notifications-logs-${state.generation + 1}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
