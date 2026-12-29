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
import { HELDS, fullAmmo, gunOf, kindOf, type Ammo, type Held, type ItemId, type Kind } from '../item'
import {
  AIMABLE,
  BUSY,
  FALLBACK_GAIT,
  GAITS,
  GAITS_BY_STANCE,
  HEAD_HEIGHT,
  INTERRUPTIBLE,
  LOCKED_WHILE,
  NO_ROLL_STANCES,
  STANCES,
  USE,
  type InputKey,
  type RuleId,
} from './rules'
import type { Act, Event, Gait, Stance } from './types'

/** 入力で変えられる所 (スティック・姿勢・持ち替え・構えのボタン) */
export type Input = Partial<{ gait: Gait; stance: Stance; held: Held; aiming: boolean }>

/** 出来事を試した答え。**できたら後の体、できなければどの決まりで断ったか** */
export type Outcome =
  | { readonly ok: true; readonly body: Body; readonly event: Event; readonly notes: readonly Note[] }
  | { readonly ok: false; readonly rule: RuleId }

/**
 * 入力で体を変えた時の注記。**断った (頼んだ所を変えなかった)** か、**変えた (決まりに合わせて別の値にした)** か
 */
export interface Note {
  readonly rule: RuleId
  readonly effect: 'refused' | 'adjusted'
  /** どの所の話か (入力の所でなければ無い。例: リロードが止まった) */
  readonly key?: InputKey
}

/** 入力で変えた答え */
export interface Changed {
  readonly body: Body
  readonly notes: readonly Note[]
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
  /** リロードできるか */
  readonly reload: boolean
}

/** 時間を進めた答え。その間に起きた出来事 (弾が移った・リロードが終わった) */
export interface Ticked {
  readonly body: Body
  readonly events: readonly Event[]
}

interface State {
  readonly gait: Gait
  readonly stance: Stance
  readonly held: Held
  readonly aiming: boolean
  readonly ammo: Ammo
  readonly act: Act | null
  /** 最中の動作が始まってからの時間 (秒)。リロードだけが数える (tick) */
  readonly elapsed: number
  /** このリロードで弾が移ったか */
  readonly loaded: boolean
}

export class Body {
  readonly #s: State

  private constructor(state: State) {
    this.#s = settle(state)
  }

  /** 湧いた時の体。立って止まり、M4 を持ち、物は満杯 */
  static spawn(): Body {
    return new Body({ gait: 'still', stance: 'stand', held: 'm4', aiming: false, ammo: fullAmmo(), act: null, elapsed: 0, loaded: false })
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
   * 投げている最中も変えられる (ボタンを離せる)。投げ終わりにどうするかは application の方針
   */
  get aiming(): boolean {
    return this.#s.aiming
  }
  /** 最中の動作 (無ければ null) */
  get act(): Act | null {
    return this.#s.act
  }
  /** 持っている物の残り (手元。銃は弾倉の中。素手なら null) */
  get left(): number | null {
    return this.#s.held === 'none' ? null : this.#s.ammo[this.#s.held].inHand
  }
  /** 持っている銃の予備 (銃でなければ null) */
  get reserve(): number | null {
    return gunOf(this.#s.held) === null ? null : this.#s.ammo[this.#s.held as ItemId].reserve
  }
  /** 最中の動作の長さ (秒)。domain が長さを持つ動作 (リロード) だけ。ほかは見た目の型の長さで決まるので null */
  get actLength(): number | null {
    return this.#s.act === 'reload' ? (gunOf(this.#s.held)?.reload ?? null) : null
  }
  /** 判定の頭の高さ (m)。姿勢だけで決まり、構えでは変わらない */
  get headHeight(): number {
    return HEAD_HEIGHT[this.#s.stance]
  }

  /** 今できること。**できない所の理由は、試せば分かる** (change の notes・use / roll の rule) */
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
      use: kind === null ? null : { can: this.use().ok, event: USE[kind].event },
      roll: this.roll().ok,
      reload: this.reload().ok,
    }
  }

  // ── 変える (新しい体を返す) ──

  /** 入力で変える。**最中の動作で変えられない所は無視する。できない組み合わせになったら、動きの方を落とす** */
  change(input: Input): Body {
    return this.explain(input).body
  }

  /** change と同じ。断った・変えた所を、決まりの名前付きで返す */
  explain(input: Input): Changed {
    const s = this.#s
    const notes: Note[] = []
    const allowed: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(input) as [InputKey, unknown][]) {
      if (value === undefined) continue
      if (s.act !== null && LOCKED_WHILE[s.act].includes(key)) {
        // 同じ値を頼んだだけなら断ったことにしない
        if (s[key] !== value) notes.push({ rule: BUSY[s.act], effect: 'refused', key })
      } else allowed[key] = value
    }
    // 持ち替えるとリロードは止まる (弾が移る位置の前なら移らない)
    let next = { ...s, ...allowed } as State
    if (s.act === 'reload' && next.held !== s.held) {
      notes.push({ rule: 'reload-cancelled', effect: 'adjusted' })
      next = { ...next, act: null, elapsed: 0, loaded: false }
    }
    const settled = settleExplained(next)
    return { body: new Body(settled.state), notes: [...notes, ...settled.notes] }
  }

