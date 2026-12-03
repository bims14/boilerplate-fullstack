import type { PhoneLog } from './model'

export function voiceSpeedStats(logs: PhoneLog[]) {
  const samples = new Map<string, number>(),
    expected = new Set<string>(),
    reasons = new Map<string, string>()
  for (const log of [...logs].sort((a, b) => a.id - b.id)) {
    const d = log.details
    if (log.kind !== 'diagnostic' || d?.provider !== 'yandex') continue
    const key = typeof d.item_id === 'string' ? `${d.session_id ?? ''}:${d.item_id}` : undefined
    if (key && d.measurement_version === 2 && d.expects_response === true) expected.add(key)
    if (
      key &&
      d.measurement_version === 2 &&
      typeof d.real_ts_missing_reason === 'string' &&
      !reasons.has(key)
    )
      reasons.set(key, d.real_ts_missing_reason)
    if (
      key &&
      d.measurement_version === 2 &&
      d.measurement_source === 'local_silero_to_browser_output' &&
      !samples.has(key) &&
      typeof d.real_ts === 'number' &&
      Number.isFinite(d.real_ts) &&
      d.real_ts >= 0
    )
      samples.set(key, d.real_ts * 1000)
  }
  const values = [...samples.values()],
    sorted = [...values].sort((a, b) => a - b),
    n = sorted.length
  const median = n ? (n % 2 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2) : undefined
  const missing = [...expected].filter((key) => !samples.has(key))
  const missingReasons: Record<string, number> = {}
  for (const key of missing) {
    const reason = reasons.get(key) ?? 'waiting_for_output'
    missingReasons[reason] = (missingReasons[reason] ?? 0) + 1
  }
  return {
    last: values.at(-1),
    median,
    count: n,
    unmeasured: missing.length,
    missingReasons,
  }
}
