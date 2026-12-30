/**
 * 置き場の決まりを試験で守る。**破ったら試験で止まる** (約束事だけにしない)。
 *
 * 1. 層の向き: domain は domain しか読まない。application は domain だけ。viewmodel は scene・screens を読まない (application の答えは読む)。
 *    scene は screens を読まない。screens → application → domain
 * 2. ゲートウェイ: index.ts を置いたディレクトリは、ディレクトリの外から中のファイルを名指しさせない (ゲートウェイの index だけ)
 * 3. 集約の中身 (体・物の実体) はゲートウェイから出さない。domain の外は Player だけを読む
 */
import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import * as itemGateway from './domain/item'
import * as playerGateway from './domain/player'

const SRC = import.meta.dir

function filesIn(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesIn(path) : /\.tsx?$/.test(name) ? [path] : []
  })
}

/** ファイルが読んでいる src の中のファイル (相対の import だけ。three などは見ない) */
function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  const specs = [...text.matchAll(/(?:import|export)[^'"]*?from\s+['"](\.[^'"]+)['"]/g)].map((m) => m[1]!)
  return specs.map((spec) => resolve(dirname(file), spec))
}

const rel = (path: string) => relative(SRC, path)
/** 層の名前。domain / application / viewmodel / scene / screens */
const layerOf = (path: string) => {
  const [top, sub] = rel(path).split('/')
  return top === 'presentation' ? (sub ?? '') : (top ?? '')
}

/** 層ごとに読んでよい層 (自分の層は常に読める) */
const MAY_READ: Record<string, readonly string[]> = {
  domain: [],
  application: ['domain'],
  // viewmodel は application の答え (記録) を文にする
  viewmodel: ['domain', 'application'],
  scene: ['domain', 'viewmodel'],
  screens: ['domain', 'application', 'viewmodel', 'scene'],
}

const files = filesIn(SRC).filter((f) => !f.endsWith('.test.ts'))
const shelves = filesIn(SRC)
  .filter((f) => f.endsWith('/index.ts'))
  .map(dirname)

describe('置き場の決まり', () => {
  test('層の向き', () => {
    const wrong: string[] = []
    for (const file of files) {
      const from = layerOf(file)
      if (!(from in MAY_READ)) continue
      for (const target of importsOf(file)) {
        const to = layerOf(target)
        if (to !== from && to in MAY_READ && !MAY_READ[from]!.includes(to)) wrong.push(`${rel(file)} → ${rel(target)}`)
      }
    }
    expect(wrong).toEqual([])
  })

  test('ゲートウェイ: ディレクトリの外からは index だけを読む', () => {
    const wrong: string[] = []
    for (const file of filesIn(SRC)) {
      for (const target of importsOf(file)) {
        const shelf = shelves.find((s) => target.startsWith(s + '/'))
        if (!shelf || file.startsWith(shelf + '/')) continue
        // ディレクトリそのもの (= index) を読むのはよい
        if (target === shelf || target === join(shelf, 'index')) continue
        wrong.push(`${rel(file)} → ${rel(target)}`)
      }
    }
    expect(wrong).toEqual([])
  })

  test('試験が見ているディレクトリと層がある (検査が空回りしていない)', () => {
    expect(shelves.map(rel).sort()).toEqual(['domain/item', 'domain/player'])
    for (const layer of Object.keys(MAY_READ)) expect(files.some((f) => layerOf(f) === layer)).toBe(true)
    expect(existsSync(join(SRC, 'domain/player/rules.ts'))).toBe(true)
  })

  test('集約の中身 (体・物の実体) はゲートウェイから出さない。domain の外は Player だけを読む', () => {
    // 作れないこと (# の欄・内側だけの constructor) はディレクトリの中の試験 (body.test.ts・player.test.ts) が見る
    expect(Object.keys(playerGateway)).not.toContain('Body')
    expect(Object.keys(playerGateway)).not.toContain('ItemInstance')
    expect(Object.keys(itemGateway)).not.toContain('ItemInstance')
    expect(Object.keys(playerGateway)).toContain('Player')
  })
})
