/**
 * 置き場の決まりを試験で守る。**破ったら試験で止まる** (約束事だけにしない)。
 *
 * 1. 層の向き: domain は domain しか読まない。application は domain だけ。viewmodel は scene・screens を読まない (application の答えは読む)。
 *    scene は screens を読まない。screens → application → domain
 * 2. 棚の扉: index.ts を置いた棚は、棚の外から中のファイルを名指しさせない (扉の index だけ)
 * 3. 体・Player・物の実体は domain の外で作れない (# の欄を持つので、ただのオブジェクトはならない)
 */
import { describe, expect, test } from 'bun:test'
import { firstLoadout } from './application/loadout'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { Body, Player } from './domain/player'
import { ItemInstance } from './domain/item'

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

  test('棚の扉: 棚の外からは index だけを読む', () => {
    const wrong: string[] = []
    for (const file of filesIn(SRC)) {
      for (const target of importsOf(file)) {
        const shelf = shelves.find((s) => target.startsWith(s + '/'))
        if (!shelf || file.startsWith(shelf + '/')) continue
        // 棚そのもの (= index) を読むのはよい
        if (target === shelf || target === join(shelf, 'index')) continue
        wrong.push(`${rel(file)} → ${rel(target)}`)
      }
    }
    expect(wrong).toEqual([])
  })

  test('試験が見ている棚と層がある (検査が空回りしていない)', () => {
    expect(shelves.map(rel).sort()).toEqual(['domain/item', 'domain/player'])
    for (const layer of Object.keys(MAY_READ)) expect(files.some((f) => layerOf(f) === layer)).toBe(true)
    expect(existsSync(join(SRC, 'domain/player/rules.ts'))).toBe(true)
  })

  test('体・Player・物の実体は domain の外で作れない', () => {
    const body = Body.spawn('gun')
    // @ts-expect-error — ただのオブジェクトは Body にならない (# の欄が無い)。型が通ったらこの行で止まる
    const fakeBody: Body = { ...body }
    expect(fakeBody instanceof Body).toBe(false)
    const player = Player.spawn(firstLoadout())
    // @ts-expect-error — ただのオブジェクトは Player にならない
    const fakePlayer: Player = { ...player }
    expect(fakePlayer instanceof Player).toBe(false)
    const item = ItemInstance.spawn('m4')
    // @ts-expect-error — ただのオブジェクトは ItemInstance にならない
    const fakeItem: ItemInstance = { ...item }
    expect(fakeItem instanceof ItemInstance).toBe(false)
    // @ts-expect-error — constructor は内側だけ (呼ばない。型で止まることだけを見る)
    const make = () => new Body({})
    // @ts-expect-error — 同上
    const makePlayer = () => new Player()
    // @ts-expect-error — 同上
    const makeItem = () => new ItemInstance()
    expect([typeof make, typeof makePlayer, typeof makeItem]).toEqual(['function', 'function', 'function'])
  })
})
