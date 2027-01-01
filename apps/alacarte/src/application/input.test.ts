import { describe, expect, test } from 'bun:test'
import { Player } from '../domain/player'
import { firstLoadout } from './loadout'
import { FIRST_READING, NO_BUTTONS, STANCE_HOLD, read, type Buttons, type Reading } from './input'
import type { Command } from './control'

const player = Player.spawn(firstLoadout())
/** ボタンを順に押して (各コマ dt 秒)、出てきた Command を全部返す */
function press(frames: readonly Partial<Buttons>[], dt = 0.05, p = player): Command[] {
  let r: Reading = FIRST_READING
  const out: Command[] = []
  for (const f of frames) {
    const next = read(r, { ...NO_BUTTONS, ...f }, dt, p)
    r = next.reading
    out.push(...next.commands)
  }
  return out
}

describe('ボタンの解釈', () => {
  test('姿勢のボタンを短く押して離すと、立つ ⇔ しゃがむ', () => {
    expect(press([{ stance: true }, {}])).toEqual([{ type: 'stance', stance: 'crouch' }])
  })

  test(`姿勢のボタンを ${STANCE_HOLD} 秒押し続けると伏せる。離しても、しゃがまない`, () => {
    expect(press([...Array(6).fill({ stance: true }), {}] as Partial<Buttons>[])).toEqual([{ type: 'stance', stance: 'prone' }])
  })

  test('動いている時に短く押すと、転がらずに立つ ⇔ しゃがむ (しゃがみ歩きなら歩いたまま立つ)', () => {
    const move = { x: 0, z: 1 }
    const crouched = player.change({ stance: 'crouch' }).player
    expect(press([{ move, stance: true }, { move }], 0.05, crouched)).toEqual([
      { type: 'move', x: 0, z: 1, walk: false },
      { type: 'stance', stance: 'stand' },
    ])
  })

  test(`動いている時に ${STANCE_HOLD} 秒押し続けると転がる。離すと知らせる`, () => {
    const move = { x: 0, z: 1 }
    expect(press([...Array(6).fill({ move, stance: true }), { move }] as Partial<Buttons>[])).toEqual([
      { type: 'move', x: 0, z: 1, walk: false },
      { type: 'roll', down: true },
      { type: 'roll', down: false },
    ])
  })

  test('構えは押している間だけ。撃つは押し始めに 1 回', () => {
    expect(press([{ aim: true, fire: true }, { aim: true, fire: true }, {}])).toEqual([
      { type: 'aim', held: true },
      { type: 'fire' },
      { type: 'aim', held: false },
    ])
  })

  test('M4 は撃つボタンを押したままで、撃つ間隔 (0.075 秒) ごとに撃ち続ける。手榴弾は 1 回だけ', () => {
    const held = [...Array(8).fill({ aim: true, fire: true })] as Partial<Buttons>[]
    // 0.05 秒ずつ 8 コマ = 押し始めの 1 発 + 0.35 秒で 4 発
    expect(press(held).filter((c) => c.type === 'fire')).toHaveLength(5)
    const grenade = player.change({ held: 'grenade' }).player
    expect(press(held, 0.05, grenade).filter((c) => c.type === 'fire')).toHaveLength(1)
  })

  test('武器は M4 ⇔ 素手、支援は手榴弾 ⇔ M4', () => {
    expect(press([{ weapon: true }])).toEqual([{ type: 'held', held: 'none' }])
    expect(press([{ support: true }])).toEqual([{ type: 'held', held: 'grenade' }])
  })
})
