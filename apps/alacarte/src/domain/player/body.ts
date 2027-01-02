/**
 * 体。**状態 (動き・姿勢・手に持っている物の種類・構え・最中の動作・倒れているか) と、振る舞いを 1 つにまとめる**
 * (Go の struct とメソッドの形)。
 *
 * - 中身は外から触れない (# の欄)。読むのは getter、変えるのはメソッドだけ。メソッドは**新しい体を返す** (元は変えない)
 * - 外では作れない (constructor は内側だけ)。湧く時は Body.spawn(種類)。`{ ...body, act: null }` と書いても Body にならない
 * - **物の名前 (M4 など) は知らない。手に持っている物の種類 (撃つ物・投げる物・素手) だけを持つ** — 体の振る舞いが
 *   変わるのは種類だけだから。どの物を持っているか・何を持って湧くかは Player と application (2026-12-30 本人)
 * - 「今できること」の最終の答えは Player.options() の 1 つ。ここは体側の因子だけを答える
 * - 残り (ammo) は持たない。残りは武器 (domain/player/weapon.ts) が持ち、合わせるのは Player (2026-12-30 本人)
 * - できるかどうかは rules.ts の表を引くだけ — 状況でできないこと (BLOCKED_BY)、それをするのに要ること (NEEDS)、
 *   使う時の体の因子 (USE)。メソッドに if で決まりを書き足さない
 * - 断る時は、適用できる因子の中で駄目なものを全部返す (2026-12-30 本人「ローリング中かつ弾切れ、みたいに両方出したい」)。
 *   素手の時の残り・ロックのように、持っていない物の因子は適用しない
 *
 * 見た目 (どの型を流すか) はここでは決めない — それは presentation/viewmodel の仕事。
 * 決まりの表は rules.ts (ディレクトリの外に出さない)
 */
import type { Kind } from '../weapon'
import type { WeaponRuleId } from './weapon'
import {
  AFTER,
  AIMABLE,
  CANCELLED_BY,
  DOWN_HEAD_HEIGHT,
  ENTERED_BY_ACT,
  FALLBACK_GAIT,
  LIFE_MAX,
  GAITS_BY_STANCE,
  HEAD_HEIGHT,
  ACT_MOTION,
  AIM_SPEED_SCALE,
  CLIMB_SPEED,
  MOVE_SPEED,
  type ActMotion,
  NO_RUN,
  STAMINA,
  USE,
  blockedRules,
  checkEnds,
  checkRules,
  fallDamage,
  gripLimit,
  situationsOf,
  STANCE_ACTS,
  type BodyRuleId,
  type ChangeKey,
  type Doing,
  FALL,
} from './rules'
import type { Act, Down, Event, Gait, LadderEnd, Stance } from './types'

/**
 * 体が自分で変える所 (動き・姿勢・持ち替え・構え)。ぶら下がるへは変えられない (動作でだけ入る、ENTERED_BY_ACT)。
 * **held は「持ち替える。持つ物の種類はこれ」** — 同じ種類の物への持ち替えでも持ち替え (転がっている最中なら断る・リロードは止まる)
 */
export type BodyChange = Partial<{ gait: Gait; stance: Stance; held: Kind | null; aiming: boolean }>

/**
 * 決まりの名前。体側 (BodyRuleId) と物側 (WeaponRuleId) を合わせたもの。
 * 記録に出す時は、どちらの因子で断ったかが名前で分かる
 */
export type RuleId = BodyRuleId | WeaponRuleId

/** 体の出来事を試した答え。**できたら後の体、できなければ駄目だった体側の決まり全部** (change の notes と同じく複数) */
export type BodyOutcome =
  | { readonly ok: true; readonly body: Body; readonly event: Event; readonly notes: readonly Note[] }
  | { readonly ok: false; readonly rules: readonly BodyRuleId[] }

/**
 * 体を変えた時の注記。**断った (頼んだ所を変えなかった)** か、**変えた (決まりに合わせて別の値にした)** か
 */
