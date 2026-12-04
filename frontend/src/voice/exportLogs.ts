import type { PhoneState } from './model'
import type { SpeechSettings } from './speech'
import { voiceDeliveryStats } from './voiceDelivery'
import { voiceSpeedStats } from './voiceSpeed'
import { parseCSV } from './importScenario'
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
  download(
    serializeVoiceLogs(state, speech, timings, speechLatency),
    'application/json',
    `smart-notifications-logs-${state.generation + 1}.json`,
  )
}

const semifinalLogKey = 'drivee.semifinal.log.v1'
const semifinalLogTestOnlyKey = `${semifinalLogKey}.test-only`
const csvHeader = 'ts,speaker,order_id,action,bid,text,real_ts'

export function auditSemifinalLog(csv: string) {
  if (csv.split(/\r?\n/, 1)[0] !== csvHeader) throw new Error('В log.csv неверные колонки.')
  const rows = parseCSV(csv)
  return {
    rows: rows.length,
    commands: rows.filter((row) => row.speaker === 'driver').length,
    replies: rows.filter((row) => row.speaker === 'assistant').length,
    missingRealTs: rows.filter((row) => !row.real_ts).length,
  }
}

function localTimestamp(milliseconds: number) {
  const date = new Date(milliseconds)
  const local = new Date(milliseconds - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 23).replace('T', ' ')
}

export function serializeSemifinalLog(
  state: Pick<PhoneState, 'scenario' | 'scenarioStartedAt' | 'contestSpeech'>,
  timeOrigin = performance.timeOrigin,
  timeScale = 1,
) {
  const { scenario, scenarioStartedAt: startedAt } = state
  if (!scenario || startedAt === undefined) return undefined
  const shiftStart = Date.parse(scenario.frames[0].timestamp.replace(' ', 'T') + 'Z')
  const events = state.contestSpeech ?? []
  const transcripts = new Map<string, string>()
  const finished = new Set<string>()
  const interrupted = new Set<string>()
  const driverOrders = new Map<string, string>()
  for (const { details: d } of events) {
    if (d?.event === 'driver_speech' && typeof d.item_id === 'string') {
      driverOrders.set(d.item_id, typeof d.order_id === 'string' ? d.order_id : '')
    }
    if (typeof d?.utterance_id !== 'string') continue
    if (d.event === 'speech_finished') finished.add(d.utterance_id)
    if (d.event === 'speech_interrupted') interrupted.add(d.utterance_id)
    if (d.event === 'speech_transcript' && typeof d.generated_text === 'string')
      transcripts.set(d.utterance_id, d.generated_text)
  }

  const rows = []
  const seen = new Set<string>()
  for (const { details: d, at } of events) {
    if (!d) continue
    const driver = d.event === 'driver_speech'
    if (!driver && !['recommend', 'announce', 'speech_started'].includes(String(d.event))) continue
    const moment = driver ? d.speech_end_perf_ms : d.playback_start_perf_ms
    const measured = typeof moment === 'number' && Number.isFinite(moment)
    const real = measured ? timeOrigin + moment : undefined
    const offset = real === undefined ? at : Math.floor(((real - startedAt) / 1000) * timeScale)
    if (offset < 0 || offset >= scenario.duration) continue
    const id = String(driver ? d.item_id : d.utterance_id)
    const key = `${driver ? 'driver' : 'assistant'}:${id}`
    if (seen.has(key)) continue
    seen.add(key)
    // An interrupted clip has no reliable full transcript of what reached the speaker.
    const text = driver
      ? d.transcript
      : finished.has(id) && !interrupted.has(id)
        ? (transcripts.get(id) ?? d.requested_text)
        : ''
    const reply = typeof d.item_id === 'string' && driverOrders.has(d.item_id)
    const orderId =
      reply && (d.event === 'speech_started' || d.purpose === 'requested_details')
        ? driverOrders.get(String(d.item_id))
        : d.order_id
    const action = driver
      ? 'command'
      : d.event === 'speech_started' || d.purpose === 'requested_details'
        ? 'info'
        : String(d.event)
    const bid = driver
      ? d.bid
      : action === 'info' && typeof text === 'string'
        ? text.match(/(?:предложи|ориентир встречной цены|ставка)\s+(\d+)\s*(?:₽|рубл)/i)?.[1]
        : undefined
    const ts = new Date(shiftStart + offset * 1000).toISOString().slice(0, 19).replace('T', ' ')
    rows.push({
      sortAt: real ?? startedAt + at * 1000,
      fields: [
        ts,
        driver ? 'driver' : 'assistant',
        orderId,
        action,
        bid,
        text,
        real === undefined ? '' : localTimestamp(real),
      ],
    })
  }
  const escape = (field: unknown) => `"${String(field ?? '').replaceAll('"', '""')}"`
  rows.sort((a, b) => a.sortAt - b.sortAt)
  return [csvHeader, ...rows.map(({ fields }) => fields.map(escape).join(','))].join('\r\n') + '\r\n'
}

export function saveSemifinalLog(csv: string, testOnly = false) {
  try {
    localStorage.setItem(semifinalLogKey, csv)
    localStorage.setItem(semifinalLogTestOnlyKey, String(testOnly))
  } catch {
    /* Storage is optional in private mode. */
  }
}

export function loadSemifinalLog() {
  try {
    return localStorage.getItem(semifinalLogKey)
  } catch {
    return null
  }
}

export function loadSemifinalLogTestOnly() {
  try {
    return localStorage.getItem(semifinalLogTestOnlyKey) === 'true'
  } catch {
    return false
  }
}

export function downloadSemifinalLog(csv: string, team: string, testOnly = false) {
  const safeTeam = team.trim().replace(/[\\/:*?"<>|]|\p{Cc}/gu, '_')
  const suffix = testOnly ? '_TEST_ONLY' : ''
  download(
    csv,
    'text/csv',
    safeTeam ? `${safeTeam}${suffix}_log.csv` : `${suffix ? 'TEST_ONLY_' : ''}log.csv`,
  )
}

function download(content: string, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
