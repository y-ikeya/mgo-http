/**
 * 体。**状態 (動き・姿勢・持ち物・構え・残り・最中の動作・倒れているか) と、振る舞いを 1 つにまとめる** (Go の struct とメソッドの形)。
 *
 * - 中身は外から触れない (# の欄)。読むのは getter、変えるのはメソッドだけ。メソッドは**新しい体を返す** (元は変えない)
 * - 外では作れない (constructor は内側だけ)。湧く時は Body.spawn()。`{ ...body, act: null }` と書いても Body にならない
 * - 「今できること」は options() の 1 つの答え。外で canAim などを組み合わせて決まりを作らせない
 * - できるかどうかは rules.ts の表を引くだけ — 状況でできないこと (BLOCKED_BY)、それをするのに要ること (NEEDS)、
 *   物の決まり (USE・item.ts)。メソッドに if で決まりを書き足さない
 * - 断る時は、適用できる因子の中で駄目なものを全部返す (2026-12-30 本人「ローリング中かつ弾切れ、みたいに両方出したい」)。
 *   素手の時の残り・ロックのように、持っていない物の因子は適用しない
 *
 * 見た目 (どの型を流すか) はここでは決めない — それは presentation/viewmodel の仕事。
 * 決まりの表は rules.ts (棚の外に出さない)
 */
import { HELDS, fullAmmo, gunOf, kindOf, type Ammo, type Held, type ItemId, type Kind } from '../item'
import {
  AFTER,
  AIMABLE,
  BLOCKED_BY,
  CANCELLED_BY,
  DOWN_HEAD_HEIGHT,
  FALLBACK_GAIT,
  GAITS_BY_STANCE,
  ENTERED_BY_ACT,
  HEAD_HEIGHT,
  NEEDS,
  NO_RUN,
  USE,
  type Doing,
  type ChangeKey,
  type RuleId,
  type Situation,
} from './rules'
import { STANCES, type Act, type Down, type Event, type Gait, type Stance } from './types'

/** 体が自分で変える所 (動き・姿勢・持ち物・構え)。ぶら下がるへは変えられない (動作でだけ入る、ENTERED_BY_ACT) */
export type Change = Partial<{ gait: Gait; stance: Stance; held: Held; aiming: boolean }>

/** 出来事を試した答え。**できたら後の体、できなければ駄目だった決まり全部** (explain の notes と同じく複数) */
export type Outcome =
  | { readonly ok: true; readonly body: Body; readonly event: Event; readonly notes: readonly Note[] }
  | { readonly ok: false; readonly rules: readonly RuleId[] }

/**
 * 体を変えた時の注記。**断った (頼んだ所を変えなかった)** か、**変えた (決まりに合わせて別の値にした)** か
 */
export interface Note {
  readonly rule: RuleId
  readonly effect: 'refused' | 'adjusted'
  /** どの所の話か (自分で変える所の話でなければ無い。例: リロードが止まった) */
  readonly key?: ChangeKey
}

/** 自分で変えた答え */
export interface Changed {
  readonly body: Body
  readonly notes: readonly Note[]
}

/** 今できること。**画面はこれを写すだけ** (押せる・押せないを自分で組み立てない) */
export interface Options {
  /** 選べる動き */
  readonly gaits: readonly Gait[]
  /** 選べる姿勢 (変えられなければ空) */
  readonly stances: readonly Stance[]
  /** 持ち替えられる物 (同上) */
  readonly helds: readonly Held[]
  /** 構えられるか */
  readonly aim: boolean
  /** 構えを解けるか */
  readonly unaim: boolean
  /** 持っている物を使えるか (撃つ・投げる)。使うと何が起きるか (素手なら null) */
  readonly use: { readonly can: boolean; readonly event: Event } | null
  readonly roll: boolean
  readonly reload: boolean
  readonly vault: boolean
  readonly vaultUp: boolean
  readonly hang: boolean
  readonly climb: boolean
  readonly drop: boolean
  readonly standUp: boolean
  /** 吹き飛ばされ得るか (倒れていなければ、何をしていても) */
  readonly blast: boolean
  /** 死に得るか (死んでいなければ、何をしていても。倒れていても) */
  readonly die: boolean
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
  readonly down: Down
  /** 最中の動作が始まってからの時間 (秒)。リロードだけが数える (tick) */
  readonly elapsed: number
  /** このリロードで弾が移ったか */
  readonly loaded: boolean
}