export interface Note {
  readonly rule: RuleId
  readonly effect: 'refused' | 'adjusted'
  /** どの所の話か (自分で変える所の話でなければ無い。例: リロードが止まった) */
  readonly key?: ChangeKey
}

/** 自分で変えた答え (体だけ) */
export interface BodyChanged {
  readonly body: Body
  readonly notes: readonly Note[]
}

interface State {
  readonly gait: Gait
  readonly stance: Stance
  /** 手に持っている物の種類 (素手なら null) */
  readonly holding: Kind | null
  readonly aiming: boolean
  readonly act: Act | null
  /** 最中の動作を終えた後の姿勢 (始める時に頼まれた。ENDS)。頼まれない動作・動作が無ければ null (settle がそろえる) */
  readonly ends: Stance | null
  readonly down: Down
  /** スタミナ (0〜STAMINA.max)。麻酔で減り、0 で眠る */
  readonly stamina: number
  /** ぶら下がってからの時間 (秒)。**地面に足が着いたら 0** (settle がそろえる) */
  readonly grip: number
  /** 眠りの残り (秒)。眠っていなければ 0 */
  readonly sleepLeft: number
  /** しゃがんで止まってからの時間 (秒)。スタミナが戻り始めるまでの待ちに使う */
  readonly calm: number
  /** 体力 (0〜LIFE_MAX)。落ちて減り、0 で死ぬ */
  readonly life: number
  // 縁から床までの高さ・はしご上端までの高さは持たない — 舞台の事実だから (2027-01-01 本人)。
  // 何m落ちたかを与えられたら反応を答える (fell)。上端に着いたことを与えられたら登り切る (ladderTop)
}

/** 時間を進めた答え (体だけ)。その間に起きた出来事と、決まりで変えた所 (グリップが尽きて手が離れた、など) */
export interface BodyTicked {
  readonly body: Body
  readonly events: readonly Event[]
  readonly notes: readonly Note[]
}

export class Body {
  readonly #s: State

  private constructor(state: State) {
    this.#s = settle(state)
  }

