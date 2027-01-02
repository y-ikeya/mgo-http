/**
 * Player。**体 (Body) と武器 (Weapon) を束ねる集約** (2026-12-30 本人)。
 *
 * - 体力・スタミナ・何を手に持っているか・姿勢や構えは player / 体の責務 (体力とスタミナはまだ無い)
 * - 残り (ammo) は武器の責務。弾切れで撃てない、弾倉が満杯でリロードできない、は物が断る
 * - 撃てるかどうかは「その物を持っているか × 体の状態 × 残り (と将来のロック)」のかけ算で、
 *   駄目な因子は全部返す。最終の答え (use・reload・options) はここが出す
 * - リロードの忙しさ (act) は体、長さと弾が移る位置は銃、進めるのはここ (tick)。
 *   進み具合 (経過と、弾が移ったか) は、体でも物でもないリロードという過程の状態なのでここが持つ
 *
 * 中身は外から触れない (# の欄)。メソッドは**新しい Player を返す** (元は変えない)。
 * 外では作れない (constructor は内側だけ)。湧く時は Player.spawn(装備)。
 * **何を持って湧くか (装備) はここでは決めない** — ゲームごとに変える所なので application が決めて渡す (2026-12-30 本人)。
 * どの物を手に持っているか (held) はここが持ち、体には種類だけを渡す
 */
import { WEAPON_IDS, kindOf, type Held, type WeaponId, type Kind } from '../weapon'
import { Body, type BodyChange, type BodyOutcome, type Note, type RuleId } from './body'
import { Weapon, type Weapons } from './weapon'
import { AIMABLE, ENTERED_BY_ACT, GAITS_BY_STANCE, USE, blockedRules, situationsOf, type ActMotion, type Doing, FALL } from './rules'
export type { ActMotion }
import { STANCES, type Act, type Down, type Event, type Gait, type LadderEnd, type Stance } from './types'

/** 出来事を試した答え。**できたら後の Player、できなければ駄目だった決まり全部** (体側と物側の両方) */
export type Outcome =
  | { readonly ok: true; readonly player: Player; readonly event: Event; readonly notes: readonly Note[] }
  | { readonly ok: false; readonly rules: readonly RuleId[] }

/** 自分で変える所 (動き・姿勢・持ち物・構え)。持ち物は物の名前で頼む (体には種類だけが渡る) */
export type Change = Partial<{ gait: Gait; stance: Stance; held: Held; aiming: boolean }>

/**
 * 湧く時の装備 (application が決める)。持って湧く物の名前と、どれを手に持つか。
 * **何も持たずに湧く装備もある** (試合の決まりによる)。武器は Player.spawn が作る (満杯)
 */
export interface Loadout {
  readonly weapons: readonly WeaponId[]
  readonly held: Held
}

/** 自分で変えた答え */
export interface Changed {
  readonly player: Player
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
  readonly ladder: boolean
  /** 上からはしごを掴めるか (決まりは下からと同じ。ボタンと 1 対 1 にするため分ける) */
  readonly ladderFromTop: boolean
  readonly climb: boolean
  readonly drop: boolean
  readonly standUp: boolean
  /** 吹き飛ばされ得るか (倒れていなければ、何をしていても) */
  readonly blast: boolean
  /** 麻酔を受け得るか (眠っていない・死んでいなければ) */
  readonly sedate: boolean
  /** 死に得るか (死んでいなければ、何をしていても。倒れていても) */
  readonly die: boolean
}

/** 時間を進めた答え。その間に起きた出来事 (弾が移った・リロードが終わった) */
export interface Ticked {
  readonly player: Player
  readonly events: readonly Event[]
  /** 決まりで変えた所 (グリップが尽きて手が離れた、など) */
  readonly notes: readonly Note[]
}

/** リロードの進み具合。体がリロードの最中の時だけある */
interface Reloading {
  /** 始まってからの時間 (秒) */
  readonly elapsed: number
  /** このリロードで弾が移ったか */
  readonly loaded: boolean
}

