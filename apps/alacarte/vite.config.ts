import { defineConfig, type Plugin } from 'vite'
import solid from '@solidjs/vite-plugin'
import { createReadStream, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 素材の置き場。**mgo と同じ物を、同じ道 (/models/...) で読む** (packages/assets)。
 *
 * 本番は mgo の出力に /alacarte/ として同居するので、素材は根元の /models/... に既にある。
 * alacarte の出力に素材を写すと同じ 120MB を 2 回送ることになるので、publicDir は使わない
 * (使うと /alacarte/models/... に写される)。手元の vite だけ、根元の道で素材を配る口を足す
 */
const ASSETS = fileURLToPath(new URL('../../packages/assets', import.meta.url))
const ASSET_ROOTS = ['/models/', '/audio/', '/textures/', '/basis/', '/icons/', '/favicon.svg']
const TYPES: Record<string, string> = {
  '.glb': 'model/gltf-binary', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ktx2': 'image/ktx2', '.wasm': 'application/wasm', '.js': 'text/javascript',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
}

function serveSharedAssets(): Plugin {
  return {
    name: 'serve-shared-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0] ?? ''
        if (!ASSET_ROOTS.some((root) => path.startsWith(root))) return next()
        const file = normalize(join(ASSETS, decodeURIComponent(path)))
        if (!file.startsWith(ASSETS)) return next()
        try {
          if (!statSync(file).isFile()) return next()
        } catch {
          return next()
        }
        res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream')
        createReadStream(file).pipe(res)
      })
    },
  }
}

export default defineConfig({
  base: '/alacarte/',
  plugins: [solid(), serveSharedAssets()],
  publicDir: false,
  resolve: {
    // three/examples/jsm/* が three をもう一つ取り込むのを防ぐ (mgo と同じ)
    dedupe: ['three'],
  },
  server: {
    // mgo は 5174。並べて立てられるように別の番号
    port: 5175,
    strictPort: true,
    host: true,
  },
})