  /** できた出来事の答え (constructor は内側だけなので、ここで作る) */
  static #done(state: State, event: Event, notes: readonly Note[] = []): BodyOutcome {
    return { ok: true, body: new Body(state), event, notes }
  }

  /** 湧いた時の体。立って止まり、渡された種類の物を手に持つ (何を持つかは application が決め、Player が渡す) */
  static spawn(holding: Kind | null): Body {
    return new Body({ gait: 'still', stance: 'stand', holding, aiming: false, act: null, ends: null, down: 'none', stamina: STAMINA.max, grip: 0, sleepLeft: 0, calm: 0, life: LIFE_MAX })
  }

  // Getters
  get gait(): Gait {
    return this.#s.gait
  }
  get stance(): Stance {
    return this.#s.stance
  }
  /** 手に持っている物の種類 (素手なら null) */
  get kind(): Kind | null {
    return this.#s.holding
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
  /** 最中の動作を終えた後の姿勢 (始める時に頼まれた)。頼まれない動作なら null */
  get ends(): Stance | null {
    return this.#s.ends
  }
  /** 倒れているか */
  get down(): Down {
    return this.#s.down
  }
  /** スタミナ (0〜100) */
  get stamina(): number {
    return this.#s.stamina
  }
  /** ぶら下がっていられる残り (秒)。ぶら下がっていなければ null */
  get gripLeft(): number | null {
    return this.#s.stance === 'hang' ? Math.max(0, gripLimit(this.#s.stamina) - this.#s.grip) : null
  }
  /** 体力 (0〜100) */
  get life(): number {
    return this.#s.life
  }
  /** 眠りの残り (秒)。眠っていなければ null */
  get sleepLeft(): number | null {
    return this.#s.down === 'asleep' ? this.#s.sleepLeft : null
  }
  /** 判定の頭の高さ (m)。姿勢 (と倒れているか) だけで決まり、構えでは変わらない */
  get headHeight(): number {
    return this.#s.down === 'none' ? HEAD_HEIGHT[this.#s.stance] : DOWN_HEAD_HEIGHT
  }
  /** 前へ進む動作の長さと距離 (転がる・跳び越える、rules.ts の ACT_MOTION)。持っている物・終わり方で変わらない。進まない動作は null */
  get actMotion(): ActMotion | null {
    return this.#s.act === null ? null : (ACT_MOTION[this.#s.act] ?? null)
  }
  /**
   * 床の上を進む速さ (m/s)。姿勢 × 歩き方 (rules.ts の MOVE_SPEED)、構えていれば AIM_SPEED_SCALE 倍。
   * **動作の最中 (転がるなら ACT_MOTION で進む)・倒れている間・ぶら下がり・はしごでは 0**
   */
  get speed(): number {
    const s = this.#s
    if (s.act !== null || s.down !== 'none') return 0
    return (MOVE_SPEED[s.stance]?.[s.gait] ?? 0) * (s.aiming ? AIM_SPEED_SCALE : 1)
  }
  /** はしごを登る速さ (m/s、rules.ts の CLIMB_SPEED)。はしごで登っている (歩き) 時だけ。ほかは 0 */
  get climbSpeed(): number {
    const s = this.#s
    return s.stance === 'ladder' && s.act === null && s.down === 'none' && s.gait === 'walk' ? CLIMB_SPEED : 0
  }

  // Setters
  /**
   * 自分で変える。**できない状況の所は無視する。できない組み合わせになったら、動きの方を落とす。**
   * 後の体と一緒に、断った所・変えた所を決まりの名前付きで返す (撃つ・転がるが断った決まりを返すのと同じ。domain の答えの一部)
   */
  change(change: BodyChange): BodyChanged {
    const s = this.#s
    const notes: Note[] = []
    let next: State = s
    for (const [key, value] of Object.entries(change) as [ChangeKey, unknown][]) {
      if (value === undefined) continue
      // 持ち替えは、同じ種類でも持ち替え (頼まれた時点で変える話)。ほかは同じ値なら何もしない
      if (key !== 'held' && s[key] === value) continue
      // 立ち上がる途中で動き始めたら、立ち上がるのを打ち切ってすぐ立ち、そのまま動く
      // (2027-01-02 本人「stand した後にちょっと止まるところがあるからそれが原因」)
      if (key === 'gait' && value !== 'still' && next.act === 'crouchStand') {
        next = { ...next, act: null, stance: 'stand', gait: value as Gait }
        continue
      }
      // 立ち上がる途中で構えても同じく、打ち切ってすぐ立って構える (構えたまましゃがみから立つ時と同じ)。
      // 投げる物なら、ここから振りかぶる (下の構えの扱い) (2027-01-02 本人「crouch と stand の遷移の時は動作の途中でもかまえられるようにして」)
      if (key === 'aiming' && value === true && next.act === 'crouchStand') next = { ...next, act: null, stance: 'stand' }
      const rules = [
        ...blockedRules(situationsOf(s), s.act, key),
        ...(key === 'stance' && ENTERED_BY_ACT[value as Stance] ? [ENTERED_BY_ACT[value as Stance] as BodyRuleId] : []),
      ]
      if (rules.length > 0) {
        for (const rule of rules) notes.push({ rule, effect: 'refused', key })
        continue
      }
      // 伏せ ⇔ しゃがみは、姿勢をすぐには変えず動作にする (終わった時に AFTER の姿勢になる)。止まって構えを解く。
      // 構えたまましゃがみから立つ時は動作にせず、立ちからしゃがむ時と同じくすぐ立つ (構えたまま。2027-01-02 本人
      // 「stand2crouch aim の今の動き方は natural だよ。型がないほうがいい crouch2stand aim ももしかしたら同じかも」)
      const act = key === 'stance' ? STANCE_ACTS[s.stance]?.[value as Stance] : undefined
      // 動いている時 (しゃがみ歩き) に立つ時も同じく、止まらずすぐ立つ
      if (act && !(act === 'crouchStand' && (next.aiming || next.gait !== 'still'))) {
        next = { ...next, act, gait: 'still', aiming: false }
        continue
      }
      next = key === 'held' ? { ...next, holding: value as Kind | null } : { ...next, [key]: value }
      // 投げる物を構えたら振りかぶる (動作)。終わると振りかぶったまま構えている — 姿勢を変えても振りかぶり直さない
      // (2027-01-02 本人「grenade をかまえながら stand と crouch をいききすると毎回閉まっちゃってる」)
      if (key === 'aiming' && value === true && next.act === null && next.holding === 'throwable') next = { ...next, act: 'windup' }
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
   * 持っている物を使う時の、**体側の因子だけ**。持っていること × 体の状態で、駄目な因子は全部返す。
   * 残り (と将来のロック) は武器の因子で、Player.use() が合わせて最終の答えにする。
   * ここだけでは残りは減らない
   */
  useBody(): BodyOutcome {
    const s = this.#s
    const kind = this.kind
    const blocked = blockedRules(situationsOf(s), s.act, 'use')
    if (kind === null) return refuse(['unarmed-no-use', ...blocked])
    const rule = USE[kind]
    const rules = [...blocked, ...(rule.needsAim && !s.aiming ? ['needs-aim' as const] : [])]
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act: rule.act }, rule.event)
  }

  /** リロードを始める時の、**体側の因子だけ**。銃であること・弾倉・予備は武器の因子で、Player.reload() が合わせる */
  reloadBody(): BodyOutcome {
    const s = this.#s
    const rules = blockedRules(situationsOf(s), s.act, 'reload')
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act: 'reload' }, 'reload')
  }

  /** リロードが終わった (長さに届いた)。終わらせるのは Player.tick() — 長さは銃の決まりだから */
  reloaded(): Body {
    const s = this.#s
    return s.act === 'reload' ? new Body({ ...s, act: null }) : this
  }

  /**
   * 転がって、ends の姿勢で終える。**伏せたまま・構えたまま・できない状況では転がれない。リロードの間なら、リロードは止まる**。
   * 終われる姿勢は始めた姿勢で決まる (ENDS。今は始めた姿勢のまま)
   */
  roll(ends: Stance): BodyOutcome {
    const s = this.#s
    const rules = [...checkRules(s, 'roll'), ...checkEnds(s, 'roll', ends)]
    if (rules.length > 0) return refuse(rules)
    const cancelled = cancels(s, 'roll')
    return Body.#done({ ...(cancelled?.state ?? s), act: 'roll', ends }, 'roll', cancelled ? [cancelled.note] : [])
  }

  /**
   * 最中の動作 (転がる) の終わり方を変える。**終われる姿勢は始めた姿勢で決まる** (ENDS)。最中でなければ断る (no-end-to-change)
   */
  endAs(ends: Stance): { readonly ok: true; readonly body: Body } | { readonly ok: false; readonly rules: readonly BodyRuleId[] } {
    const s = this.#s
    if (s.act !== 'roll') return { ok: false, rules: ['no-end-to-change'] }
    const rules = checkEnds(s, s.act, ends)
    if (rules.length > 0) return { ok: false, rules }
    return { ok: true, body: new Body({ ...s, ends }) }
  }

  /** 跳び越えて (up: 上へ乗り越えて)、ends の姿勢で終える。**立ち・しゃがみから、構えていない時だけ** (mgo の movesTable と同じ) */
  vault(up: boolean, ends: Stance): BodyOutcome {
    const s = this.#s
    const act = up ? 'vaultUp' : 'vault'
    const rules = [...checkRules(s, 'vault'), ...checkEnds(s, act, ends)]
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act, ends }, act)
  }

  /**
   * 縁にぶら下がる。**立ち・しゃがみから**。構えは解ける (手は縁に掛かる)。
   * **まず縁から体を落として手を掛ける (grab)** — 重心が落ちきるまでの一度きりの動作で、その間は何もできない
   * (2026-12-29 本人「ぶら下がる時に重心が下に落ちてない」)。終わるとぶら下がって待つ。
   * 縁から床までの高さは持たない — 縁という物 (舞台) が決めることだから。落ちた高さは、手を離した後に
   * 外から与えられ、反応だけを答える (fell。2027-01-01 本人「落下した結果の反応だけを domain は語る」)
   */
  hang(): BodyOutcome {
    const s = this.#s
    const rules = checkRules(s, 'hang')
    if (rules.length > 0) return refuse(rules)
    // 構えは解け、動きは止まる (両手は縁に掛かる。動くのは横へだけ)
    const notes: Note[] = [
      ...(s.aiming ? [{ rule: 'hanging', effect: 'adjusted', key: 'aiming' } as const] : []),
      ...(s.gait !== 'still' ? [{ rule: 'hanging', effect: 'adjusted', key: 'gait' } as const] : []),
    ]
    return Body.#done({ ...s, stance: 'hang', aiming: false, gait: 'still', act: 'grab' }, 'hang', notes)
  }

  /**
   * はしごを掴む。**立ち・しゃがみから**。構えは解け、動きは止まる (両手は桟に掛かる)。まず掴む動作で、
   * 終わるとはしごに掴まって止まる。from はどちらの端から掴むか — 立っている所は舞台の事実なので、外から与えられる。
   * 下からなら ladderMount、上からなら振り返って降り始める ladderMountDown (2027-01-01 本人)。
   * 上端までの高さと登る速さは持たない — はしごという物 (舞台) が決めることだから。
   * 上端に着いたことは外から与えられ、登り切る動作で答える (ladderTop)
   */
  ladder(from: LadderEnd = 'bottom'): BodyOutcome {
    const s = this.#s
    const rules = checkRules(s, 'ladder')
    if (rules.length > 0) return refuse(rules)
    const notes: Note[] = [
      ...(s.aiming ? [{ rule: 'on-ladder', effect: 'adjusted', key: 'aiming' } as const] : []),
      ...(s.gait !== 'still' ? [{ rule: 'on-ladder', effect: 'adjusted', key: 'gait' } as const] : []),
    ]
    return Body.#done({ ...s, stance: 'ladder', aiming: false, gait: 'still', act: from === 'top' ? 'ladderMountDown' : 'ladderMount' }, 'ladder', notes)
  }

  /** (ぶら下がりから) 登る。終わるとしゃがむ */
  climb(): BodyOutcome {
    return this.leaveHang('climb')
  }

  /**
   * (ぶら下がりから) 手を離す。落ち始めるだけで、**着地の反応はまだ無い** — 何m落ちたかは舞台が知っていて、
   * 与えられたら fell が答える (強着地・体力・死)。終わると立つ
   */
  drop(): BodyOutcome {
    const s = this.#s
    const rules = checkRules(s, 'climb')
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act: 'drop' }, 'drop')
  }

  /**
   * 落ちた。**height (何m落ちたか) を外から与えられ、反応だけを答える** (2027-01-01 本人):
   * 下まで高ければ強着地して体力が減る (dropHard、rules.ts の FALL)。体力が 0 になる高さなら、
   * まず着地する (dropFatal)。死ぬのはそれが終わった時 (finish)。
   * 手を離した直後 (drop の最中で、まだぶら下がりの姿勢) でなければ断る — 反応は 1 回だけ。
   * 足が着いたので姿勢は立つ (型はそのまま流れ、終わると AFTER の姿勢)。
   * 返す形はほかの入口と同じ Outcome (出来事は drop。手を離した時の drop と同じ出来事の続き)
   */
  fell(height: number): BodyOutcome {
    const s = this.#s
    if (s.act === 'fall') {
      const landed = walkedOffLanding(s, height)
      return Body.#done(landed.state, 'drop', landed.notes)
    }
    // 転がって縁から出て、着いた。受け身になる高さでなければ転がり続ける (少し離れた所へ転がって飛び乗る。2027-01-02 本人)
    if (s.act === 'roll') {
      if (fallDamage(Math.max(0, height)) === 0) return Body.#done(s, 'roll')
      const landed = walkedOffLanding(s, height)
      return Body.#done(landed.state, 'drop', [...landed.notes, { rule: 'interrupted', effect: 'adjusted' }])
    }
    if (s.act !== 'drop' || s.stance !== 'hang') return refuse(['not-falling'])
    const landed = landing(s, height)
    return Body.#done(landed.state, 'drop', landed.notes)
  }

  /**
   * 足場が無くなった (歩いて・転がって縁から出た)。**足場が無いことは舞台が知っていて、外から与えられる** —
   * domain は落ち始めるだけ。何m落ちたかは着いた時に fell が受ける (2027-01-02 本人「台からおちれねーじゃん」)。
   * 最中の動作 (転がるなど) は途中で終わる。ぶら下がり・はしご・倒れている・もう落ちている時は断る
   */
  walkOff(): BodyOutcome {
    const s = this.#s
    if (s.down !== 'none') return refuse([s.down])
    if (s.stance === 'hang' || s.stance === 'ladder') return refuse(['not-on-ground'])
    if (s.act === 'fall' || s.act === 'drop' || s.act === 'dropHard' || s.act === 'dropFatal') return refuse(['busy-fall'])
    return Body.#done({ ...s, act: 'fall', ends: null, aiming: false }, 'drop', s.act !== null ? [{ rule: 'interrupted', effect: 'adjusted' }] : [])
  }

  /**
   * はしごの上端に着いた。**着いたことは舞台が知っていて、外から与えられる** — domain は登り切る動作で答える。
   * はしごに掴まって止まっている時でなければ断る。終わると縁の上に立つ (AFTER)
   */
  ladderTop(): BodyOutcome {
    const s = this.#s
    const rules = checkRules(s, 'ladderTop')
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act: 'ladderTop', gait: 'still' }, 'ladderTop')
  }

  private leaveHang(act: 'climb'): BodyOutcome {
    const s = this.#s
    const rules = checkRules(s, 'climb')
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act }, act)
  }

  /**
   * 吹き飛ばされて倒れる (爆風など)。**何をしていても、途中でも倒れる** — 外からの出来事なので表を引かない
   * (2026-12-29 本人)。**倒れている間 (起き上がる途中も) と死んでいる時は何も起きない** (mgo の knockDown と同じ)。
   * 倒れると伏せと同じ低さ・止まる・構えは解ける
   */
  blast(): BodyOutcome {
    const s = this.#s
    if (s.down !== 'none') return refuse([s.down])
    return Body.#done({ ...s, down: 'downed', stance: 'prone', gait: 'still', aiming: false, act: null }, 'knocked', interrupted(s))
  }

  /**
   * 死ぬ。**何をしていても、途中でも**。死んだ時の姿勢はそのまま (見た目が倒れ方を選ぶ)。
   * **ぶら下がっていたら落ちて伏せ** (縁に掛かったまま死んでいることはない)
   */
  die(): BodyOutcome {
    const s = this.#s
    if (s.down === 'dead') return refuse(['dead'])
    // ぶら下がり・はしご・着地の型の間は、落ちて伏せ (縁やはしごに掛かったまま、着地の形のまま死んでいることはない)
    const landingAct = s.act === 'drop' || s.act === 'dropHard' || s.act === 'dropFatal' || s.act === 'fall' || s.act === 'land' || s.act === 'landHard'
    const stance: Stance = s.stance === 'hang' || s.stance === 'ladder' || landingAct ? 'prone' : s.stance
    return Body.#done({ ...s, stance, down: 'dead', gait: 'still', aiming: false, act: null }, 'died', interrupted(s))
  }

  /**
   * 麻酔を受ける (スタミナが amount 減る)。**何をしていても、途中でも** — 外からの出来事なので表を引かない。
   * 0 になったら眠る: その場に伏せて止まり、構えは解け、していたことは途中で終わる (ぶら下がっていたら落ちて伏せ)。
   * **眠っている間・死んでいる時は何も起きない** (mgo の drainStamina と同じ)
   */
  sedate(amount: number): BodyOutcome {
    const s = this.#s
    if (s.down === 'asleep' || s.down === 'dead') return refuse([s.down])
    const stamina = Math.max(0, s.stamina - amount)
    if (stamina > 0) return Body.#done({ ...s, stamina, calm: 0 }, 'sedated')
    const slept: State = { ...s, stamina, calm: 0, down: 'asleep', sleepLeft: STAMINA.sleepSeconds, stance: 'prone', gait: 'still', aiming: false, act: null }
    return Body.#done(slept, 'slept', interrupted(s))
  }

  /**
   * 時間を進める (秒)。体だけで決まる時間の決まりを進める:
   * - 眠っている: 残りが尽きたら起きる (スタミナは満タンに戻る)
   * - ぶら下がっている: 時間を数え、スタミナで決まる時間を過ぎたら手が離れる (grip-out)。登る・手を離す最中は数えない
   * - しゃがんで止まっている: 少し待ってから、スタミナが戻る
   * リロード (武器の決まり) は Player.tick が進める
   */
  tick(dt: number): BodyTicked {
    const s = this.#s
    let next: State = s
    const events: Event[] = []
    const notes: Note[] = []
    if (s.down === 'asleep') {
      const left = s.sleepLeft - dt
      next = left > 0 ? { ...next, sleepLeft: left } : { ...next, sleepLeft: 0, down: 'none', stamina: STAMINA.max }
      if (left <= 0) events.push('woke')
    }
    if (s.stance === 'hang' && s.act !== 'climb' && s.act !== 'drop' && s.act !== 'dropHard' && s.act !== 'dropFatal') {
      const grip = s.grip + dt
      next = { ...next, grip }
      // 手を掛けている途中は落とさない (掛け終わってから)。過ぎていたら、掛け終わった次の時間で落ちる。
      // 落ち始めるだけ — 何m落ちたかは舞台が知っていて、与えられたら fell が反応を答える
      if (s.act === null && grip >= gripLimit(s.stamina)) {
        next = { ...next, act: 'drop' }
        events.push('drop')
        notes.push({ rule: 'grip-out', effect: 'adjusted' })
      }
    }
    // はしごを登る進みは、ここでは進めない — 上端までの高さは舞台の事実だから。
    // 上端に着いたら、外が ladderTop() で知らせる
    const calmNow = s.down === 'none' && s.stance === 'crouch' && s.gait === 'still' && s.act === null
    if (calmNow) {
      const calm = s.calm + dt
      // 待ちを越えた分だけ戻す
      const gain = Math.max(0, calm - Math.max(s.calm, STAMINA.recoverDelay)) * STAMINA.recoverRate
      next = { ...next, calm, stamina: Math.min(STAMINA.max, next.stamina + gain) }
    } else if (s.calm !== 0) {
      next = { ...next, calm: 0 }
    }
    return { body: next === s ? this : new Body(next), events, notes }
  }

  /** 起き上がる (倒れている時だけ)。途中では止められず、終わると立つ */
  standUp(): BodyOutcome {
    const s = this.#s
    const rules = checkRules(s, 'standUp')
    if (rules.length > 0) return refuse(rules)
    return Body.#done({ ...s, act: 'standUp' }, 'standUp')
  }

  /**
   * 最中の動作が終わった (型が流れ終わった)。動作ごとの後の姿勢 (AFTER) になる。起き上がりが終われば倒れていない。
   * **リロードは終えない** — リロードの長さと弾が移る時は銃の決まりで、Player.tick() が進める。
   * 型の終わりで終えると弾が移らないまま終わる。
   * **構えはそのまま** — 投げ終わりに構え直すか (ボタンを押したままか・残りがあるか) は
   * 操作の方針なので application が決める (2026-12-29 本人「残弾 0 なら振りかぶらない、は domain じゃない」)
   */
  finish(): Body {
    const s = this.#s
    if (s.act === null || s.act === 'reload') return this
    const stance = s.ends ?? AFTER[s.act] ?? s.stance
    // 起き上がりが終われば倒れていない。落ちて死ぬところが終われば (着地した後で) 死んでいる
    const down: Down = s.act === 'standUp' ? 'none' : s.act === 'dropFatal' ? 'dead' : s.down
    // 投げ終わって構えたままなら、次の 1 つを振りかぶる (構え直すかは application が構えで決める。解けば止まる)
    const act: Act | null = s.act === 'throw' && s.aiming && s.holding === 'throwable' ? 'windup' : null
    return new Body({ ...s, stance, down, act, gait: s.act === 'dropFatal' ? 'still' : s.gait })
  }
}

