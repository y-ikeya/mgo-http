import { describe, expect, test } from 'bun:test'
import { NEW_BODY, canBe, change, gaitsFor } from './body'
import { finish, restock, roll, use } from './action'

describe('体の状態', () => {
  test('湧いた時は立って止まり、M4 を持ち、物は満杯', () => {
    expect(NEW_BODY).toEqual({ gait: 'still', stance: 'stand', held: 'm4', aiming: false, ammo: { m4: 30, grenade: 3 }, act: null })
  })

  test('伏せたまま走れない', () => {
    expect(gaitsFor('prone')).toEqual(['still', 'walk'])
    expect(canBe({ ...NEW_BODY, gait: 'run', stance: 'prone' })).toBe(false)
    expect(canBe({ ...NEW_BODY, gait: 'run', stance: 'crouch', held: 'none' })).toBe(true)
  })

  test('走りながら伏せたら、這う (伏せの歩き) に落ちる。伏せて走りを選んでも這うまで', () => {
    expect(change(change(NEW_BODY, { gait: 'run' }), { stance: 'prone' })).toMatchObject({ gait: 'walk', stance: 'prone' })
    expect(change(change(NEW_BODY, { stance: 'prone' }), { gait: 'run' }).gait).toBe('walk')
  })

  test('持ち物を替えても動きと姿勢はそのまま', () => {
    const crouchRun = change(NEW_BODY, { gait: 'run', stance: 'crouch' })
    expect(change(crouchRun, { held: 'none' })).toMatchObject({ gait: 'run', stance: 'crouch', held: 'none' })
  })

  test('構えたまま走れない (走りながら構えたら歩きに落ちる)', () => {
    expect(change(change(NEW_BODY, { gait: 'run' }), { aiming: true })).toMatchObject({ gait: 'walk', aiming: true })
    expect(change({ ...NEW_BODY, aiming: true }, { gait: 'run' }).gait).toBe('walk')
  })

  test('素手では構えられない。物を置いたら構えも解ける。手榴弾は構えられる (振りかぶる)', () => {
    expect(change(NEW_BODY, { held: 'none', aiming: true }).aiming).toBe(false)
    expect(change({ ...NEW_BODY, aiming: true }, { held: 'none' }).aiming).toBe(false)
    expect(change(NEW_BODY, { held: 'grenade', aiming: true }).aiming).toBe(true)
  })
})

describe('撃つ', () => {
  test('銃は構えていなくても撃てて、弾が 1 つ減る。体の動作は変わらない', () => {
    expect(use(NEW_BODY)).toEqual({ body: { ...NEW_BODY, ammo: { m4: 29, grenade: 3 } }, event: 'shot' })
  })

  test('弾が無ければ撃てない。補充で戻る', () => {
    const empty = { ...NEW_BODY, ammo: { m4: 0, grenade: 3 } }
    expect(use(empty)).toBeNull()
    expect(use(restock(empty))?.event).toBe('shot')
  })

  test('素手では何も使えない', () => {
    expect(use(change(NEW_BODY, { held: 'none' }))).toBeNull()
  })
})

describe('投げる', () => {
  const grenade = change(NEW_BODY, { held: 'grenade' })
  const windup = change(grenade, { aiming: true })

  test('振りかぶっている時だけ投げられる (構える → 投擲)', () => {
    expect(use(grenade)).toBeNull()
    expect(use(windup)).toEqual({ body: { ...windup, ammo: { m4: 30, grenade: 2 }, act: 'throw' }, event: 'throw' })
  })

  test('投げている間は持ち物・姿勢を変えられず、もう 1 つは投げられない。構えのボタンは離せる', () => {
    const throwing = use(windup)!.body
    expect(change(throwing, { held: 'm4', stance: 'crouch' })).toMatchObject({ held: 'grenade', stance: 'stand' })
    expect(use(throwing)).toBeNull()
    expect(change(throwing, { aiming: false }).aiming).toBe(false)
  })

  test('投げ終わり: 構えを押したままで残りがあれば、また振りかぶる', () => {
    expect(finish(use(windup)!.body)).toMatchObject({ act: null, aiming: true })
  })

  test('投げ終わり: 構えを離していたら、構えは解ける', () => {
    expect(finish(change(use(windup)!.body, { aiming: false }))).toMatchObject({ act: null, aiming: false })
  })

  test('投げ終わり: 最後の 1 つを投げたら、押したままでも構えは解ける', () => {
    const last = { ...windup, ammo: { m4: 30, grenade: 1 } }
    expect(finish(use(last)!.body)).toMatchObject({ act: null, aiming: false, ammo: { grenade: 0 } })
  })
})

describe('転がる', () => {
  test('立ち・しゃがみから転がれる。伏せたまま・構えたままは転がれない', () => {
    expect(roll(NEW_BODY)).toEqual({ body: { ...NEW_BODY, act: 'roll' }, event: 'roll' })
    expect(roll(change(NEW_BODY, { stance: 'crouch' }))?.event).toBe('roll')
    expect(roll(change(NEW_BODY, { stance: 'prone' }))).toBeNull()
    expect(roll(change(NEW_BODY, { aiming: true }))).toBeNull()
  })

  test('転がっている間は姿勢・持ち物・構えを変えられない。動きは変えられる。撃てない', () => {
    const rolling = roll(NEW_BODY)!.body
    expect(change(rolling, { stance: 'prone', held: 'none', aiming: true, gait: 'run' })).toMatchObject({
      stance: 'stand',
      held: 'm4',
      aiming: false,
      gait: 'run',
    })
    expect(use(rolling)).toBeNull()
    expect(roll(rolling)).toBeNull()
    expect(finish(rolling).act).toBeNull()
  })
})
