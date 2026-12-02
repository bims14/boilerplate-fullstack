export interface SpeechEndpoint {
  id: number
  endedAt: number
  valid: boolean
}

// Every utterance has its own monotonic timestamp. No provider buffer offset
// or session epoch is reused between commands.
export class LocalSpeechClock {
  private sequence = 0
  private claimed = 0
  private current?: SpeechEndpoint
  private positiveAt = 0
  private active = false
  constructor(private now: () => number = () => performance.now()) {}

  frame(probability: number) {
    if (probability < 0.45) return
    this.positiveAt = this.now()
    if (this.active && this.current) this.current.endedAt = this.positiveAt
  }
  start() {
    this.active = true
    this.current = { id: ++this.sequence, endedAt: this.positiveAt, valid: false }
  }
  confirm() {
    if (this.current) this.current.valid = true
  }
  misfire() {
    if (this.current) this.current.valid = false
    this.active = false
  }
  end() {
    this.active = false
  }
  claim() {
    if (!this.current || this.current.id <= this.claimed) return undefined
    this.claimed = this.current.id
    return this.current
  }
}

export async function startLocalSpeechClock(context: AudioContext, stream: MediaStream) {
  const { MicVAD } = await import('@ricky0123/vad-web')
  const clock = new LocalSpeechClock()
  const vad = await MicVAD.new({
    audioContext: context,
    startOnLoad: false,
    model: 'v5',
    baseAssetPath: '/vad/',
    onnxWASMBasePath: '/vad/',
    ortConfig: (ort) => {
      ort.env.wasm.numThreads = 1
    },
    positiveSpeechThreshold: 0.8,
    negativeSpeechThreshold: 0.45,
    redemptionMs: 700,
    minSpeechMs: 160,
    preSpeechPadMs: 0,
    submitUserSpeechOnPause: false,
    getStream: async () => stream,
    pauseStream: async () => {},
    resumeStream: async () => stream,
    onFrameProcessed: (probabilities) => clock.frame(probabilities.isSpeech),
    onSpeechStart: () => clock.start(),
    onSpeechRealStart: () => clock.confirm(),
    onVADMisfire: () => clock.misfire(),
    onSpeechEnd: (samples) => {
      clock.end()
      samples.fill(0)
    },
  })
  try {
    await vad.start()
  } catch (error) {
    await vad.destroy()
    throw error
  }
  return { claim: () => clock.claim(), destroy: () => vad.destroy() }
}