const QUIET = { elapsed: 0, loaded: false } as const

export class Body {
  readonly #s: State

  private constructor(state: State) {
    this.#s = settle(state)
  }

  /** できた出来事の答え (constructor は内側だけなので、ここで作る) */
  static #done(state: State, event: Event, notes: readonly Note[] = []): Outcome {
    return { ok: true, body: new Body(state), event, notes }
  }

  /** 湧いた時の体。立って止まり、M4 を持ち、物は満杯 */
  static spawn(): Body {
    return new Body({ gait: 'still', stance: 'stand', held: 'm4', aiming: false, ammo: fullAmmo(), act: null, down: 'none', ...QUIET })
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
  /** 倒れているか */
  get down(): Down {
    return this.#s.down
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
  /** 判定の頭の高さ (m)。姿勢 (と倒れているか) だけで決まり、構えでは変わらない */
  get headHeight(): number {
    return this.#s.down === 'none' ? HEAD_HEIGHT[this.#s.stance] : DOWN_HEAD_HEIGHT
  }

  /** 今できること。**できない所の理由は、試せば分かる** (explain の notes・各出来事の rules) */
  options(): Options {
    const s = this.#s
    const free = (d: Doing) => blockedRules(s, d).length === 0
    const kind = this.kind
    return {
      gaits: free('gait') ? GAITS_BY_STANCE[s.stance] : [],
      stances: free('stance') ? STANCES.filter((st) => !ENTERED_BY_ACT[st]) : [],
      helds: free('held') ? HELDS : [],
      aim: free('aiming') && canAim(s.held),
      unaim: free('aiming'),
      use: kind === null ? null : { can: this.use().ok, event: USE[kind].event },
      roll: this.roll().ok,
      reload: this.reload().ok,
      vault: this.vault(false).ok,
      vaultUp: this.vault(true).ok,
      hang: this.hang().ok,
      climb: this.climb().ok,
      drop: this.drop().ok,
      standUp: this.standUp().ok,
      blast: this.blast().ok,
      die: this.die().ok,
    }
  }

  // ── 変える (新しい体を返す) ──

  /** 自分で変える。**できない状況の所は無視する。できない組み合わせになったら、動きの方を落とす** */
  change(change: Change): Body {
    return this.explain(change).body
  }

  /** change と同じ。断った・変えた所を、決まりの名前付きで返す */
  explain(change: Change): Changed {
    const s = this.#s
    const notes: Note[] = []
    let next: State = s
    for (const [key, value] of Object.entries(change) as [ChangeKey, unknown][]) {
      if (value === undefined || s[key] === value) continue
      const rules = [
        ...blockedRules(s, key),
        ...(key === 'stance' && ENTERED_BY_ACT[value as Stance] ? [ENTERED_BY_ACT[value as Stance] as RuleId] : []),
      ]
      if (rules.length > 0) {
        for (const rule of rules) notes.push({ rule, effect: 'refused', key })
        continue
      }
      next = { ...next, [key]: value }
      // 持ち替えるとリロードは止まる (弾が移る位置の前なら移らない)
      const cancelled = cancels(next, key)
      if (cancelled) {
        notes.push(cancelled.note)
        next = cancelled.state
      }
    }
    const settled = settleExplained(next)
    return { body: new Body(settled.state), notes: [...notes, ...settled.notes] }
  }

  /**
   * 持っている物を使う (撃つ・投げる)。**持っていること × 体の状態 × 残り** の積で、駄目な因子は全部返す。
   * 素手なら残りの因子は無い (持っていない物の残りは見ない)。将来、銃のロックも物の因子としてここに足す
   */
  use(): Outcome {
    const s = this.#s
    const kind = this.kind
    const blocked = blockedRules(s, 'use')
    if (kind === null) return refuse(['unarmed-no-use', ...blocked])
    const id = s.held as ItemId
    const rule = USE[kind]
    const ammo = s.ammo[id]
    const rules = [...blocked, ...(rule.needsAim && !s.aiming ? ['needs-aim' as const] : []), ...(ammo.inHand <= 0 ? ['empty' as const] : [])]
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, ammo: { ...s.ammo, [id]: { ...ammo, inHand: ammo.inHand - 1 } }, act: rule.act, ...QUIET }, rule.event)
  }

  /** リロードを始める。**銃であること × 体の状態 × 弾倉と予備** の積で、駄目な因子は全部返す */
  reload(): Outcome {
    const s = this.#s
    const gun = gunOf(s.held)
    const blocked = blockedRules(s, 'reload')
    if (gun === null) return refuse(['reload-not-gun', ...blocked])
    const ammo = s.ammo[s.held as ItemId]
    const rules = [
      ...blocked,
      ...(ammo.inHand >= gun.magazine ? ['magazine-full' as const] : []),
      ...(ammo.reserve <= 0 ? ['no-reserve' as const] : []),
    ]
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act: 'reload', ...QUIET }, 'reload')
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
      return { body: new Body({ ...s, ammo, act: null, ...QUIET }), events }
    }
    return { body: new Body({ ...s, ammo, elapsed, loaded }), events }
  }

  /** 転がる。**伏せたまま・構えたまま・できない状況では転がれない。リロードの間なら、リロードは止まる** */
  roll(): Outcome {
    const s = this.#s
    const rules = check(s, 'roll')
    if (rules.length > 0) return refuse(rules)
    const cancelled = cancels(s, 'roll')
    return Body.#done({ ...(cancelled?.state ?? s), act: 'roll', ...QUIET }, 'roll', cancelled ? [cancelled.note] : [])
  }

  /** 跳び越える (up: 上へ乗り越える)。**立ち・しゃがみから、構えていない時だけ** (mgo の movesTable と同じ) */
  vault(up: boolean): Outcome {
    const s = this.#s
    const rules = check(s, 'vault')
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act: up ? 'vaultUp' : 'vault', ...QUIET }, up ? 'vaultUp' : 'vault')
  }

  /**
   * 縁にぶら下がる。**立ち・しゃがみから**。構えは解ける (手は縁に掛かる)。
   * **まず縁から体を落として手を掛ける (grab)** — 重心が落ちきるまでの一度きりの動作で、その間は何もできない
   * (2026-12-29 本人「ぶら下がる時に重心が下に落ちてない」)。終わるとぶら下がって待つ
   */
  hang(): Outcome {
    const s = this.#s
    const rules = check(s, 'hang')
    if (rules.length > 0) return refuse(rules)
    // 構えは解け、動きは止まる (両手は縁に掛かる。動くのは横へだけ)
    const notes: Note[] = [
      ...(s.aiming ? [{ rule: 'hanging', effect: 'adjusted', key: 'aiming' } as const] : []),
      ...(s.gait !== 'still' ? [{ rule: 'hanging', effect: 'adjusted', key: 'gait' } as const] : []),
    ]
    return Body.#done({ ...s, stance: 'hang', aiming: false, gait: 'still', act: 'grab', ...QUIET }, 'hang', notes)
  }

  /** (ぶら下がりから) 登る。終わるとしゃがむ */
  climb(): Outcome {
    return this.leaveHang('climb')
  }

  /** (ぶら下がりから) 手を離す。終わると立つ */
  drop(): Outcome {
    return this.leaveHang('drop')
  }

  private leaveHang(act: 'climb' | 'drop'): Outcome {
    const s = this.#s
    const rules = check(s, 'climb')
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act, ...QUIET }, act)
  }

  /**
   * 吹き飛ばされて倒れる (爆風など)。**何をしていても、途中でも倒れる** — 外からの出来事なので表を引かない
   * (2026-12-29 本人)。**倒れている間 (起き上がる途中も) と死んでいる時は何も起きない** (mgo の knockDown と同じ)。
   * 倒れると伏せと同じ低さ・止まる・構えは解ける
   */
  blast(): Outcome {
    const s = this.#s
    if (s.down !== 'none') return refuse([s.down])
    return Body.#done({ ...s, down: 'downed', stance: 'prone', gait: 'still', aiming: false, act: null, ...QUIET }, 'knocked', interrupted(s))
  }

  /**
   * 死ぬ。**何をしていても、途中でも**。死んだ時の姿勢はそのまま (見た目が倒れ方を選ぶ)。
   * **ぶら下がっていたら落ちて伏せ** (縁に掛かったまま死んでいることはない)
   */
  die(): Outcome {
    const s = this.#s
    if (s.down === 'dead') return refuse(['dead'])
    const stance: Stance = s.stance === 'hang' ? 'prone' : s.stance
    return Body.#done({ ...s, stance, down: 'dead', gait: 'still', aiming: false, act: null, ...QUIET }, 'died', interrupted(s))
  }

  /** 起き上がる (倒れている時だけ)。途中では止められず、終わると立つ */
  standUp(): Outcome {
    const s = this.#s
    const rules = check(s, 'standUp')
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act: 'standUp', ...QUIET }, 'standUp')
  }

  /**
   * 最中の動作が終わった (型が流れ終わった)。動作ごとの後の姿勢 (AFTER) になる。起き上がりが終われば倒れていない。
   * **リロードは終えない** — リロードの長さと弾が移る時は domain が持つ (tick)。型の終わりで終えると弾が移らないまま終わる。
   * **構えはそのまま** — 投げ終わりに構え直すか (ボタンを押したままか・残りがあるか) は
   * 操作の方針なので application が決める (2026-12-29 本人「残弾 0 なら振りかぶらない、は domain じゃない」)
   */
  finish(): Body {
    const s = this.#s
    if (s.act === null || s.act === 'reload') return this
    const stance = AFTER[s.act] ?? s.stance
    const down: Down = s.act === 'standUp' ? 'none' : s.down
    return new Body({ ...s, stance, down, act: null, ...QUIET })
  }
}