  /** 持っている物を使う (撃つ・投げる)。**最中の動作の間・残りが無い時はできない** */
  use(): Outcome {
    const s = this.#s
    const kind = this.kind
    if (kind === null) return { ok: false, rule: 'unarmed-no-use' }
    if (s.act !== null) return { ok: false, rule: BUSY[s.act] }
    const id = s.held as ItemId
    const rule = USE[kind]
    if (rule.needsAim && !s.aiming) return { ok: false, rule: 'throw-needs-aim' }
    const ammo = s.ammo[id]
    if (ammo.inHand <= 0) return { ok: false, rule: 'empty' }
    const body = new Body({ ...s, ammo: { ...s.ammo, [id]: { ...ammo, inHand: ammo.inHand - 1 } }, act: rule.act, elapsed: 0 })
    return { ok: true, body, event: rule.event, notes: [] }
  }

  /** リロードを始める。**銃だけ・弾倉が満杯でない・予備がある・最中の動作の間でない時** */
  reload(): Outcome {
    const s = this.#s
    const gun = gunOf(s.held)
    if (gun === null) return { ok: false, rule: 'reload-not-gun' }
    if (s.act !== null) return { ok: false, rule: BUSY[s.act] }
    const ammo = s.ammo[s.held as ItemId]
    if (ammo.inHand >= gun.magazine) return { ok: false, rule: 'magazine-full' }
    if (ammo.reserve <= 0) return { ok: false, rule: 'no-reserve' }
    return { ok: true, body: new Body({ ...s, act: 'reload', elapsed: 0, loaded: false }), event: 'reload', notes: [] }
  }

  /**
   * 時間を進める (秒)。**リロードは、弾が移る位置を過ぎたら弾倉へ移し、長さに届いたら終わる。**
   * 移すのは「弾倉の空いている分」と「予備」の少ない方だけ (装弾数を超えない・予備は 0 未満にならない)
   */
  tick(dt: number): Ticked {
    const s = this.#s
    const gun = gunOf(s.held)
    if (s.act !== 'reload' || gun === null) return { body: this, events: [] }
    const events: Event[] = []
    const elapsed = s.elapsed + dt
    let { ammo, loaded } = s
    if (!loaded && elapsed >= gun.loadsAt * gun.reload) {
      const id = s.held as ItemId
      const now = ammo[id]
      const moved = Math.min(gun.magazine - now.inHand, now.reserve)
      ammo = { ...ammo, [id]: { inHand: now.inHand + moved, reserve: now.reserve - moved } }
      loaded = true
      events.push('loaded')
    }
    if (elapsed >= gun.reload) {
      events.push('reloaded')
      return { body: new Body({ ...s, ammo, act: null, elapsed: 0, loaded: false }), events }
    }
    return { body: new Body({ ...s, ammo, elapsed, loaded }), events }
  }

  /** 転がる。**構えたまま・伏せたまま・最中の動作の間は転がれない** */
  roll(): Outcome {
    const s = this.#s
    // 止められる動作 (リロード) の間は転がれる。リロードは止まる
    const interrupts = s.act !== null && INTERRUPTIBLE.includes(s.act)
    if (s.act !== null && !interrupts) return { ok: false, rule: BUSY[s.act] }
    if (NO_ROLL_STANCES.includes(s.stance)) return { ok: false, rule: 'no-roll-prone' }
    if (s.aiming) return { ok: false, rule: 'no-roll-aiming' }
    const notes: Note[] = interrupts ? [{ rule: 'reload-cancelled', effect: 'adjusted' }] : []
    return { ok: true, body: new Body({ ...s, act: 'roll', elapsed: 0, loaded: false }), event: 'roll', notes }
  }

  /**
   * 最中の動作が終わった。**構えはそのまま** — 投げ終わりに構え直すか (ボタンを押したままか・残りがあるか) は
   * 操作の方針なので application が決める (2026-12-29 本人「残弾 0 なら振りかぶらない、は domain じゃない」)
   */
  finish(): Body {
    if (this.#s.act === null) return this
    return new Body({ ...this.#s, act: null, elapsed: 0, loaded: false })
  }

  /** 物を満杯に戻す (補充。予備も) */
  restock(): Body {
    return new Body({ ...this.#s, ammo: fullAmmo() })
  }
}

// ── 内側の問い (棚の外に出さない) ──

function canAim(held: Held): boolean {
  const kind = kindOf(held)
  return kind !== null && AIMABLE.includes(kind)
}

function gaitsOf(s: Pick<State, 'stance'>): readonly Gait[] {
  return GAITS_BY_STANCE[s.stance]
}

/** 決まりに合わせる。持てない構えは解き、できない動きは落とす。**体を作る時は必ず通る** (constructor) */
function settle(s: State): State {
  return settleExplained(s).state
}

/** settle と同じ。合わせた所を、決まりの名前付きで返す */
function settleExplained(s: State): { state: State; notes: Note[] } {
  const notes: Note[] = []
  const aiming = s.aiming && canAim(s.held)
  if (s.aiming && !aiming) notes.push({ rule: 'unarmed-no-aim', effect: 'adjusted', key: 'aiming' })
  let gait = s.gait
  if (!GAITS_BY_STANCE[s.stance].includes(gait)) {
    notes.push({ rule: 'prone-no-run', effect: 'adjusted', key: 'gait' })
    gait = FALLBACK_GAIT
  }
  return { state: { ...s, aiming, gait }, notes }
}

export { GAITS, STANCES }
