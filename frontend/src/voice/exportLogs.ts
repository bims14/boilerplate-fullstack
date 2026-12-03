import type { PhoneState } from './model'
import type { SpeechSettings } from './speech'
import { voiceDeliveryStats } from './voiceDelivery'
import { voiceSpeedStats } from './voiceSpeed'
export function serializeVoiceLogs(
  state: PhoneState,
  speech: SpeechSettings,
  timings: number[],
  speechLatency: number | null,
) {
  return JSON.stringify(
    {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      generation: state.generation,
      modelTimeSeconds: state.time,
      settings: state.settings,
      speechSettings: speech,
      metrics: {
        commandCommitMs: timings,
        speechStartMs: speechLatency,
        real_ts: voiceSpeedStats(state.logs),
        speech: voiceDeliveryStats(state.logs),
      },
      scenario: state.scenario
        ? { name: state.scenario.name, shift_id: state.scenario.shiftId, driver_id: state.scenario.driverId }
        : null,
      events: [...state.logs]
        .reverse()
        .filter(
          (l) =>
            l.details?.event || l.details?.real_ts_missing_reason || typeof l.details?.real_ts === 'number',
        )
        .map((l) => ({ model_ts: l.at, log_id: l.id, ...l.details })),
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
