/**
 * 出来事。**撃つ・投げる・転がる。できるかと、した後の体。**
 *
 * 撃つは一瞬 (体の最中の動作は変わらない)。投げる・転がるは最中の動作 (Body.act) が始まり、
 * 見た目が終わりを知らせたら finish で終わる。どの型を流すかは viewmodel が決める
 */
import { fullAmmo, kindOf, type ItemId } from '../item/item'
import { settle, type Act, type Body } from './body'

/** 起きた出来事 (見た目と音の手掛かり) */
export type Event = 'shot' | 'throw' | 'roll'

export interface Outcome {
  readonly body: Body
  readonly event: Event
}

// ── 決まりの表 ──────────────────────────────────────────────

/**
 * 物の種類ごとの「使う」。銃は撃つ (構えていなくても腰で撃てる)、投げる物は **振りかぶっている時だけ** 投げる
 * (構える → 投擲、2026-12-29 本人)
 */
const USE = {
  gun: { event: 'shot', needsAim: false, act: null },
  throwable: { event: 'throw', needsAim: true, act: 'throw' },
} as const satisfies Record<string, { event: Event; needsAim: boolean; act: Act | null }>

/** 転がれない姿勢。**伏せたまま前へは転がれない** (伏せの転がりは横への寝返りで、別の動き) */
const NO_ROLL_STANCES: readonly Body['stance'][] = ['prone']

// ── 出来事 ──────────────────────────────────────────────────

/** 持っている物を使う (撃つ・投げる)。できなければ null。**最中の動作の間はできない。残りが無ければできない** */
export function use(body: Body): Outcome | null {
  const kind = kindOf(body.held)
  if (kind === null || body.act !== null) return null
  const id = body.held as ItemId
  const rule = USE[kind]
  if (rule.needsAim && !body.aiming) return null
  if (body.ammo[id] <= 0) return null
  return { body: { ...body, ammo: { ...body.ammo, [id]: body.ammo[id] - 1 }, act: rule.act }, event: rule.event }
}

/** 転がる。できなければ null。**構えたまま・伏せたまま・最中の動作の間は転がれない** */
export function roll(body: Body): Outcome | null {
  if (body.act !== null || body.aiming || NO_ROLL_STANCES.includes(body.stance)) return null
  return { body: { ...body, act: 'roll' }, event: 'roll' }
}

/**
 * 最中の動作が終わった。**投げ終わりは、構えのボタンを押したままで残りがあれば、また振りかぶる** —
 * 投げたら構えが解ける、とは限らない (2026-12-29 本人)
 */
export function finish(body: Body): Body {
  if (body.act === null) return body
  const id = body.held === 'none' ? null : body.held
  const left = id !== null && body.ammo[id] > 0
  return settle({ ...body, act: null, aiming: body.aiming && (body.act !== 'throw' || left) })
}

/** 物を満杯に戻す (補充) */
export function restock(body: Body): Body {
  return { ...body, ammo: fullAmmo() }
}
