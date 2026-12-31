import { describe, expect, test } from 'bun:test'
import { Body, type BodyOutcome } from './body'

const spawn = () => Body.spawn('gun')
const after = (o: BodyOutcome): Body => {
  if (!o.ok) throw new Error(`断られた: ${o.rules.join(', ')}`)
  return o.body
}
const refused = (o: BodyOutcome) => (o.ok ? null : o.rules)

describe('体だけ (残りは持たない)', () => {
  test('湧いた時は立って止まり、M4 を持つ。残りは武器の仕事なので体には無い', () => {
    const body = spawn()
    expect([body.gait, body.stance, body.kind, body.aiming, body.act]).toEqual(['still', 'stand', 'gun', false, null])
    expect('left' in body).toBe(false)
    expect('reserve' in body).toBe(false)
  })

  test('使う時の体側の因子だけを見る。構えていない・ローリング中は両方返る。残りは減らない', () => {
    expect(refused(spawn().useBody())).toEqual(['needs-aim'])
    const rolling = after(spawn().roll('stand'))
    expect(refused(rolling.useBody())).toEqual(['busy-roll', 'needs-aim'])
    expect(refused(spawn().change({ held: null }).body.useBody())).toEqual(['unarmed-no-use'])
    expect(after(spawn().change({ aiming: true }).body.useBody()).act).toBeNull()
  })

  test('リロードの体側は状況だけ。銃かどうか・弾倉・予備は武器が断る', () => {
    expect(after(spawn().reloadBody()).act).toBe('reload')
    expect(after(spawn().change({ held: 'throwable' }).body.reloadBody()).act).toBe('reload')
    expect(refused(after(spawn().roll('stand')).reloadBody())).toEqual(['busy-roll'])
  })

  test('リロードは型の終わりでは終えず、reloaded() でだけ終わる', () => {
    const reloading = after(spawn().reloadBody())
    expect(reloading.finish().act).toBe('reload')
    expect(reloading.reloaded().act).toBeNull()
    expect(spawn().reloaded().act).toBeNull()
  })

  test('判定の頭の高さは姿勢だけで決まり、構えでは変わらない', () => {
    expect(spawn().headHeight).toBe(spawn().change({ aiming: true }).body.headHeight)
    expect(spawn().change({ stance: 'crouch' }).body.headHeight).toBe(0.94)
  })

  test('メソッドは新しい体を返し、元の体は変わらない', () => {
    const before = spawn()
    before.change({ stance: 'prone' }).body
    before.useBody()
    expect([before.stance, before.act]).toEqual(['stand', null])
  })
})

describe('作り方', () => {
  test('体はディレクトリの外で作れない (# の欄を持ち、constructor は内側だけ)', () => {
    const body = Body.spawn('gun')
    // @ts-expect-error — ただのオブジェクトは Body にならない (# の欄が無い)。型が通ったらこの行で止まる
    const fake: Body = { ...body }
    expect(fake instanceof Body).toBe(false)
    // @ts-expect-error — constructor は内側だけ (呼ばない。型で止まることだけを見る)
    const make = () => new Body({})
    expect(typeof make).toBe('function')
  })
})
