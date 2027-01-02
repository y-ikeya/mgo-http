import { describe, expect, test } from 'bun:test'
import { firstLoadout } from '../../application/loadout'
import { directionOf, lightingFrom, lightingQuery, presetLighting, presetOf } from './lighting'
import { readFileSync } from 'node:fs'
import { Player, GAITS, STANCES } from '../../domain/player'
import { HELDS } from '../../domain/weapon'
import { poseOf } from './pose'
import { logged, logLineOf, stateLineOf } from './log'
import { handle, start } from '../../application/control'
import type { Outcome } from '../../domain/player'

const done = (o: Outcome): Player => {
  if (!o.ok) throw new Error(o.rules.join(', '))
  return o.player
}
import { boneLabel, bonesOf, previewOf, rulerOf, rulerShown, SKINS } from './preview'

/** 素材の体が持っている型の名前 (glb の中の animations) */
function clipsIn(skin: string): Set<string> {
  // 試写が読むのは alacarte の写し (その場の型、tools/in_place.ts)
  const bytes = readFileSync(new URL(`../../../public/models/${skin}.glb`, import.meta.url))
  const length = bytes.readUInt32LE(12)
  const json = JSON.parse(bytes.subarray(20, 20 + length).toString('utf8')) as { animations: { name: string }[] }
  return new Set(json.animations.map((a) => a.name))
}

describe('状態 → 流す型', () => {
  test('立って走る M4 は、銃を持った走りを全身に', () => {
    expect(poseOf(Player.spawn(firstLoadout()).change({ gait: 'run' }).player)).toEqual({ clip: 'relaxed_run', missing: false, paused: null, onLedge: false, once: false, act: null, length: null, segment: null, startAt: null, hold: 'standHold', grenade: false })
  })

  test('素手で伏せて止まると、這う型の 1 コマ目で止める', () => {
    const pose = poseOf(Player.spawn(firstLoadout()).change({ stance: 'prone', held: 'none' }).player.finish())
    expect(pose.paused).toBe('start')
    expect(pose.hold).toBeNull()
  })

  test('素手なら銃を持たない', () => {
    expect(poseOf(Player.spawn(firstLoadout()).change({ held: 'none' }).player).hold).toBeNull()
  })

  test('流す型はどの体の素材にもある (名前の打ち間違いが無い)', () => {
    for (const skin of SKINS.map((s) => s.id)) {
      const clips = clipsIn(skin)
      const has = (b: Player) => expect([skin, poseOf(b).clip, clips.has(poseOf(b).clip)]).toEqual([skin, poseOf(b).clip, true])
      const then = (b: Player, o: Outcome) => (o.ok ? o.player : b)
      for (const held of HELDS) for (const stance of STANCES) for (const gait of GAITS) {
        for (const aiming of [false, true]) {
          const player = Player.spawn(firstLoadout()).change({ held, stance, gait, aiming }).player
          has(player)
          // 最中の動作 (転がる・投げる・跳び越える) と、吹き飛ぶ・死ぬ
          for (const o of [player.roll(player.stance), player.use(), player.vault(false, player.stance), player.vault(true, player.stance), player.blast(), player.die(), player.sedate(100)]) has(then(player, o))
          // ぶら下がって待つ・横へ・登る・手を離す
          const grabbing = then(player, player.change({ aiming: false }).player.hang())
          has(grabbing)
          const hanging = grabbing.finish()
          for (const b of [hanging, hanging.change({ gait: 'walk' }).player, then(hanging, hanging.climb()), then(hanging, hanging.drop())]) has(b)
          // 倒れて構える・起き上がる・倒れたまま死ぬ
          const downed = then(player, player.blast())
          for (const b of [downed.change({ aiming: true }).player, then(downed, downed.standUp()), then(downed, downed.die())]) has(b)
        }
      }
    }
  })
})

