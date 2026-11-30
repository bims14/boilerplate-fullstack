import { expect, it } from 'vitest'
import { encodeVoiceWAV, voiceAudioStats } from './audio'
it('encodes an actual mono PCM16 16 kHz WAV with exact lengths and clipped samples', async () => {
  const samples = new Float32Array(16000)
  samples.set([-2, 2, NaN, 0.5])
  const blob = encodeVoiceWAV(samples)
  const buffer = await new Promise<ArrayBuffer>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.readAsArrayBuffer(blob)
  })
  const view = new DataView(buffer)
  expect(blob.type).toBe('audio/wav')
  expect(new TextDecoder().decode(buffer.slice(0, 4))).toBe('RIFF')
  expect(buffer.byteLength).toBe(32044)
  expect(view.getUint32(4, true)).toBe(32036)
  expect(view.getUint32(24, true)).toBe(16000)
  expect(view.getUint16(22, true)).toBe(1)
  expect(view.getUint16(34, true)).toBe(16)
  expect(view.getUint32(40, true)).toBe(32000)
  expect([44, 46, 48, 50].map((at) => view.getInt16(at, true))).toEqual([-32768, 32767, 0, 16384])
})
it('rejects tiny and overlong recordings', () => {
  expect(() => encodeVoiceWAV(new Float32Array(3999))).toThrow()
  expect(() => encodeVoiceWAV(new Float32Array(62 * 16000 + 1))).toThrow()
})
it('reports duration and signal level without retaining samples', () => {
  expect(voiceAudioStats(new Float32Array(16000).fill(0.5))).toEqual({
    audio_ms: 1000,
    audio_sample_rate: 16000,
    audio_rms_dbfs: -6,
    audio_peak: 0.5,
    audio_clipping_ratio: 0,
  })
  expect(voiceAudioStats(new Float32Array([1, -1, 0, NaN]))).toMatchObject({
    audio_peak: 1,
    audio_clipping_ratio: 0.5,
  })
  expect(voiceAudioStats(new Float32Array(16000))).toMatchObject({ audio_rms_dbfs: -120, audio_peak: 0 })
})
