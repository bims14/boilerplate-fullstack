import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useMicVAD } from '@ricky0123/vad-react'

// Real ONNX/WASM initialization and React StrictMode cleanup, without asking
// for a microphone or sending any recording to a provider.
function Probe() {
  const vad = useMicVAD({
    model: 'v5',
    startOnLoad: false,
    baseAssetPath: '/vad/',
    onnxWASMBasePath: '/vad/',
    ortConfig: (ort) => {
      ort.env.wasm.numThreads = 1
    },
  })
  return (
    <output data-testid="vad-status">
      {vad.errored ? `error: ${vad.errored}` : vad.loading ? 'loading' : 'ready'}
    </output>
  )
}
function Harness() {
  const [mounted, setMounted] = useState(true)
  return (
    <>
      <h1>Local VAD lifecycle check</h1>
      <button onClick={() => setMounted((value) => !value)}>{mounted ? 'Unmount VAD' : 'Mount VAD'}</button>
      {mounted ? <Probe /> : <output data-testid="vad-status">unmounted</output>}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
)
