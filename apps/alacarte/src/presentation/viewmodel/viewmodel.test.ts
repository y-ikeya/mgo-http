import { describe, expect, test } from 'bun:test'
import { directionOf, lightingFrom, lightingQuery, presetLighting, presetOf } from './lighting'
import { readFileSync } from 'node:fs'
import { NEW_BODY, change, GAITS, HELDS, STANCES } from '../../domain/player/body'
import { poseOf, throwOf } from './pose'
import { boneLabel, bonesOf, previewOf, rulerOf, rulerShown, SKINS } from './preview'

/** 素材の体が持っている型の名前 (glb の中の animations) */
function clipsIn(skin: string): Set<string> {
  const bytes = readFileSync(new URL(`../../../../../packages/assets/models/${skin}.glb`, import.meta.url))
  const length = bytes.readUInt32LE(12)
  const json = JSON.parse(bytes.subarray(20, 20 + length).toString('utf8')) as { animations: { name: string }[] }
  return new Set(json.animations.map((a) => a.name))
}

describe('状態 → 流す型', () => {
  test('立って走る M4 は、銃を持った走りを全身に', () => {
    expect(poseOf(change(NEW_BODY, { gait: 'run' }))).toEqual({ clip: 'relaxed_run', missing: false, paused: false, once: false, hold: 'standHold', holdMissing: false })
  })

  test('素手で伏せて止まると、這う型の 1 コマ目で止める', () => {
    const pose = poseOf(change(NEW_BODY, { stance: 'prone', held: 'none' }))
    expect(pose.paused).toBe(true)
    expect(pose.hold).toBeNull()
  })

  test('素手なら銃を持たない', () => {
    expect(poseOf(change(NEW_BODY, { held: 'none' })).hold).toBeNull()
  })

  test('流す型はどの体の素材にもある (名前の打ち間違いが無い)', () => {
    for (const skin of SKINS.map((s) => s.id)) {
      const clips = clipsIn(skin)
      for (const held of HELDS) for (const stance of STANCES) for (const gait of GAITS) {
        for (const aiming of [false, true]) {
        const pose = poseOf({ held, stance, gait, aiming })
        expect(clips.has(pose.clip)).toBe(true)
        }
      }
    }
  })
})

describe('目盛り', () => {
  test('10cm ごとに 2m まで、50cm ごとに数字', () => {
    const ruler = rulerOf(NEW_BODY)
    expect(ruler.ticks).toHaveLength(21)
    expect(ruler.ticks.filter((t) => t.label).map((t) => t.label)).toEqual(['0.0m', '0.5m', '1.0m', '1.5m', '2.0m'])
  })

  test('目盛りは正投影の時だけ', () => {
    expect(rulerShown('perspective')).toBe(false)
    expect(rulerShown('front')).toBe(true)
    expect(rulerShown('right')).toBe(true)
    expect(rulerShown('back')).toBe(true)
    expect(rulerShown('top')).toBe(false)
    expect(rulerShown('bottom')).toBe(false)
  })

  test('頭の線は今の姿勢の判定の高さ', () => {
    expect(rulerOf(NEW_BODY).head.height).toBe(1.47)
    expect(rulerOf(change(NEW_BODY, { stance: 'crouch' })).head.label).toBe('頭 0.94m (判定)')
  })
})

describe('骨', () => {
  test('骨を出している間は体を薄く', () => {
    expect(bonesOf('none').bodyOpacity).toBe(1)
    expect(bonesOf('armature').bodyOpacity).toBeLessThan(1)
  })

  test('選んだ骨の札は Mixamo の頭を外して、床からの高さ', () => {
    expect(boneLabel('mixamorigHead', 1.4712)).toBe('Head · 1.47m')
    expect(boneLabel('mixamorig:LeftHand', 0.9)).toBe('LeftHand · 0.90m')
  })
})

describe('試写の画面', () => {
  test('伏せている時は走るを押せない', () => {
    const model = previewOf(change(NEW_BODY, { stance: 'prone' }))
    expect(model.gaits.find((g) => g.id === 'run')?.off).toBe(true)
    expect(model.gaits.find((g) => g.id === 'walk')?.off).toBe(false)
  })

  test('型が素材に無い状態は知らせる (Blender で作ってもらう)', () => {
    expect(previewOf(NEW_BODY).missing).toBeNull()
    const aimWalk = previewOf(change(NEW_BODY, { aiming: true, gait: 'walk' }))
    expect(aimWalk.missing).toBe('「M4 · 構える · 立つ · 歩く」の型が glb にありません。Blender で作ってください (今は rifle_aim を代わりに流しています)')
    expect(aimWalk.verdict).toBe('M4 · 構える · 立つ · 歩く → rifle_aim (代わり)')
  })

  test('素手では構えも撃つも押せない', () => {
    const unarmed = previewOf(change(NEW_BODY, { held: 'none' }))
    expect(unarmed.aims.find((c) => c.id)?.off).toBe(true)
    expect(unarmed.fire).toEqual({ kind: 'shoot', label: '撃つ', off: true })
  })

  test('判断の一行', () => {
    expect(previewOf(change(NEW_BODY, { gait: 'run' })).verdict).toBe('M4 · 立つ · 走る → relaxed_run')
  })
})

describe('明かり', () => {
  test('向きは体の正面が 0°、右回り。真上は高さ 90°', () => {
    const front = directionOf({ azimuth: 0, elevation: 0 })
    expect(front.z).toBeCloseTo(1)
    expect(directionOf({ azimuth: 90, elevation: 0 }).x).toBeCloseTo(1)
    expect(directionOf({ azimuth: 0, elevation: 90 }).y).toBeCloseTo(1)
  })

  test('URL に組の名前か明かり丸ごとを書いて、読み戻せる', () => {
    const mgo = presetLighting('mgo')
    expect(lightingQuery(mgo)).toBe('mgo')
    expect(lightingFrom(new URLSearchParams({ light: 'mgo' }))).toEqual(mgo)
    const tuned = { ...mgo, exposure: 1.5 }
    expect(presetOf(tuned)).toBeNull()
    expect(lightingFrom(new URLSearchParams({ light: lightingQuery(tuned) }))).toEqual(tuned)
    expect(lightingFrom(new URLSearchParams({ light: '{壊れた' }))).toEqual(presetLighting('preview'))
  })
})

describe('ローリング・手榴弾', () => {
  test('ローリングは転がる型を繰り返す。伏せては転がれない', () => {
    const rolling = change(NEW_BODY, { gait: 'roll' })
    expect(poseOf(rolling)).toMatchObject({ clip: 'roll', once: false, missing: false })
    expect(change(rolling, { stance: 'prone' }).gait).toBe('walk')
  })

  test('手榴弾は構える (振りかぶって止まる) → 投擲。振りかぶっていないと投げられない', () => {
    const grenade = change(NEW_BODY, { held: 'grenade' })
    expect(throwOf(grenade)).toBeNull()
    expect(previewOf(grenade).fire).toEqual({ kind: 'throw', label: '投擲', off: true })
    const windup = change(grenade, { aiming: true })
    expect(poseOf(windup)).toMatchObject({ clip: 'throw_windup', once: true })
    expect(throwOf(windup)).toEqual({ clip: 'throw_release' })
    expect(throwOf(change(windup, { stance: 'prone' }))).toEqual({ clip: 'prone_throw_release' })
  })

  test('手榴弾の持ち方は holds に無いと知らせる', () => {
    expect(previewOf(change(NEW_BODY, { held: 'grenade' })).missing).toContain('手榴弾の持ち方が holds にありません')
  })
})
