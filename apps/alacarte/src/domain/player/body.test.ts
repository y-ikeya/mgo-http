import { describe, expect, test } from 'bun:test'
import { Body, type BodyOutcome } from '.'

const spawn = () => Body.spawn()
const after = (o: BodyOutcome): Body => {
  if (!o.ok) throw new Error(`断られた: ${o.rules.join(', ')}`)
  return o.body
}
const refused = (o: BodyOutcome) => (o.ok ? null : o.rules)

describe('体だけ (残りは持たない)', () => {
  test('湧いた時は立って止まり、M4 を持つ。残りは物の実体の仕事なので体には無い', () => {
    const body = spawn()
    expect([body.gait, body.stance, body.held, body.kind, body.aiming, body.act]).toEqual(['still', 'stand', 'm4', 'gun', false, null])
    expect('left' in body).toBe(false)
    expect('reserve' in body).toBe(false)
  })

  test('使う時の体側の因子だけを見る。構えていない・ローリング中は両方返る。残りは減らない', () => {
    expect(refused(spawn().useBody())).toEqual(['needs-aim'])
    const rolling = after(spawn().roll())
    expect(refused(rolling.useBody())).toEqual(['busy-roll', 'needs-aim'])
    expect(refused(spawn().change({ held: 'none' }).useBody())).toEqual(['unarmed-no-use'])
    expect(after(spawn().change({ aiming: true }).useBody()).act).toBeNull()
  })

  test('リロードの体側は状況だけ。銃かどうか・弾倉・予備は物の実体が断る', () => {
    expect(after(spawn().reloadBody()).act).toBe('reload')
    expect(after(spawn().change({ held: 'grenade' }).reloadBody()).act).toBe('reload')
    expect(refused(after(spawn().roll()).reloadBody())).toEqual(['busy-roll'])
  })

  test('リロードは型の終わりでは終えず、reloaded() でだけ終わる', () => {
    const reloading = after(spawn().reloadBody())
    expect(reloading.finish().act).toBe('reload')
    expect(reloading.reloaded().act).toBeNull()
    expect(spawn().reloaded().act).toBeNull()
  })

  test('判定の頭の高さは姿勢だけで決まり、構えでは変わらない', () => {
    expect(spawn().headHeight).toBe(spawn().change({ aiming: true }).headHeight)
    expect(spawn().change({ stance: 'crouch' }).headHeight).toBe(0.94)
  })

  test('メソッドは新しい体を返し、元の体は変わらない', () => {
    const before = spawn()
    before.change({ stance: 'prone' })
    before.useBody()
    expect([before.stance, before.act]).toEqual(['stand', null])
  })
})
