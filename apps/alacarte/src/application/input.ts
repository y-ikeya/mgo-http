/**
 * キーマウ・パッドの**押しているボタンを、Command にする** (ボタンの解釈)。どのキーがどのボタンかは画面 (screens) が読む —
 * ここは「押し始めた・離した・押し続けた秒数」で何を頼むかだけを決める。割り当ては mgo と同じ (apps/mgo の infra/input)。
 *
 * - 姿勢のボタン (Space・×): **短く押すと立つ ⇔ しゃがむ** (動いていても。しゃがみ歩きなら歩いたまま立つ。伏せからはしゃがむ)。
 *   **STANCE_HOLD 秒押し続けると、動いていれば転がり、止まっていれば伏せる** (伏せからは立つ)。転がった後も押し続けると
 *   伏せて終わる (control の ROLL_HOLD) (2027-01-02 本人「crouch のときに移動しながら space を押すと roll しちゃうのやめて」
 *   「roll は space を少し長押しした時でしょ」)
 * - 構え (右クリック・Shift・L2) は押している間だけ。撃つ (左クリック・R2) は押し始めに 1 回。**フルオートの銃 (M4) は押したままで
 *   撃つ間隔 (fireInterval) ごとに撃ち続ける** (2027-01-02 本人「かまえてる時に長押しで連写できるように」)
 * - 持ち替え: 武器 (Q・R1) は M4 ⇔ 素手、支援 (E・十字キー上) は手榴弾 ⇔ M4
 */
import type { Player } from '../domain/player'
import { WEAPON_SPECS } from '../domain/weapon'
import type { Command } from './control'

/** 押しているボタン (その瞬間)。move は x 右・z 前で長さ 0〜1 */
export interface Buttons {
  readonly move: { readonly x: number; readonly z: number }
  /** 歩きのボタン (押している間は浅く倒したのと同じ) */
  readonly walk: boolean
  readonly aim: boolean
  readonly fire: boolean
  readonly stance: boolean
  readonly vault: boolean
  /** はしごを掴む (mgo と同じ G) */
  readonly grab: boolean
  readonly reload: boolean
  readonly weapon: boolean
  readonly support: boolean
}

export const NO_BUTTONS: Buttons = {
  move: { x: 0, z: 0 },
  walk: false,
  aim: false,
  fire: false,
  stance: false,
  vault: false,
  grab: false,
  reload: false,
  weapon: false,
  support: false,
}

/**
 * 姿勢のボタンを長押しとみなす秒数。**mgo と同じ 0.17 秒** — 短すぎるとしゃがもうとして伏せ、長すぎると間に合わない
 * (apps/mgo の infra/input の stance)
 */
export const STANCE_HOLD = 0.17

/** 前のコマまでに読んだこと */
export interface Reading {
  readonly buttons: Buttons
  /** 姿勢のボタンを押し続けている秒数 (押していなければ null) */
  readonly stanceHeld: number | null
  /** 撃つボタンを押したまま、前に撃ってからの秒数 (押していなければ null) */
  readonly fireHeld: number | null
  /** 今の押しで、もう頼んだこと (転がった・伏せた)。離した時に短い押しとして読まない。転がったなら離した時に知らせる */
  readonly stanceUsed: 'roll' | 'stance' | null
}

export const FIRST_READING: Reading = { buttons: NO_BUTTONS, fireHeld: null, stanceHeld: null, stanceUsed: null }

const pressed = (before: Buttons, now: Buttons, key: keyof Omit<Buttons, 'move'>) => now[key] && !before[key]
const released = (before: Buttons, now: Buttons, key: keyof Omit<Buttons, 'move'>) => !now[key] && before[key]

/** このコマのボタンを読んで、頼むこと (Command) を返す。player は今の体 (持ち替えの行き先・姿勢の行き先を決めるのに読む) */
export function read(before: Reading, now: Buttons, dt: number, player: Player): { reading: Reading; commands: Command[] } {
  const b = before.buttons
  const commands: Command[] = []
  if (now.move.x !== b.move.x || now.move.z !== b.move.z || now.walk !== b.walk) commands.push({ type: 'move', x: now.move.x, z: now.move.z, walk: now.walk })
  if (now.aim !== b.aim) commands.push({ type: 'aim', held: now.aim })
  // 押し始めに 1 回。フルオートなら、押したまま撃つ間隔ごとにまた撃つ (撃てるかは domain が決める)
  let fireHeld = before.fireHeld
  const spec = player.held === 'none' ? null : WEAPON_SPECS[player.held]
  if (pressed(b, now, 'fire')) {
    commands.push({ type: 'fire' })
    fireHeld = 0
  } else if (now.fire && fireHeld !== null) {
    fireHeld += dt
    if (spec?.kind === 'gun' && spec.auto && fireHeld >= spec.fireInterval) {
      commands.push({ type: 'fire' })
      fireHeld -= spec.fireInterval
    }
  } else if (!now.fire) fireHeld = null
  if (pressed(b, now, 'vault')) commands.push({ type: 'vault' })
  if (pressed(b, now, 'grab')) commands.push({ type: 'grabLadder' })
  if (pressed(b, now, 'reload')) commands.push({ type: 'reload' })
  if (pressed(b, now, 'weapon')) commands.push({ type: 'held', held: player.held === 'm4' ? 'none' : 'm4' })
  if (pressed(b, now, 'support')) commands.push({ type: 'held', held: player.held === 'grenade' ? 'm4' : 'grenade' })

  let stanceHeld = before.stanceHeld
  let stanceUsed = before.stanceUsed
  const moving = Math.hypot(now.move.x, now.move.z) > 0.05
  if (pressed(b, now, 'stance')) {
    stanceHeld = 0
    stanceUsed = null
  } else if (now.stance && stanceHeld !== null) {
    const held = stanceHeld + dt
    // 押し続けて STANCE_HOLD 秒を越えた時に 1 度だけ、動いていれば転がる (立ち・しゃがみから。転がれるかは domain が決める)。
    // 止まっていれば伏せる (伏せていれば立つ)
    if (!stanceUsed && held >= STANCE_HOLD) {
      if (moving && player.stance !== 'prone') {
        commands.push({ type: 'roll', down: true })
        stanceUsed = 'roll'
      } else {
        commands.push({ type: 'stance', stance: player.stance === 'prone' ? 'stand' : 'prone' })
        stanceUsed = 'stance'
      }
    }
    stanceHeld = held
  } else if (released(b, now, 'stance')) {
    if (stanceUsed === 'roll') commands.push({ type: 'roll', down: false })
    else if (stanceUsed === null) commands.push({ type: 'stance', stance: player.stance === 'stand' ? 'crouch' : player.stance === 'crouch' ? 'stand' : 'crouch' })
    stanceHeld = null
    stanceUsed = null
  }
  return { reading: { buttons: now, fireHeld, stanceHeld, stanceUsed }, commands }
}
