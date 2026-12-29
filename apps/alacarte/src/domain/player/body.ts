/**
 * 体。**状態 (動き・姿勢・持ち物・構え・残り・最中の動作) と、振る舞いを 1 つにまとめる** (Go の struct とメソッドの形)。
 *
 * - 中身は外から触れない (# の欄)。読むのは getter、変えるのはメソッドだけ。メソッドは**新しい体を返す** (元は変えない)
 * - 外では作れない (constructor は内側だけ)。湧く時は Body.spawn()。`{ ...body, act: null }` と書いても Body にならない
 * - 「今できること」は options() の 1 つの答え。外で canAim などを組み合わせて決まりを作らせない
 *
 * 見た目 (どの型を流すか) はここでは決めない — それは presentation/viewmodel の仕事。
 * 決まりの表は rules.ts (棚の外に出さない)
 */
import { HELDS, fullAmmo, kindOf, type Ammo, type Held, type ItemId, type Kind } from '../item'
import {
  AIMABLE,
  FALLBACK_GAIT,
  GAITS,
  GAITS_BY_STANCE,
  HEAD_HEIGHT,
  LOCKED_WHILE,
  NO_ROLL_STANCES,
  NOT_WHILE_AIMING,
  STANCES,
  USE,
  type InputKey,
} from './rules'
import type { Act, Event, Gait, Stance } from './types'

/** 入力で変えられる所 (スティック・姿勢・持ち替え・構えのボタン) */
export type Input = Partial<{ gait: Gait; stance: Stance; held: Held; aiming: boolean }>

/** 出来事が起きた後の体 */
export interface Outcome {
  readonly body: Body
  readonly event: Event
}

/** 今できること。**画面はこれを写すだけ** (押せる・押せないを自分で組み立てない) */
export interface Options {
  /** 選べる動き */
  readonly gaits: readonly Gait[]
  /** 選べる姿勢 (最中の動作で変えられなければ空) */
  readonly stances: readonly Stance[]
  /** 持ち替えられる物 (同上) */
  readonly helds: readonly Held[]
  /** 構えられるか */
  readonly aim: boolean
  /** 構えを解けるか */
  readonly unaim: boolean
  /** 持っている物を使えるか (撃つ・投げる)。使うと何が起きるか (素手なら null) */
  readonly use: { readonly can: boolean; readonly event: Event } | null
  /** 転がれるか */
  readonly roll: boolean
}

interface State {
  readonly gait: Gait
  readonly stance: Stance
  readonly held: Held
  readonly aiming: boolean
  readonly ammo: Ammo
  readonly act: Act | null
}

export class Body {
  readonly #s: State

  private constructor(state: State) {
    this.#s = settle(state)
  }

  /** 湧いた時の体。立って止まり、M4 を持ち、物は満杯 */
  static spawn(): Body {
    return new Body({ gait: 'still', stance: 'stand', held: 'm4', aiming: false, ammo: fullAmmo(), act: null })
  }

  // ── 読む ──

  get gait(): Gait {
    return this.#s.gait
  }
  get stance(): Stance {
    return this.#s.stance
  }
  get held(): Held {
    return this.#s.held
  }
  /** 持っている物の種類 (素手なら null) */
  get kind(): Kind | null {
    return kindOf(this.#s.held)
  }
  /**
   * 構えているか (構えのボタンを押している)。銃なら狙う、投げる物なら振りかぶる。
   * **投げている最中も、押したままなら true のまま** — 投げ終わりに残りがあれば、また振りかぶる (finish)
   */
  get aiming(): boolean {
    return this.#s.aiming
  }
  /** 最中の動作 (無ければ null) */
  get act(): Act | null {
    return this.#s.act
  }
  /** 持っている物の残り (素手なら null) */
  get left(): number | null {
    return this.#s.held === 'none' ? null : this.#s.ammo[this.#s.held]
  }
  /** 判定の頭の高さ (m)。姿勢だけで決まり、構えでは変わらない */
  get headHeight(): number {
    return HEAD_HEIGHT[this.#s.stance]
  }

  /** 今できること */
  options(): Options {
    const s = this.#s
    const locked = (key: InputKey) => s.act !== null && LOCKED_WHILE[s.act].includes(key)
    const kind = this.kind
    return {
      gaits: gaitsOf(s),
      stances: locked('stance') ? [] : STANCES,
      helds: locked('held') ? [] : HELDS,
      aim: !locked('aiming') && canAim(s.held),
      unaim: !locked('aiming'),
      use: kind === null ? null : { can: this.use() !== null, event: USE[kind].event },
      roll: this.roll() !== null,
    }
  }

  // ── 変える (新しい体を返す) ──

  /** 入力で変える。**最中の動作で変えられない所は無視する。できない組み合わせになったら、動きの方を落とす** */
  change(input: Input): Body {
    const s = this.#s
    const allowed = Object.fromEntries(
      Object.entries(input).filter(([key]) => s.act === null || !LOCKED_WHILE[s.act].includes(key as InputKey)),
    )
    return new Body({ ...s, ...allowed })
  }

  /** 持っている物を使う (撃つ・投げる)。できなければ null。**最中の動作の間・残りが無い時はできない** */
  use(): Outcome | null {
    const s = this.#s
    const kind = this.kind
    if (kind === null || s.act !== null) return null
    const id = s.held as ItemId
    const rule = USE[kind]
    if (rule.needsAim && !s.aiming) return null
    if (s.ammo[id] <= 0) return null
    return { body: new Body({ ...s, ammo: { ...s.ammo, [id]: s.ammo[id] - 1 }, act: rule.act }), event: rule.event }
  }

  /** 転がる。できなければ null。**構えたまま・伏せたまま・最中の動作の間は転がれない** */
  roll(): Outcome | null {
    const s = this.#s
    if (s.act !== null || s.aiming || NO_ROLL_STANCES.includes(s.stance)) return null
    return { body: new Body({ ...s, act: 'roll' }), event: 'roll' }
  }

  /**
   * 最中の動作が終わった。**投げ終わりは、構えのボタンを押したままで残りがあれば、また振りかぶる** —
   * 投げたら構えが解ける、とは限らない (2026-12-29 本人)
   */
  finish(): Body {
    const s = this.#s
    if (s.act === null) return this
    const left = (this.left ?? 0) > 0
    return new Body({ ...s, act: null, aiming: s.aiming && (s.act !== 'throw' || left) })
  }

  /** 物を満杯に戻す (補充) */
  restock(): Body {
    return new Body({ ...this.#s, ammo: fullAmmo() })
  }
}

// ── 内側の問い (棚の外に出さない) ──

function canAim(held: Held): boolean {
  const kind = kindOf(held)
  return kind !== null && AIMABLE.includes(kind)
}

function gaitsOf(s: Pick<State, 'stance' | 'aiming'>): readonly Gait[] {
  const gaits = GAITS_BY_STANCE[s.stance]
  return s.aiming ? gaits.filter((g) => !NOT_WHILE_AIMING.includes(g)) : gaits
}

/** 決まりに合わせる。持てない構えは解き、できない動きは落とす。**体を作る時は必ず通る** (constructor) */
function settle(s: State): State {
  const aiming = s.aiming && canAim(s.held)
  const gait = gaitsOf({ ...s, aiming }).includes(s.gait) ? s.gait : FALLBACK_GAIT
  return { ...s, aiming, gait }
}

export { GAITS, STANCES }