export class Player {
  readonly #body: Body
  readonly #weapons: Weapons
  /** どの物を手に持っているか。体は種類しか知らないので、物の名前はここが持つ */
  readonly #held: Held
  readonly #reloading: Reloading | null

  private constructor(body: Body, weapons: Weapons, held: Held, reloading: Reloading | null = null) {
    this.#body = body
    this.#weapons = weapons
    this.#held = held
    // 進み具合は、体がリロードの最中の時だけある。最中でなければ捨てる
    this.#reloading = body.act === 'reload' ? (reloading ?? { elapsed: 0, loaded: false }) : null
  }

  /**
   * 湧いた時。立って止まり、装備のうち手に持つ物を持つ。
   *
   * **外から Player を作る、ただ 1 つの道。** constructor は private なので、外では `new Player(...)` できない。
   * 1 人のプレイヤーの一生はここから始まる。この後は、動作のメソッド (hang・drop・tick など) が
   * 次の Player を作って返し、持っている側 (application) が参照を差し替えていく。
   * 決まりを通らない Player (装備に無い物を持つ、体力が勝手な値、など) を外で作らせないために、入口をここ 1 つにしている
   */
  static spawn(loadout: Loadout): Player {
    // 持っていない物を手に持って湧く装備は、作る側の誤り。黙って素手に直すと誤りが隠れるので止める
    if (loadout.held !== 'none' && !loadout.weapons.includes(loadout.held)) {
      throw new Error(`装備に無い物を手に持って湧こうとした: ${loadout.held}`)
    }
    const weapons: Weapons = Object.fromEntries(loadout.weapons.map((id) => [id, Weapon.spawn(id)]))
    return new Player(Body.spawn(kindOf(loadout.held)), weapons, loadout.held)
  }

