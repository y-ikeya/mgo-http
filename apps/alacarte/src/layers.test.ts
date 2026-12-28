import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

/**
 * 層の順序 (設計ドキュメントの「ミニゲーム」)。**各層が import してよい相手を 1 つの表で。**
 *
 *     domain                  規則。何も読まない (three も DOM も)
 *     presentation/viewmodel  見た目の判断。domain だけ (three も DOM も読まない)
 *     presentation/scene      three で描く。viewmodel と domain
 *     presentation/screens    画面。scene・viewmodel・domain
 *
 * 外の物 (three・solid) は下の EXTERNAL で縛る。mgo の layers.test.ts と同じ考え方の、小さい版
 */
const SRC = dirname(new URL(import.meta.url).pathname)

const LAYERS: Record<string, readonly string[]> = {
  domain: [],
  'presentation/viewmodel': ['domain'],
  'presentation/scene': ['domain', 'presentation/viewmodel'],
  'presentation/screens': ['domain', 'presentation/viewmodel', 'presentation/scene'],
}

/** 外の部品を読んでよい層。書いていない層は外の部品を読めない (node: と bun: の試験の道具は除く) */
const EXTERNAL: Record<string, RegExp> = {
  'presentation/scene': /^three(\/|$)/,
  'presentation/screens': /^(solid-js|@solidjs\/)/,
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return /\.tsx?$/.test(name) && !name.endsWith('.test.ts') ? [path] : []
  })
}

function layerOf(path: string): string | undefined {
  const rel = relative(SRC, path)
  return Object.keys(LAYERS).find((layer) => rel === layer || rel.startsWith(`${layer}/`))
}

describe('層の順序', () => {
  for (const layer of Object.keys(LAYERS)) {
    test(`${layer} が読んでよいのは ${LAYERS[layer]!.join(' / ') || '(何も無い)'}`, () => {
      const broken: string[] = []
      for (const file of files(join(SRC, layer))) {
        const source = readFileSync(file, 'utf8')
        for (const [, spec] of source.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g)) {
          if (!spec) continue
          if (spec.startsWith('.')) {
            if (spec.endsWith('.css')) continue
            const target = layerOf(resolve(dirname(file), spec))
            if (target && target !== layer && !LAYERS[layer]!.includes(target)) broken.push(`${relative(SRC, file)} → ${spec}`)
          } else if (!/^(node|bun):/.test(spec) && !EXTERNAL[layer]?.test(spec)) {
            broken.push(`${relative(SRC, file)} → ${spec}`)
          }
        }
      }
      expect(broken).toEqual([])
    })
  }
})