// ── 内側の問い (ディレクトリの外に出さない) ──

const refuse = (rules: readonly BodyRuleId[]): BodyOutcome => ({ ok: false, rules: [...new Set(rules)] })

/** そのことで止まる動作があれば止める (リロード) */
function cancels(s: State, doing: Doing): { state: State; note: Note } | null {
  if (s.act === null || !CANCELLED_BY[s.act]?.includes(doing)) return null
  return { state: { ...s, act: null }, note: { rule: 'reload-cancelled', effect: 'adjusted' } }
}

/** 縁から落ちた (fall) 時の着地。高さで、何も流さない・膝を曲げる (land)・受け身 (landHard)・着地して死ぬ (dropFatal) が決まる (FALL) */
function walkedOffLanding(s: State, height: number): { state: State; notes: Note[] } {
  const damage = fallDamage(Math.max(0, height))
  if (damage > 0) {
    const life = Math.max(0, s.life - damage)
    return { state: { ...s, stance: 'stand', life, act: life > 0 ? 'landHard' : 'dropFatal', gait: 'still' }, notes: [{ rule: 'fall', effect: 'adjusted' }] }
  }
  if (height >= FALL.landHeight) return { state: { ...s, stance: 'stand', act: 'land', gait: 'still' }, notes: [] }
  return { state: { ...s, act: null }, notes: [] }
}

