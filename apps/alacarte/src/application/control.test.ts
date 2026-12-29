import { describe, expect, test } from 'bun:test'
import { Body } from '../domain/player'
import { handle, start, type Command, type Control } from './control'

const run = (c: Control, ...cmds: Command[]) => cmds.reduce((acc, cmd) => handle(acc, cmd).control, c)
const grenade = () => run(start(Body.spawn(), false), { type: 'held', held: 'grenade' })

describe('操作の方針', () => {
  test('投げ終わり: 構えを押したままで残りがあれば、また振りかぶる', () => {
    const c = run(grenade(), { type: 'aim', held: true }, { type: 'fire' }, { type: 'actDone' })
    expect(c.body.aiming).toBe(true)
    expect(c.body.left).toBe(2)
  })

  test('投げ終わり: 途中で構えを離していたら、構えは解ける', () => {
    const c = run(grenade(), { type: 'aim', held: true }, { type: 'fire' }, { type: 'aim', held: false }, { type: 'actDone' })
    expect(c.body.aiming).toBe(false)
  })

  test('残りが 0 の投げる物は、押したままでも振りかぶらない。補充したら押したままの構えが戻る', () => {
    let c = run(grenade(), { type: 'aim', held: true })
    for (let i = 0; i < 3; i++) c = run(c, { type: 'fire' }, { type: 'actDone' })
    expect(c.body.left).toBe(0)
    expect(c.body.aiming).toBe(false)
    expect(run(c, { type: 'aim', held: true }).body.aiming).toBe(false)
    expect(run(c, { type: 'restock' }).body.aiming).toBe(true)
  })

  test('銃は弾が 0 でも構えられる (狙うだけはできる)', () => {
    let c = start(Body.spawn(), false)
    for (let i = 0; i < 30; i++) c = run(c, { type: 'fire' })
    expect(run(c, { type: 'aim', held: true }).body.aiming).toBe(true)
  })

  test('ローリングを繰り返す: 転がり終わったら、また転がる。ほかの動きを選ぶと止まる', () => {
    const c = run(start(Body.spawn(), false), { type: 'motion', motion: 'roll' })
    expect(c.body.act).toBe('roll')
    expect(run(c, { type: 'actDone' }).body.act).toBe('roll')
    expect(run(c, { type: 'motion', motion: 'still' }, { type: 'actDone' }).body.act).toBeNull()
  })

  test('転がっている間に押した構えは、転がり終わってから効く', () => {
    const c = run(start(Body.spawn(), false), { type: 'motion', motion: 'roll' }, { type: 'motion', motion: 'still' }, { type: 'aim', held: true })
    expect(c.body.aiming).toBe(false)
    expect(run(c, { type: 'actDone' }).body.aiming).toBe(true)
  })
})