describe('目盛り', () => {
  test('10cm ごとに 2m まで、50cm ごとに数字', () => {
    const ruler = rulerOf(Player.spawn(firstLoadout()))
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
    expect(rulerOf(Player.spawn(firstLoadout())).head.height).toBe(1.47)
    expect(rulerOf(Player.spawn(firstLoadout()).change({ stance: 'crouch' }).player).head.label).toBe('頭 0.94m (判定)')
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
    const model = previewOf(Player.spawn(firstLoadout()).change({ stance: 'prone' }).player.finish())
    expect(model.gaits.find((g) => g.id === 'run')?.off).toBe(true)
    expect(model.gaits.find((g) => g.id === 'walk')?.off).toBe(false)
  })

  test('型が素材に無い状態は知らせる (Blender で作ってもらう)', () => {
    expect(previewOf(Player.spawn(firstLoadout())).missing).toBeNull()
    // 構えて這う型は無い (構えて歩く・走るは混ぜた型がある)
    const aimCrawl = previewOf(Player.spawn(firstLoadout()).change({ stance: 'prone' }).player.finish().change({ aiming: true, gait: 'walk' }).player)
    expect(aimCrawl.missing).toBe('「M4 · 構える · 伏せる · 歩く」の型が glb にありません。Blender で作ってください (今は rifle_prone_aim を代わりに流しています)')
    expect(aimCrawl.verdict).toBe('M4 · 構える · 伏せる · 歩く → rifle_prone_aim (代わり)')
    expect(previewOf(Player.spawn(firstLoadout()).change({ aiming: true, gait: 'walk' }).player).missing).toBeNull()
  })

  test('素手では構えも撃つも押せない', () => {
    const unarmed = previewOf(Player.spawn(firstLoadout()).change({ held: 'none' }).player)
    expect(unarmed.aims.find((c) => c.id)?.off).toBe(true)
    expect(unarmed.fire).toEqual({ label: '撃つ', off: true })
    expect(unarmed.left).toBeNull()
  })

  test('判断の一行', () => {
    expect(previewOf(Player.spawn(firstLoadout()).change({ gait: 'run' }).player).verdict).toBe('M4 · 立つ · 走る → relaxed_run')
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
  test('転がっている間は型を 1 回流す (M4 は rifle_roll、素手は roll_unarmed、手榴弾は roll_grenade。終わったら domain の finish)。伏せていると押せない', () => {
    const rolling = done(Player.spawn(firstLoadout()).roll('stand'))
    expect(poseOf(rolling)).toMatchObject({ clip: 'rifle_roll', once: true, missing: false })
    expect(poseOf(done(Player.spawn(firstLoadout()).change({ held: 'none' }).player.roll('stand')))).toMatchObject({ clip: 'roll_unarmed', once: true, missing: false })
    expect(poseOf(done(Player.spawn(firstLoadout()).change({ held: 'grenade' }).player.roll('stand')))).toMatchObject({ clip: 'roll_grenade', once: true, missing: false })
    expect(previewOf(rolling).gaits.find((g) => g.id === 'roll')).toMatchObject({ on: true })
    expect(previewOf(Player.spawn(firstLoadout()).change({ stance: 'prone' }).player.finish()).gaits.find((g) => g.id === 'roll')?.off).toBe(true)
  })

  test('しゃがんで転がる・跳び越えると、しゃがんで終わる型 (<型>_crouch)。終わるとしゃがみのまま', () => {
    const crouched = (held: 'm4' | 'none' | 'grenade') => Player.spawn(firstLoadout()).change({ held, stance: 'crouch' }).player
    expect(poseOf(done(crouched('m4').roll('crouch')))).toMatchObject({ clip: 'rifle_roll_crouch', missing: false })
    expect(poseOf(done(crouched('none').roll('crouch')))).toMatchObject({ clip: 'roll_unarmed_crouch', missing: false })
    expect(poseOf(done(crouched('grenade').roll('crouch')))).toMatchObject({ clip: 'roll_grenade_crouch', missing: false })
    expect(poseOf(done(crouched('m4').vault(false, 'crouch')))).toMatchObject({ clip: 'vault_crouch', missing: false })
    expect(poseOf(done(crouched('m4').vault(true, 'crouch')))).toMatchObject({ clip: 'vault_up_crouch', missing: false })
    expect(done(crouched('m4').roll('crouch')).finish().stance).toBe('crouch')
  })

  test('長押しで伏せて終わる転がりは <型>_prone (立ちから)・<型>_crouch_prone (しゃがみから)。型は同じ動作の間、時間を引き継ぐ (act)', () => {
    const held = (stance: 'stand' | 'crouch', h: 'm4' | 'none' | 'grenade') => {
      const o = done(Player.spawn(firstLoadout()).change({ held: h, stance }).player.roll(stance)).endAs('prone')
      if (!o.ok) throw new Error('伏せで終われない')
      return poseOf(o.player)
    }
    expect(held('stand', 'm4')).toMatchObject({ clip: 'rifle_roll_prone', missing: false, act: 'roll' })
    expect(held('crouch', 'm4')).toMatchObject({ clip: 'rifle_roll_crouch_prone', missing: false })
    expect(held('stand', 'none').clip).toBe('roll_unarmed_prone')
    expect(held('crouch', 'grenade').clip).toBe('roll_grenade_crouch_prone')
  })

  test('伏せから立つ間は prone_to_stand、しゃがみから立つ間は crouch_to_stand (持ち物ごと)', () => {
    const rising = (h: 'm4' | 'none' | 'grenade') =>
      poseOf(Player.spawn(firstLoadout()).change({ held: h, stance: 'prone' }).player.finish().change({ stance: 'stand' }).player)
    expect(rising('m4')).toMatchObject({ clip: 'prone_to_stand', missing: false, act: 'proneStand' })
    expect(rising('none').clip).toBe('prone_to_stand_unarmed')
    expect(rising('grenade').clip).toBe('prone_to_stand_grenade')
    const up = (h: 'm4' | 'none' | 'grenade') =>
      poseOf(Player.spawn(firstLoadout()).change({ held: h, stance: 'crouch' }).player.change({ stance: 'stand' }).player)
    expect(up('m4')).toMatchObject({ clip: 'crouch_to_stand', missing: false, act: 'crouchStand' })
    expect(up('none').clip).toBe('crouch_to_stand_unarmed')
    expect(up('grenade').clip).toBe('crouch_to_stand_grenade')
  })

  test('M4 を構えたまましゃがみから立つと、型を流さずすぐ立って構える型 (画面が混ぜて移す)', () => {
    const risen = Player.spawn(firstLoadout()).change({ stance: 'crouch', aiming: true }).player.change({ stance: 'stand' }).player
    expect(poseOf(risen)).toMatchObject({ clip: 'rifle_aim', missing: false, act: null })
  })

  test('立ちから伏せる間は stand_to_prone (持ち物ごと)', () => {
    const down = (h: 'm4' | 'none' | 'grenade') => poseOf(Player.spawn(firstLoadout()).change({ held: h }).player.change({ stance: 'prone' }).player)
    expect(down('m4')).toMatchObject({ clip: 'stand_to_prone', missing: false, act: 'standProne' })
    expect(down('none').clip).toBe('stand_to_prone_unarmed')
    expect(down('grenade').clip).toBe('stand_to_prone_grenade')
  })

  test('はしご: 掴む ladder_mount → 登る ladder_climb (止まると 1 コマ目) → 登り切る ladder_top。間は武器を見せない (持ち方が無いとは言わない)', () => {
    const mounting = Player.spawn(firstLoadout()).ladder()
    if (!mounting.ok) throw new Error('掴めない')
    expect(poseOf(mounting.player)).toMatchObject({ clip: 'ladder_mount', missing: false, hold: null })
    const on = mounting.player.finish()
    expect(poseOf(on)).toMatchObject({ clip: 'ladder_climb', paused: 'start', hold: null })
    const climbing = on.change({ gait: 'walk' }).player
    expect(poseOf(climbing)).toMatchObject({ clip: 'ladder_climb', paused: null })
    const topOutcome = climbing.ladderTop()
    if (!topOutcome.ok) throw new Error('登り切れない')
    const top = topOutcome.player
    expect(poseOf(top)).toMatchObject({ clip: 'ladder_top', hold: null })
    expect(poseOf(top.finish()).hold).toBe('standHold')
    const grenade = Player.spawn(firstLoadout()).change({ held: 'grenade' }).player.ladder()
    if (!grenade.ok) throw new Error('掴めない')
    expect(poseOf(grenade.player)).toMatchObject({ grenade: false })
  })

  test('吹き飛ばされて倒れている間は、M4 も手榴弾も出さない。持ち方が無いとも知らせない', () => {
    for (const held of ['m4', 'grenade'] as const) {
      const downed = done(Player.spawn(firstLoadout()).change({ held }).player.blast())
      expect(poseOf(downed)).toMatchObject({ hold: null, grenade: false })
    }
  })

  test('上から掴む: ladder_mount_down を流す。武器は見せない。ボタンは「上から掴む」が点く', () => {
    const mounting = Player.spawn(firstLoadout()).ladder('top')
    if (!mounting.ok) throw new Error('掴めない')
    expect(poseOf(mounting.player)).toMatchObject({ clip: 'ladder_mount_down', missing: false, hold: null })
    const moves = previewOf(mounting.player).moves
    expect(moves.find((m) => m.id === 'ladderFromTop')?.on).toBe(true)
    expect(moves.find((m) => m.id === 'ladder')?.on).toBe(false)
    expect(poseOf(mounting.player.finish())).toMatchObject({ clip: 'ladder_climb', paused: 'start' })
  })

  test('ぶら下がっている間は M4 も手榴弾も出さない。手を離して着地したら、どちらも出す (m4 と同じ風に)', () => {
    const hanging = (held: 'm4' | 'grenade') => done(Player.spawn(firstLoadout()).change({ held }).player.hang()).finish()
    expect(poseOf(hanging('m4')).hold).toBeNull()
    expect(poseOf(hanging('grenade')).grenade).toBe(false)
    const landed = (held: 'm4' | 'grenade') => {
      const dropped = done(hanging(held).drop())
      const fell = dropped.fell(1)
      if (!fell.ok) throw new Error('落ちていない')
      return fell.player
    }
    expect(poseOf(landed('m4')).hold).toBe('standHold')
    expect(poseOf(landed('grenade')).grenade).toBe(true)
  })

  test('手榴弾は構える (振りかぶって止まる) → 投擲 (投げる型を 1 回)。伏せは伏せて投げる型', () => {
    const grenade = Player.spawn(firstLoadout()).change({ held: 'grenade' }).player
    expect(previewOf(grenade).fire).toEqual({ label: '投擲', off: true })
    const winding = grenade.change({ aiming: true }).player
    expect(poseOf(winding)).toMatchObject({ clip: 'throw_windup', once: true, paused: null })
    expect(previewOf(winding)).toMatchObject({ fire: { label: '投擲', off: true } })
    const windup = winding.finish()
    // 振りかぶり切ったら、同じ型の最後のコマで止める (姿勢を変えて戻っても振りかぶり直さない)
    expect(poseOf(windup)).toMatchObject({ clip: 'throw_windup', paused: 'end' })
    expect(previewOf(windup)).toMatchObject({ fire: { label: '投擲', off: false }, left: '残り 3' })
    expect(poseOf(done(windup.use()))).toMatchObject({ clip: 'throw_release', once: true })
    const proneWound = windup.change({ stance: 'prone' }).player.finish().change({ aiming: true }).player
    expect(poseOf(proneWound).clip).toBe('prone_throw_windup')
    expect(poseOf(proneWound.finish())).toMatchObject({ clip: 'prone_throw_windup', paused: 'end' })
    expect(poseOf(done(proneWound.finish().use())).clip).toBe('prone_throw_release')
  })

  test('手榴弾を振りかぶったまましゃがみから立つと、すぐ立って振りかぶり切った形。しゃがんで構えると、しゃがんで振りかぶる型', () => {
    const wound = Player.spawn(firstLoadout()).change({ held: 'grenade' }).player.change({ aiming: true }).player.finish()
    const crouched = wound.change({ stance: 'crouch' }).player
    expect(poseOf(crouched).clip).toBe('throw_windup_crouch')
    expect(poseOf(crouched.change({ stance: 'stand' }).player)).toMatchObject({ clip: 'throw_windup', paused: 'end' })
    const crouchWinding = crouched.change({ aiming: false }).player.change({ aiming: true }).player
    expect(poseOf(crouchWinding)).toMatchObject({ clip: 'crouch_throw_windup', missing: false, once: true })
    expect(poseOf(crouchWinding.finish()).clip).toBe('throw_windup_crouch')
  })

  test('手榴弾は右手に出し、右手を握った型を流す (持ち方の知らせは出さない)', () => {
    const player = Player.spawn(firstLoadout()).change({ held: 'grenade' }).player
    expect(poseOf(player)).toMatchObject({ clip: 'idle_grenade', grenade: true })
    expect(previewOf(player).missing).toBeNull()
  })
})

describe('記録', () => {
  test('伏せている時のローリング: fail [domain] 転がるのは立ち・しゃがみから', () => {
    const prone = handle(handle(start(Player.spawn(firstLoadout())), { type: 'stance', stance: 'prone' }).control, { type: 'actDone' }).control
    expect(logLineOf(handle(prone, { type: 'roll', down: true }).entry)).toEqual({
      command: 'ローリング (押す)',
      outcome: 'refused',
      outcomeText: 'fail',
      reasons: [{ layer: 'domain', text: '転がるのは立ち・しゃがみから' }],
      changes: [],
    })
  })

  test('撃つと残りの変化が出る。今の体は 1 行', () => {
    const aimed = handle(start(Player.spawn(firstLoadout())), { type: 'aim', held: true }).control
    const line = logLineOf(handle(aimed, { type: 'fire' }).entry)
    expect(line).toMatchObject({ command: '撃つ', outcomeText: 'succ', changes: ['残り: 30 → 29'] })
    expect(stateLineOf(Player.spawn(firstLoadout()), null)).toBe('姿勢 立つ · 動き 止まる · 持ち物 M4 · 構え なし · 残り 30 · 予備 90 · 最中 なし · 倒れ なし · 体力 100 · スタミナ 100')
  })
})

describe('リロード', () => {
  test('立ちは reload、伏せは prone_reload、しゃがみは reload_crouch。長さは domain の 2.5 秒', () => {
    const shot = done(Player.spawn(firstLoadout()).change({ aiming: true }).player.use())
    expect(poseOf(done(shot.reload()))).toMatchObject({ clip: 'reload', once: true, length: 2.5, missing: false })
    expect(poseOf(done(shot.change({ stance: 'prone' }).player.finish().reload())).clip).toBe('prone_reload')
    expect(poseOf(done(shot.change({ stance: 'crouch' }).player.reload()))).toMatchObject({ clip: 'reload_crouch', missing: false })
  })

  test('残りの表示に予備が出る', () => {
    expect(previewOf(Player.spawn(firstLoadout()))).toMatchObject({ left: '残り 30 / 予備 90', reload: { off: true } })
  })
})

describe('画面は判断しない', () => {
  test('型の終わり・時間で何も起きなければ記録しない。何か起きたら記録する', () => {
    const c = start(Player.spawn(firstLoadout()))
    expect(logged(handle(c, { type: 'actDone' }).entry)).toBe(false)
    expect(logged(handle(c, { type: 'tick', dt: 0.1 }).entry)).toBe(false)
    const rolling = handle(c, { type: 'roll', down: true }).control
    expect(logged(handle(rolling, { type: 'actDone' }).entry)).toBe(true)
  })

  test('ボタンの押せる・押せないは domain の答えを 1 つずつ写す (倒れていても死ぬは押せる)', () => {
    const downed = handle(start(Player.spawn(firstLoadout())), { type: 'blast' }).control.player
    const hits = previewOf(downed).hits
    expect(hits.map((h) => `${h.id}:${h.off}`)).toEqual(['blast:true', 'sedate:false', 'die:false', 'standUp:false'])
  })
})
