import { describe, expect, test } from 'bun:test'
import { Body } from '.'

const spawn = () => Body.spawn()
/** 見たい所だけ取り出す */
const look = (b: Body) => ({ gait: b.gait, stance: b.stance, held: b.held, aiming: b.aiming, act: b.act, left: b.left })

describe('体の状態', () => {
  test('湧いた時は立って止まり、M4 を持ち、物は満杯', () => {
    expect(look(spawn())).toEqual({ gait: 'still', stance: 'stand', held: 'm4', aiming: false, act: null, left: 30 })
    expect(spawn().change({ held: 'grenade' }).left).toBe(3)
  })

  test('伏せたまま走れない。走りながら伏せたら這う (伏せの歩き) に落ちる', () => {
    expect(spawn().change({ stance: 'prone' }).options().gaits).toEqual(['still', 'walk'])
    expect(look(spawn().change({ gait: 'run' }).change({ stance: 'prone' }))).toMatchObject({ gait: 'walk', stance: 'prone' })
    expect(spawn().change({ stance: 'prone' }).change({ gait: 'run' }).gait).toBe('walk')
  })

  test('持ち物を替えても動きと姿勢はそのまま', () => {
    expect(look(spawn().change({ gait: 'run', stance: 'crouch' }).change({ held: 'none' }))).toMatchObject({ gait: 'run', stance: 'crouch' })
  })

  test('構えたまま走れない (走りながら構えたら歩きに落ちる)', () => {
    expect(look(spawn().change({ gait: 'run' }).change({ aiming: true }))).toMatchObject({ gait: 'walk', aiming: true })
    expect(spawn().change({ aiming: true }).change({ gait: 'run' }).gait).toBe('walk')
  })

  test('素手では構えられない。物を置いたら構えも解ける。手榴弾は構えられる (振りかぶる)', () => {
    expect(spawn().change({ held: 'none', aiming: true }).aiming).toBe(false)
    expect(spawn().change({ held: 'none' }).options().aim).toBe(false)
    expect(spawn().change({ aiming: true }).change({ held: 'none' }).aiming).toBe(false)
    expect(spawn().change({ held: 'grenade', aiming: true }).aiming).toBe(true)
  })

  test('判定の頭の高さは姿勢だけで決まり、構えでは変わらない', () => {
    expect(spawn().headHeight).toBe(spawn().change({ aiming: true }).headHeight)
    expect(spawn().change({ stance: 'crouch' }).headHeight).toBe(0.94)
  })

  test('メソッドは新しい体を返し、元の体は変わらない', () => {
    const before = spawn()
    before.change({ stance: 'prone' })
    before.use()
    expect(look(before)).toEqual(look(spawn()))
  })
})

describe('撃つ', () => {
  test('銃は構えていなくても撃てて、弾が 1 つ減る。体の動作は変わらない', () => {
    const shot = spawn().use()!
    expect(shot.event).toBe('shot')
    expect(look(shot.body)).toMatchObject({ act: null, left: 29 })
  })

  test('弾が無ければ撃てない。補充で戻る', () => {
    let body = spawn()
    for (let i = 0; i < 30; i++) body = body.use()!.body
    expect(body.left).toBe(0)
    expect(body.use()).toBeNull()
    expect(body.options().use).toEqual({ can: false, event: 'shot' })
    expect(body.restock().use()?.event).toBe('shot')
  })

  test('素手では何も使えない', () => {
    expect(spawn().change({ held: 'none' }).use()).toBeNull()
    expect(spawn().change({ held: 'none' }).options().use).toBeNull()
  })
})

describe('投げる', () => {
  const grenade = () => spawn().change({ held: 'grenade' })
  const windup = () => grenade().change({ aiming: true })

  test('振りかぶっている時だけ投げられる (構える → 投擲)', () => {
    expect(grenade().use()).toBeNull()
    const thrown = windup().use()!
    expect(thrown.event).toBe('throw')
    expect(look(thrown.body)).toMatchObject({ act: 'throw', left: 2, aiming: true })
  })

  test('投げている間は持ち物・姿勢を変えられず、もう 1 つは投げられない。構えのボタンは離せる', () => {
    const throwing = windup().use()!.body
    expect(look(throwing.change({ held: 'm4', stance: 'crouch' }))).toMatchObject({ held: 'grenade', stance: 'stand' })
    expect(throwing.options()).toMatchObject({ stances: [], helds: [], unaim: true })
    expect(throwing.use()).toBeNull()
    expect(throwing.change({ aiming: false }).aiming).toBe(false)
  })

  test('投げ終わり: 構えを押したままで残りがあれば、また振りかぶる', () => {
    expect(look(windup().use()!.body.finish())).toMatchObject({ act: null, aiming: true })
  })

  test('投げ終わり: 構えを離していたら、構えは解ける', () => {
    expect(look(windup().use()!.body.change({ aiming: false }).finish())).toMatchObject({ act: null, aiming: false })
  })

  test('投げ終わり: 最後の 1 つを投げたら、押したままでも構えは解ける', () => {
    let body = windup()
    for (let i = 0; i < 2; i++) body = body.use()!.body.finish()
    expect(look(body.use()!.body.finish())).toMatchObject({ act: null, aiming: false, left: 0 })
  })
})

describe('転がる', () => {
  test('立ち・しゃがみから転がれる。伏せたまま・構えたままは転がれない', () => {
    expect(spawn().roll()?.event).toBe('roll')
    expect(spawn().change({ stance: 'crouch' }).roll()?.event).toBe('roll')
    expect(spawn().change({ stance: 'prone' }).roll()).toBeNull()
    expect(spawn().change({ aiming: true }).roll()).toBeNull()
    expect(spawn().change({ stance: 'prone' }).options().roll).toBe(false)
  })

  test('転がっている間は姿勢・持ち物・構えを変えられない。動きは変えられる。撃てない', () => {
    const rolling = spawn().roll()!.body
    expect(look(rolling.change({ stance: 'prone', held: 'none', aiming: true, gait: 'run' }))).toMatchObject({
      stance: 'stand',
      held: 'm4',
      aiming: false,
      gait: 'run',
    })
    expect(rolling.options()).toMatchObject({ stances: [], helds: [], aim: false, roll: false, use: { can: false } })
    expect(rolling.use()).toBeNull()
    expect(rolling.finish().act).toBeNull()
  })
})