// ── 内側の問い (棚の外に出さない) ──

const refuse = (rules: readonly RuleId[]): Outcome => ({ ok: false, rules: [...new Set(rules)] })

/** 今の状況 (最中の動作・ぶら下がり・倒れている・死んでいる) */
function situationsOf(s: State): Situation[] {
  const out: Situation[] = []
  if (s.down === 'dead') out.push('dead')
  if (s.down === 'downed') out.push('downed')
  if (s.stance === 'hang') out.push('hanging')
  if (s.act !== null) out.push(s.act)
  return out
}

/** その状況でできない決まり全部。**止められる動作を止めることは、できないことにしない** */
function blockedRules(s: State, doing: Doing): RuleId[] {
  const rules: RuleId[] = []
  for (const situation of situationsOf(s)) {
    if (s.act === situation && CANCELLED_BY[s.act]?.includes(doing)) continue
    const row = BLOCKED_BY[situation]
    if (row.blocks.includes(doing) && !rules.includes(row.rule)) rules.push(row.rule)
  }
  return rules
}

/** それをするのに要ること (NEEDS) で足りない決まり全部 */
function lackingRules(s: State, doing: Doing): RuleId[] {
  const rules: RuleId[] = []
  for (const need of NEEDS[doing] ?? []) {
    if (need.stances && !need.stances.includes(s.stance)) rules.push(need.rule)
    if (need.aiming !== undefined && s.aiming !== need.aiming) rules.push(need.rule)
    if (need.down !== undefined && s.down !== need.down) rules.push(need.rule)
  }
  return rules
}

/** できない決まり全部。状況 (BLOCKED_BY) を先に、要ること (NEEDS) を後に並べる (順序は表示のためだけ) */
function check(s: State, doing: Doing): RuleId[] {
  return [...blockedRules(s, doing), ...lackingRules(s, doing)]
}

/** そのことで止まる動作があれば止める (リロード) */
function cancels(s: State, doing: Doing): { state: State; note: Note } | null {
  if (s.act === null || !CANCELLED_BY[s.act]?.includes(doing)) return null
  return { state: { ...s, act: null, ...QUIET }, note: { rule: 'reload-cancelled', effect: 'adjusted' } }
}

/** 吹き飛ばされて途中で終わったこと */
function interrupted(s: State): Note[] {
  return s.act !== null || s.stance === 'hang' ? [{ rule: 'interrupted', effect: 'adjusted' }] : []
}

function canAim(held: Held): boolean {
  const kind = kindOf(held)
  return kind !== null && AIMABLE.includes(kind)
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
    notes.push({ rule: NO_RUN[s.stance] ?? 'prone-no-run', effect: 'adjusted', key: 'gait' })
    gait = FALLBACK_GAIT
  }
  return { state: { ...s, aiming, gait }, notes }
}

