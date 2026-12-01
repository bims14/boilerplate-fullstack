/// <reference types="vitest/config" />
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    {
      name: 'local-vad-assets',
      configureServer(server) {
        const assets: Record<string, string> = {
          'ort-wasm-simd-threaded.mjs': 'application/javascript',
          'ort-wasm-simd-threaded.wasm': 'application/wasm',
          'silero_vad_v5.onnx': 'application/octet-stream',
          'vad.worklet.bundle.min.js': 'application/javascript',
        }
        // ONNX dynamically imports its loader. Vite adds ?import and refuses
        // to transform public JS, so serve these exact files before transforms.
        server.middlewares.use((req, res, next) => {
          const pathname = req.url?.split('?')[0] ?? ''
          if (!pathname.startsWith('/vad/')) return next()
          const name = pathname.slice('/vad/'.length)
          if (!Object.hasOwn(assets, name) || !['GET', 'HEAD'].includes(req.method ?? '')) {
            res.statusCode = 404
            res.end()
            return
          }
          void readFile(path.join(server.config.publicDir, 'vad', name))
            .then((contents) => {
              res.setHeader('Content-Type', assets[name])
              res.setHeader('Content-Length', contents.length)
              res.setHeader('Cache-Control', 'no-cache')
              res.setHeader('X-Content-Type-Options', 'nosniff')
              res.end(req.method === 'HEAD' ? undefined : contents)
            })
            .catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') return next(error)
              res.statusCode = 404
              res.end('VAD assets missing. Run npm run prepare:vad.')
            })
        })
      },
    },
    react(),
  ],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: process.env.SANDBOX_API_URL || 'http://127.0.0.1:18080', changeOrigin: false, ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
})
