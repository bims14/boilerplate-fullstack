import { mkdir, readdir, copyFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
const require = createRequire(import.meta.url)
const target = path.resolve(import.meta.dirname, '../public/vad')
await mkdir(target, { recursive: true })
const vadDir = path.dirname(require.resolve('@ricky0123/vad-web'))
const ortDir = path.dirname(require.resolve('onnxruntime-web/wasm'))
for (const name of ['silero_vad_v5.onnx', 'vad.worklet.bundle.min.js']) {
  await copyFile(path.join(vadDir, name), path.join(target, name))
}
for (const name of await readdir(ortDir)) {
  if (/^ort-wasm-simd-threaded\.(wasm|mjs)$/.test(name))
    await copyFile(path.join(ortDir, name), path.join(target, name))
}
