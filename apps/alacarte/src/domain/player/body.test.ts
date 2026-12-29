import { describe, expect, test } from 'bun:test'
import { Body, type Outcome } from '.'

const spawn = () => Body.spawn()
/** 見たい所だけ取り出す */
const look = (b: Body) => ({ gait: b.gait, stance: b.stance, held: b.held, aiming: b.aiming, act: b.act, left: b.left })
/** できたはずの出来事の、後の体 */
const after = (o: Outcome): Body => {
  if (!o.ok) throw new Error(`断られた: ${o.rule}`)
  return o.body
}
const refused = (o: Outcome) => (o.ok ? null : o.rule)

describe('体の状態', () => {
  test('湧いた時は立って止まり、M4 を持ち、物は満杯', () => {
    expect(look(spawn())).toEqual({ gait: 'still', stance: 'stand', held: 'm4', aiming: false, act: null, left: 30 })
    expect(spawn().change({ held: 'grenade' }).left).toBe(3)
  })

  test('伏せたまま走れない。走りながら伏せたら這う (伏せの歩き) に落ちる — prone-no-run', () => {
    expect(spawn().change({ stance: 'prone' }).options().gaits).toEqual(['still', 'walk'])
    const fell = spawn().change({ gait: 'run' }).explain({ stance: 'prone' })
    expect(look(fell.body)).toMatchObject({ gait: 'walk', stance: 'prone' })
    expect(fell.notes).toEqual([{ rule: 'prone-no-run', effect: 'adjusted', key: 'gait' }])
    expect(spawn().change({ stance: 'prone' }).change({ gait: 'run' }).gait).toBe('walk')
  })

  test('持ち物を替えても動きと姿勢はそのまま', () => {
    expect(look(spawn().change({ gait: 'run', stance: 'crouch' }).change({ held: 'none' }))).toMatchObject({ gait: 'run', stance: 'crouch' })
  })

  test('構えたまま走れない (走りながら構えたら歩きに落ちる) — aiming-no-run', () => {
    const aimed = spawn().change({ gait: 'run' }).explain({ aiming: true })
    expect(look(aimed.body)).toMatchObject({ gait: 'walk', aiming: true })
    expect(aimed.notes.map((n) => n.rule)).toEqual(['aiming-no-run'])
    expect(spawn().change({ aiming: true }).change({ gait: 'run' }).gait).toBe('walk')
  })

  test('素手では構えられない。物を置いたら構えも解ける。手榴弾は構えられる — unarmed-no-aim', () => {
    expect(spawn().change({ held: 'none' }).explain({ aiming: true }).notes.map((n) => n.rule)).toEqual(['unarmed-no-aim'])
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
    const shot = spawn().use()
    expect(shot.ok && shot.event).toBe('shot')
    expect(look(after(shot))).toMatchObject({ act: null, left: 29 })
  })

  test('弾が無ければ撃てない (0 未満にならない) — empty。補充で戻る', () => {
    let body = spawn()
    for (let i = 0; i < 30; i++) body = after(body.use())
    expect(body.left).toBe(0)
    expect(refused(body.use())).toBe('empty')
    expect(body.options().use).toEqual({ can: false, event: 'shot' })
    expect(body.restock().use().ok).toBe(true)
  })

  test('素手では何も使えない — unarmed-no-use', () => {
    expect(refused(spawn().change({ held: 'none' }).use())).toBe('unarmed-no-use')
    expect(spawn().change({ held: 'none' }).options().use).toBeNull()
  })
})

describe('投げる', () => {
  const grenade = () => spawn().change({ held: 'grenade' })
  const windup = () => grenade().change({ aiming: true })

  test('振りかぶっている時だけ投げられる (構える → 投擲) — throw-needs-aim', () => {
    expect(refused(grenade().use())).toBe('throw-needs-aim')
    expect(look(after(windup().use()))).toMatchObject({ act: 'throw', left: 2, aiming: true })
  })

  test('投げている間は持ち物・姿勢を変えられず、もう 1 つは投げられない — busy-throw。構えのボタンは離せる', () => {
    const throwing = after(windup().use())
    const tried = throwing.explain({ held: 'm4', stance: 'crouch' })
    expect(look(tried.body)).toMatchObject({ held: 'grenade', stance: 'stand' })
    expect(tried.notes).toEqual([
      { rule: 'busy-throw', effect: 'refused', key: 'held' },
      { rule: 'busy-throw', effect: 'refused', key: 'stance' },
    ])
    expect(throwing.options()).toMatchObject({ stances: [], helds: [], unaim: true })
    expect(refused(throwing.use())).toBe('busy-throw')
    expect(throwing.change({ aiming: false }).aiming).toBe(false)
  })

  test('投げ終わりは動作が終わるだけ。構えはそのまま (構え直すかは application の方針)', () => {
    expect(look(after(windup().use()).finish())).toMatchObject({ act: null, aiming: true })
    expect(look(after(windup().use()).change({ aiming: false }).finish())).toMatchObject({ act: null, aiming: false })
  })
})

describe('転がる', () => {
  test('立ち・しゃがみから転がれる。伏せたまま (no-roll-prone)・構えたまま (no-roll-aiming) は転がれない', () => {
    expect(spawn().roll().ok).toBe(true)
    expect(spawn().change({ stance: 'crouch' }).roll().ok).toBe(true)
    expect(refused(spawn().change({ stance: 'prone' }).roll())).toBe('no-roll-prone')
    expect(refused(spawn().change({ aiming: true }).roll())).toBe('no-roll-aiming')
    expect(spawn().change({ stance: 'prone' }).options().roll).toBe(false)
  })

  test('転がっている間は姿勢・持ち物・構えを変えられない (busy-roll)。動きは変えられる。撃てない', () => {
    const rolling = after(spawn().roll())
    const tried = rolling.explain({ stance: 'prone', held: 'none', aiming: true, gait: 'run' })
    expect(look(tried.body)).toMatchObject({ stance: 'stand', held: 'm4', aiming: false, gait: 'run' })
    expect(tried.notes.map((n) => `${n.rule}:${n.key}`)).toEqual(['busy-roll:stance', 'busy-roll:held', 'busy-roll:aiming'])
    expect(rolling.options()).toMatchObject({ stances: [], helds: [], aim: false, roll: false, use: { can: false } })
    expect(refused(rolling.use())).toBe('busy-roll')
    expect(refused(rolling.roll())).toBe('busy-roll')
    expect(rolling.finish().act).toBeNull()
  })
})
