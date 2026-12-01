// Silero's onSpeechEnd supplies mono Float32 samples resampled to 16 kHz.
export function voiceAudioStats(samples: Float32Array) {
  let energy = 0,
    peak = 0,
    clipped = 0
  for (const sample of samples) {
    const value = Number.isFinite(sample) ? sample : 0
    energy += value * value
    peak = Math.max(peak, Math.abs(value))
    if (Math.abs(value) >= 0.999) clipped++
  }
  const rms = Math.sqrt(energy / Math.max(1, samples.length))
  return {
    audio_ms: Math.round(samples.length / 16),
    audio_sample_rate: 16000,
    audio_rms_dbfs: Math.round(20 * Math.log10(Math.max(rms, 0.000001)) * 10) / 10,
    audio_peak: Math.round(peak * 1000) / 1000,
    audio_clipping_ratio: Math.round((clipped / Math.max(1, samples.length)) * 10000) / 10000,
  }
}
export function encodeVoiceWAV(samples: Float32Array): Blob {
  if (samples.length < 4000 || samples.length > 62 * 16000)
    throw new Error('Команда должна длиться от 0,25 до 62 секунд')
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const text = (at: number, value: string) =>
    [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, buffer.byteLength - 8, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, i) => {
    const value = Number.isFinite(sample) ? Math.min(1, Math.max(-1, sample)) : 0
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  })
  return new Blob([buffer], { type: 'audio/wav' })
}