  // Getters
  get gait(): Gait {
    return this.#body.gait
  }
  get stance(): Stance {
    return this.#body.stance
  }
  /** 何を手に持っているか */
  get held(): Held {
    return this.#held
  }
  /** 持っている物の種類 (素手なら null) */
  get kind(): Kind | null {
    return this.#body.kind
  }
  get aiming(): boolean {
    return this.#body.aiming
  }
  get act(): Act | null {
    return this.#body.act
  }
  /** 最中の動作を終えた後の姿勢 (転がる・跳び越える時に頼まれた)。頼まれない動作なら null */
  get actEnds(): Stance | null {
    return this.#body.ends
  }
  get down(): Down {
    return this.#body.down
  }
  get headHeight(): number {
    return this.#body.headHeight
  }
  /** スタミナ (0〜100) */
  /** 体力 (0〜100) */
  get life(): number {
    return this.#body.life
  }
  // 縁から床までの高さ・はしご上端までの高さは持たない — 舞台の事実だから (2027-01-01 本人)。
  // 落ちた高さは fell(height)、上端に着いたことは ladderTop() で外から与えられ、反応だけを答える
  get stamina(): number {
    return this.#body.stamina
  }
  /** ぶら下がっていられる残り (秒)。ぶら下がっていなければ null */
  get gripLeft(): number | null {
    return this.#body.gripLeft
  }
  /** 眠りの残り (秒)。眠っていなければ null */
  get sleepLeft(): number | null {
    return this.#body.sleepLeft
  }
  /** 手に持っている武器 (素手なら null)。集約の中身なので外には出さない */
  private get heldWeapon(): Weapon | null {
    return this.#held === 'none' ? null : (this.#weapons[this.#held] ?? null)
  }
  /** 持っている物の残り (手元。銃は弾倉の中。素手なら null) */
  get left(): number | null {
    return this.heldWeapon?.left ?? null
  }
  /** 持っている銃の予備 (銃でなければ null) */
  get reserve(): number | null {
    return this.heldWeapon?.reserve ?? null
  }
  /** 前へ進む動作の長さと距離 (転がる・跳び越える)。体の性能 (Body が答える)。進まない動作は null */
  get actMotion(): ActMotion | null {
    return this.#body.actMotion
  }
  /** 床の上を進む速さ (m/s)。体の性能 (Body が答える)。動作の最中・倒れている間・ぶら下がり・はしごでは 0 */
  get speed(): number {
    return this.#body.speed
  }
  /** はしごを登る速さ (m/s)。体の性能 (Body が答える)。はしごで登っている時だけ、ほかは 0 */
  get climbSpeed(): number {
    return this.#body.climbSpeed
  }
  /**
   * 最中の動作の長さ (秒)。決まりで決まる物だけ — リロードは銃の決まり、前へ進む動作は体の決まり。
   * ほかは見た目の型の長さで決まるので null。型はこの長さに伸び縮みさせる
   */
  get actLength(): number | null {
    if (this.#body.act === 'reload') return this.heldWeapon?.reloadLength ?? null
    if (this.#body.act === 'land') return FALL.landSeconds
    return this.actMotion?.seconds ?? null
  }
  /** リロードを始めてからの時間 (秒)。リロード中でなければ null */
  get reloadElapsed(): number | null {
    return this.#reloading?.elapsed ?? null
  }

  /** 今できること。**できない所の理由は、試せば分かる** (change の notes・各出来事の rules) */
  options(): Options {
    const body = this.#body
    const free = (d: Doing) => blockedRules(situationsOf(body), body.act, d).length === 0
    const kind = this.kind
    return {
      gaits: free('gait') ? GAITS_BY_STANCE[body.stance] : [],
      stances: free('stance') ? STANCES.filter((st) => !ENTERED_BY_ACT[st]) : [],
      // 持ち替えられるのは、持っている物と素手
      helds: free('held') ? [...WEAPON_IDS.filter((id) => this.#weapons[id] !== undefined), 'none'] : [],
      // 構えられるかは、素手でないことと状況。体の settle と同じ問いを、試さずに答える
      aim: free('aiming') && kind !== null && AIMABLE.includes(kind),
      unaim: free('aiming'),
      use: kind === null ? null : { can: this.use().ok, event: USE[kind].event },
      // 終わり方は始めた姿勢のまま、で問う (ほかの終わり方は application が頼む時に分かる)
      roll: this.roll(body.stance).ok,
      reload: this.reload().ok,
      vault: this.vault(false, body.stance).ok,
      vaultUp: this.vault(true, body.stance).ok,
      hang: this.hang().ok,
      ladder: this.ladder().ok,
      ladderFromTop: this.ladder('top').ok,
      climb: this.climb().ok,
      drop: this.drop().ok,
      standUp: this.standUp().ok,
      blast: this.blast().ok,
      sedate: this.sedate(1).ok,
      die: this.die().ok,
    }
  }

  // ── 変える (新しい Player を返す) ──

  /**
   * 自分で変える。**できない状況の所は無視する。できない組み合わせになったら、動きの方を落とす。**
   * 後の Player と一緒に、断った所・変えた所を決まりの名前付きで返す (撃つ・転がるが断った決まりを返すのと同じ。domain の答えの一部)
   */
  change(change: Change): Changed {
    const held = change.held
    // 持ち替えは、別の物を頼まれた時だけ。体には持つ物の種類で聞く (同じ種類でも持ち替え)。頼まれた順のまま渡す
    const switching = held !== undefined && held !== this.#held
    // 持っていない物には持ち替えない。体には頼まず、状況で断る理由と合わせて全部返す
    if (switching && held !== 'none' && this.#weapons[held] === undefined) {
      const { held: _, ...rest } = change
      const changed = this.change(rest)
      const busy = blockedRules(situationsOf(this.#body), this.#body.act, 'held')
      const notes: Note[] = [...busy, 'not-carried' as const].map((rule) => ({ rule, effect: 'refused', key: 'held' }))
      return { player: changed.player, notes: [...changed.notes, ...notes] }
    }
    const forBody: BodyChange = Object.fromEntries(
      Object.entries(change).flatMap(([key, value]): [string, unknown][] =>
        key !== 'held' ? [[key, value]] : switching ? [[key, kindOf(held)]] : [],
      ),
    )
    const changed = this.#body.change(forBody)
    const refused = changed.notes.some((n) => n.key === 'held' && n.effect === 'refused')
    const next = switching && !refused ? held : this.#held
    return { player: new Player(changed.body, this.#weapons, next, this.#reloading), notes: changed.notes }
  }

  /**
   * 持っている物を使う (撃つ・投げる)。
   * **持っていること × 体の状態 × 残り** の積で、駄目な因子は全部返す。
   * 素手なら残りの因子は無い (持っていない物の残りは見ない)。
   * 将来、銃のロックも武器の因子としてここに足す (操作が未定なので今は無い)
   */
  use(): Outcome {
    const body = this.#body.useBody()
    const weapon = this.heldWeapon
    const rules: RuleId[] = [...(body.ok ? [] : body.rules), ...(weapon?.useRules() ?? [])]
    if (!body.ok || rules.length > 0) return refuse(rules)
    const weapons = weapon === null ? this.#weapons : { ...this.#weapons, [weapon.id]: weapon.spent() }
    return done(new Player(body.body, weapons, this.#held, this.#reloading), body.event, body.notes)
  }

  /**
   * リロードを始める。**銃であること × 体の状態 × 弾倉と予備** の積で、駄目な因子は全部返す。
   * 素手・投げる物なら弾倉と予備の因子は無い (reload-not-gun だけ)
   */
  reload(): Outcome {
    const body = this.#body.reloadBody()
    const weapon = this.heldWeapon
    const weaponRules = weapon === null ? (['reload-not-gun'] as const) : weapon.reloadRules()
    // 記録の並びは今まで通り。銃でないことが先、次に状況、次に弾倉と予備
    const rules: RuleId[] = weaponRules.includes('reload-not-gun')
      ? [...weaponRules, ...(body.ok ? [] : body.rules)]
      : [...(body.ok ? [] : body.rules), ...weaponRules]
    if (!body.ok || rules.length > 0) return refuse(rules)
    return done(new Player(body.body, this.#weapons, this.#held, { elapsed: 0, loaded: false }), body.event, body.notes)
  }

  /**
   * 時間を進める (秒)。**リロードは、弾が移る位置を過ぎたら弾倉へ移し、長さに届いたら終わる。**
   * 長さと移る位置は銃の決まり (武器)、忙しさは体の act、合わせるのはここ
   */
  tick(dt: number): Ticked {
    // 体だけで決まる時間 (眠り・グリップ・スタミナの戻り) を先に進め、そのあとリロード (武器の決まり) を進める
    const ticked = this.#body.tick(dt)
    const body = ticked.body
    const weapon = this.heldWeapon
    const length = weapon?.reloadLength ?? null
    const loadsAt = weapon?.loadsAt ?? null
    if (body.act !== 'reload' || this.#reloading === null || weapon === null || length === null || loadsAt === null) {
      const player = body === this.#body ? this : new Player(body, this.#weapons, this.#held, this.#reloading)
      return { player, events: ticked.events, notes: ticked.notes }
    }
    const events: Event[] = [...ticked.events]
    const elapsed = this.#reloading.elapsed + dt
    let weapons = this.#weapons
    let loaded = this.#reloading.loaded
    if (!loaded && elapsed >= loadsAt * length) {
      weapons = { ...weapons, [weapon.id]: weapon.loaded() }
      loaded = true
      events.push('loaded')
    }
    if (elapsed >= length) {
      events.push('reloaded')
      return { player: new Player(body.reloaded(), weapons, this.#held), events, notes: ticked.notes }
    }
    return { player: new Player(body, weapons, this.#held, { elapsed, loaded }), events, notes: ticked.notes }
  }

  /**
   * 転がって、ends の姿勢で終える。リロードの間なら、リロードは止まる (弾が移る位置の前なら移らない)。
   * どの姿勢で終われるかは始めた姿勢で決まる (今は始めた姿勢のまま)。どれを頼むかは application (ボタンの押し方)
   */
  roll(ends: Stance): Outcome {
    return this.wrap(this.#body.roll(ends))
  }

  /**
   * 転がっている間に、終わり方を変える (長押しで伏せて終わる、など。どれを頼むかは application)。
   * 出来事は起きない (型は流れたまま、終わりの形だけが変わる)
   */
  endAs(ends: Stance): { readonly ok: true; readonly player: Player } | { readonly ok: false; readonly rules: readonly RuleId[] } {
    const o = this.#body.endAs(ends)
    return o.ok ? { ok: true, player: new Player(o.body, this.#weapons, this.#held, this.#reloading) } : o
  }

  /** 跳び越えて (up: 上へ乗り越えて)、ends の姿勢で終える (今は始めた姿勢のまま) */
  vault(up: boolean, ends: Stance): Outcome {
    return this.wrap(this.#body.vault(up, ends))
  }

  /** はしごを掴む。from はどちらの端から掴むか (舞台の事実。上からなら振り返って降り始める)。上端までの高さは持たない。上端に着いたら ladderTop() で知らせる */
  ladder(from: LadderEnd = 'bottom'): Outcome {
    return this.wrap(this.#body.ladder(from))
  }

  /** 縁にぶら下がる。床までの高さは持たない (舞台の事実)。落ちた高さは fell(height) で与える */
  hang(): Outcome {
    return this.wrap(this.#body.hang())
  }

  /** (ぶら下がりから) 登る */
  climb(): Outcome {
    return this.wrap(this.#body.climb())
  }

  /** (ぶら下がりから) 手を離す。落ち始めるだけ — 着地の反応は fell(height) */
  drop(): Outcome {
    return this.wrap(this.#body.drop())
  }

  /**
   * 落ちた。**height (何m落ちたか) を外から与えられ、反応だけを答える** (2027-01-01 本人):
   * 強着地か、体力がどうなったか、死ぬか。返す形はほかの入口と同じ Outcome (出来事は drop の続き)
   */
  fell(height: number): Outcome {
    return this.wrap(this.#body.fell(height))
  }

  /** 足場が無くなった (縁から出た)。落ち始めるだけ — 着地の反応は fell(height) */
  walkOff(): Outcome {
    return this.wrap(this.#body.walkOff())
  }

  /** はしごの上端に着いた (舞台が知っている事実)。登り切る動作で答える */
  ladderTop(): Outcome {
    return this.wrap(this.#body.ladderTop())
  }

  /** 吹き飛ばされて倒れる (爆風など) */
  blast(): Outcome {
    return this.wrap(this.#body.blast())
  }

  /** 麻酔を受ける (スタミナが減る。0 で眠る) */
  sedate(amount: number): Outcome {
    return this.wrap(this.#body.sedate(amount))
  }

  /** 死ぬ */
  die(): Outcome {
    return this.wrap(this.#body.die())
  }

  /** 起き上がる (倒れている時だけ) */
  standUp(): Outcome {
    return this.wrap(this.#body.standUp())
  }

  /** 最中の動作が終わった (型が流れ終わった)。リロードは終えない (tick が進める) */
  finish(): Player {
    return new Player(this.#body.finish(), this.#weapons, this.#held, this.#reloading)
  }

  /** 体だけの出来事を、持ち物をそのままに Player の答えにする */
  private wrap(outcome: BodyOutcome): Outcome {
    if (!outcome.ok) return refuse(outcome.rules)
    return done(new Player(outcome.body, this.#weapons, this.#held, this.#reloading), outcome.event, outcome.notes)
  }
}

const done = (player: Player, event: Event, notes: readonly Note[] = []): Outcome => ({ ok: true, player, event, notes })
const refuse = (rules: readonly RuleId[]): Outcome => ({ ok: false, rules: [...new Set(rules)] })