/**
 * 落ちた時の反応。落ちた高さ (height、外から与えられる) で、軽い着地 (drop) か強着地 (dropHard) か、
 * 体力がいくつ減るかが決まる (FALL)。体力が 0 になる高さなら、まず着地する (dropFatal)。
 * 死ぬのはそれが終わった時 (finish)。足が着いたので姿勢は立つ
 */
function landing(s: State, height: number): { state: State; notes: Note[] } {
  const damage = fallDamage(Math.max(0, height))
  if (damage === 0) return { state: { ...s, stance: 'stand' }, notes: [] }
  const life = Math.max(0, s.life - damage)
  const notes: Note[] = [{ rule: 'fall', effect: 'adjusted' }]
  return { state: { ...s, stance: 'stand', life, act: life > 0 ? 'dropHard' : 'dropFatal', gait: 'still' }, notes }
}

/** 吹き飛ばされて途中で終わったこと */
function interrupted(s: State): Note[] {
  return s.act !== null || s.stance === 'hang' || s.stance === 'ladder' ? [{ rule: 'interrupted', effect: 'adjusted' }] : []
}

function canAim(kind: Kind | null): boolean {
  return kind !== null && AIMABLE.includes(kind)
}

/** 決まりに合わせる。持てない構えは解き、できない動きは落とす。**体を作る時は必ず通る** (constructor) */
function settle(s: State): State {
  return settleExplained(s).state
}

/** settle と同じ。合わせた所を、決まりの名前付きで返す */
function settleExplained(s: State): { state: State; notes: Note[] } {
  const notes: Note[] = []
  const aiming = s.aiming && canAim(s.holding)
  if (s.aiming && !aiming) notes.push({ rule: 'unarmed-no-aim', effect: 'adjusted', key: 'aiming' })
  let gait = s.gait
  if (!GAITS_BY_STANCE[s.stance].includes(gait)) {
    notes.push({ rule: NO_RUN[s.stance] ?? 'prone-no-run', effect: 'adjusted', key: 'gait' })
    gait = FALLBACK_GAIT
  }
  // 地面に足が着いたら (ぶら下がりでなくなったら)、ぶら下がった時間は数え直す
  const grip = s.stance === 'hang' ? s.grip : 0
  // 構えを解いた・持ち替えたら、振りかぶるのは止まる
  const act = s.act === 'windup' && !(aiming && s.holding === 'throwable') ? null : s.act
  // 動作が無ければ、終えた後の姿勢も無い
  const ends = act === null ? null : s.ends
  return { state: { ...s, aiming, gait, grip, act, ends }, notes }
}
