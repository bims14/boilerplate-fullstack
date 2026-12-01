import { readFile, writeFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const file = path.join(path.dirname(require.resolve('@ricky0123/vad-web')), 'real-time-vad.js')
const source = await readFile(file, 'utf8')
const original = `            const { vadNode } = this.getAudioInstances();
            if (vadNode instanceof AudioWorkletNode) {`
const fixed = `            // startOnLoad:false may be disposed before microphone initialization.
            const vadNode = this._vadNode;
            if (typeof AudioWorkletNode !== "undefined" && vadNode instanceof AudioWorkletNode) {`

// vad-web 0.0.31 throws on destroy() before start(). In React StrictMode that
// turns the canceled setup into an error on the live hook. Patch only this
// known source shape, retaining normal worklet/model/context disposal.
if (source.includes(original)) {
  await writeFile(file, source.replace(original, fixed))
  // Vite otherwise keeps the old bundled dependency after this source fix.
  await rm(path.resolve(import.meta.dirname, '../node_modules/.vite'), { recursive: true, force: true })
  console.log('Applied VAD cleanup fix for inactive microphone.')
} else if (!source.includes(fixed)) {
  throw new Error('VAD cleanup source changed; review patch-vad.mjs for the installed version.')
}
