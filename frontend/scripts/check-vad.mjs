import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'

const root = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const { MicVAD } = require('@ricky0123/vad-web')
let released = 0
// Exercise the real destroy implementation with an uninitialized audio graph.
// Only the model is stubbed; this reproduces StrictMode's canceled setup.
const inactive = new MicVAD(
  {},
  {},
  {
    release: async () => {
      released++
    },
  },
  512,
)
await inactive.destroy()
assert.equal(released, 1, 'destroy before start must release the model without requiring a microphone')
const server = await createServer({
  root,
  configFile: path.join(root, 'vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false },
  logLevel: 'silent',
})
try {
  await server.listen()
  const address = server.httpServer.address()
  assert(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  for (const [name, mime] of [
    ['ort-wasm-simd-threaded.mjs', 'application/javascript'],
    ['ort-wasm-simd-threaded.wasm', 'application/wasm'],
    ['silero_vad_v5.onnx', 'application/octet-stream'],
    ['vad.worklet.bundle.min.js', 'application/javascript'],
  ]) {
    const expected = await readFile(path.join(root, 'public/vad', name))
    for (const query of ['', '?import']) {
      const response = await fetch(`${base}/vad/${name}${query}`)
      assert.equal(response.status, 200, `${name}${query}`)
      assert.equal(response.headers.get('content-type'), mime)
      const actual = Buffer.from(await response.arrayBuffer())
      assert(actual.equals(expected), `${name}${query} was transformed or corrupted`)
    }
    const head = await fetch(`${base}/vad/${name}?import`, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(Number(head.headers.get('content-length')), expected.length)
    assert.equal((await head.arrayBuffer()).byteLength, 0)
  }
  const missing = await fetch(`${base}/vad/missing.mjs?import`)
  assert.equal(missing.status, 404)
  console.log('VAD assets: raw modules, import requests, MIME types, binary contents and HEAD verified.')
} finally {
  await server.close()
}
