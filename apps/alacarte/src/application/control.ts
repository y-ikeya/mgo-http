/**
 * 操作。**入力 (ボタン) をどう Player に渡すか** — 操作の方針はここ、決まり (あり得る状態) は domain。
 *
 * domain は「残りは 0 未満にならない」「素手では構えない」のように、壊れた状態を作らせない。
 * ここは「残りが 0 の投げる物は振りかぶらない」「投げ終わりに、構えを押したままなら構え直す」のように、
 * ボタンの解釈を決める。ゲームによって変えたくなる所 (2026-12-29 本人)。
 *
 * 画面 (screens) はボタンを Command にして handle に渡し、返ってきた Player を描くだけ。
 *
 * 舞台の事実 (縁から床までの高さ・はしご上端までの高さと登った進み) はここが持つ — domain は持たない
 * (2027-01-01 本人「落下した結果の反応だけを domain は語る」)。試写には舞台が無いので、画面で選んだ高さを
 * Command で受け取り、落ちた時・上端に着いた時に domain へ事実として与える。ゲームでは sim がこの役を持つ
 */
import type { Event, Gait, LadderEnd, Note, Outcome, Player, RuleId, Stance } from '../domain/player'
import type { Held } from '../domain/weapon'
import { ACT_PROFILE } from './actMotion.generated'

export interface Control {
  readonly player: Player
  /** 構えのボタンを押しているか。**体の構え (player.aiming) とは別** — 押していても構えられない時がある */
  readonly aimHeld: boolean
  /**
   * ローリングのボタンを押したままの秒数 (押していなければ null)。**転がりは押した瞬間に始まり**、
   * 押したまま ROLL_HOLD 秒経つと伏せて終わるように頼み直す (2026-12-31 本人「ローリングボタンを長押しした時とかは prone で終わって欲しい」)
   */
  readonly rollHeld: number | null
  /** ぶら下がっている縁から、足の下の床までの高さ (m)。舞台の事実。ぶら下がっていなければ null */
  readonly below: number | null
  /** はしごの上端までの高さ (m)。舞台の事実。はしごに掴まっていなければ null */
  readonly above: number | null
  /** はしごを登った距離 (m)。上端までの高さに届いたら、domain に「上端に着いた」と知らせる */
  readonly climbed: number
  /** 舞台の上の位置と向き。舞台の事実 (domain は持たない) */
  readonly place: Place
  /** 動かす向き (スティック・WASD)。x は右、z は前。長さは 0〜1。walk は歩きのボタン */
  readonly stick: { readonly x: number; readonly z: number; readonly walk: boolean }
  /** カメラの向き (rad)。スティックの前はカメラの前。構えている時はこちらを向く */
  readonly yaw: number
  /** 前へ進む動作 (転がる・跳び越える) を始めてからの秒数。長さと距離は domain の決まり。進んでいなければ null */
  readonly actElapsed: number | null
}

/** 舞台の上の位置 (m) と向き (rad、0 は +z、+x へ回ると増える) */
export interface Place {
  readonly x: number
  readonly z: number
  readonly facing: number
}

/**
 * 進む速さ (m/s)。**mgo と同じ値** — 走る 2.74 (soldier.ts の MOVE_SPEED)、歩く 1.3・しゃがみ歩き 0.9
 * (locomotion.ts の WALK_TOP_SPEED・CROUCH_WALK_TOP_SPEED)、しゃがみ走りは ×0.7、伏せは ×0.28 (PRONE_SPEED_SCALE)。
 * 舞台/sim の決まりなので、試写ではここが持つ
 */
export const MOVE_SPEED: Partial<Record<Stance, Partial<Record<Gait, number>>>> = {
  stand: { walk: 1.3, run: 2.74 },
  crouch: { walk: 0.9, run: 2.74 * 0.7 },
  prone: { walk: 2.74 * 0.28, run: 2.74 * 0.28 },
}
/** 構えている間の速さの割合 (mgo の M4 の aimSpeedScale) */
export const AIM_SPEED_SCALE = 0.55
/** スティックがこれより浅ければ歩く (mgo の WALK_STICK) */
export const WALK_STICK = 0.6
/** 進む向きへ体を回す速さ (rad/s) */
export const TURN_SPEED = 12

/**
 * はしごを登る速さ (m/s)。**歩くより遅い** — 渡っている間が危ないのがはしごの値打ち。
 * mgo の domain/stage/ladder.ts の LADDER_SPEED と同じ値。舞台/sim の決まりなので、試写ではここが持つ
 */
export const LADDER_SPEED = 1.0

/** ローリングを長押しとみなす秒数。押したままこれだけ経つと、伏せて終わる (2026-12-31 本人 OK) */
export const ROLL_HOLD = 0.3

export type Command =
  | { readonly type: 'aim'; readonly held: boolean }
  | { readonly type: 'fire' }
  | { readonly type: 'motion'; readonly motion: Gait }
  /** ローリングのボタンを押した (down) / 離した。押した瞬間に転がり、押していた長さで終わり方を変える */
  | { readonly type: 'roll'; readonly down: boolean }
  | { readonly type: 'stance'; readonly stance: Stance }
  | { readonly type: 'held'; readonly held: Held }
  | { readonly type: 'reload' }
  /** 跳び越える (up: 上へ乗り越える)。目の前に物があるかは舞台が決める (試写では、あるものとする) */
  | { readonly type: 'vault'; readonly up: boolean }
  /** 縁にぶら下がる。below は縁から足の下の床までの高さ (m)。縁という物 (舞台) が決めること (試写では選ぶ)。domain には渡さず、ここで持つ */
  | { readonly type: 'hang'; readonly below: number }
  /**
   * はしごを掴む。above ははしごの上端までの高さ (m)。はしごという物 (舞台) が決めること (試写では選ぶ)。domain には渡さず、ここで持つ。
   * from はどちらの端に立っているか (舞台の事実)。domain には掴む動作を選ぶために与える。上からなら、登った距離は上端までの高さと同じ (残り 0)
   */
  | { readonly type: 'ladder'; readonly above: number; readonly from: LadderEnd }
  | { readonly type: 'climb' }
  | { readonly type: 'drop' }
  /** 吹き飛ばされる (爆風など、外からの出来事)。何をしていても倒れる */
  | { readonly type: 'blast' }
  /** 死ぬ (同上) */
  | { readonly type: 'die' }
  /** 麻酔を 1 発受ける (スタミナが SEDATE_HIT 減る。0 で眠る) */
  | { readonly type: 'sedate' }
  | { readonly type: 'standUp' }
  /**
   * 動かす向きを変えた (x 右・z 前、長さ 0〜1)。walk は歩きのボタン。**倒し具合で止まる・歩く・走るを決める** (浅い・歩きのボタンなら歩く)。
   * 進むのは時間 (tick) で
   */
  | { readonly type: 'move'; readonly x: number; readonly z: number; readonly walk: boolean }
  /** 時間が進んだ (秒)。リロードは domain が時間で進める。yaw はその時のカメラの向き */
  | { readonly type: 'tick'; readonly dt: number; readonly yaw?: number }
  /** 最中の動作 (リロード以外) の型が流れ終わった */
  | { readonly type: 'actDone' }

/**
 * 操作の方針の名前。**application が断った・変えた・足した時に、どの方針でそうしたかを記録に出す**
 */
export type PolicyId =
  /** 残りが 0 の投げる物は、構えを押しても振りかぶらない */
  | 'empty-no-windup'
  /** 投げ終わりに、構えを押したままで残りがあれば構え直す */
  | 'reaim-after-throw'
  /** 動作 (転がる・跳び越える・登る・起き上がる) の間に押した構えは、動作が終わってから効く */
  | 'aim-after-act'
  /** ローリングを押したまま ROLL_HOLD 秒経ったので、伏せて終わるように頼んだ */
  | 'roll-hold-prone'
  /** 倒れたら、構えのボタンは押し直すまで効かない (押しっぱなしを引き継がない。mgo の knockDown と同じ) */
  | 'aim-repress-after-down'

/** 断った・変えた・足した理由。**どの層の、どの決まりか** */
export type Reason =
  | { readonly layer: 'domain'; readonly rule: RuleId; readonly effect: 'refused' | 'adjusted' }
  | { readonly layer: 'application'; readonly rule: PolicyId; readonly effect: 'refused' | 'applied' }

/** 1 つの操作の記録 (試写の記録の 1 行) */
export interface Entry {
  readonly command: Command
  /** した / 決まりに合わせて変えた / 断った / 何も変わらなかった */
  readonly outcome: 'done' | 'changed' | 'refused' | 'same'
  readonly reasons: readonly Reason[]
  readonly before: Player
  readonly after: Player
  /** はしごの上端までの残り (m)。舞台の事実なので Player ではなく記録が持つ。掴まっていなければ null */
  readonly aboveBefore: number | null
  readonly aboveAfter: number | null
  readonly events: readonly Event[]
}

export interface Result {
  readonly control: Control
  /** 起きた出来事 (見た目・音の手掛かり) */
  readonly events: readonly Event[]
  readonly entry: Entry
}

/**
 * 試写の麻酔 1 発で減るスタミナ。**どこに当たったかはまだ無い** ので、mgo の胴 1 発 (25、4 発で眠る) にしておく。
 * 武器 (麻酔銃) と当たった所を入れたら、そちらの数に替える
 */
export const SEDATE_HIT = 25

export function start(player: Player): Control {
  return { player, aimHeld: player.aiming, rollHeld: null, below: null, above: null, climbed: 0, place: { x: 0, z: 0, facing: 0 }, stick: { x: 0, z: 0, walk: false }, yaw: 0, actElapsed: null }
}

/** はしごの上端までの残り (m)。舞台の事実。掴まっていなければ null */
export const aboveLeft = (c: Control): number | null => (c.above === null ? null : Math.max(0, c.above - c.climbed))

/** Player の変化 (domain の答え) と、足した理由 */
interface Step {
  readonly player: Player
  readonly reasons: readonly Reason[]
  readonly events?: readonly Event[]
}

const fromDomain = (notes: readonly Note[]): Reason[] => notes.map((n) => ({ layer: 'domain', rule: n.rule, effect: n.effect }))

export function handle(c: Control, cmd: Command): Result {
  const { control, step } = apply(c, cmd)
  const events = step.events ?? []
  // 同じ理由は 1 つに (持ち替えと構えの当て直しの両方で、同じ決まりが出ることがある)
  const reasons = step.reasons.filter(
    (r, i, all) => all.findIndex((o) => o.layer === r.layer && o.rule === r.rule && o.effect === r.effect) === i,
  )
  const moved = events.length > 0 || !samePlayer(c.player, step.player)
  const outcome: Entry['outcome'] = reasons.some((r) => r.effect === 'adjusted')
    ? 'changed'
    : moved
      ? 'done'
      : reasons.some((r) => r.effect === 'refused')
        ? 'refused'
        : 'same'
  // 何も変わらなければ、受け取った状態をそのまま返す (時間・型の終わりは毎コマ来る。新しい物を作ると画面が毎コマ描き直す)
  const unchanged =
    events.length === 0 &&
    samePlayer(c.player, control.player) &&
    control.rollHeld === c.rollHeld &&
    control.aimHeld === c.aimHeld &&
    control.below === c.below &&
    control.above === c.above &&
    control.climbed === c.climbed &&
    control.place === c.place &&
    control.stick === c.stick &&
    control.yaw === c.yaw &&
    control.actElapsed === c.actElapsed
  return {
    control: unchanged ? c : control,
    events,
    entry: { command: cmd, outcome, reasons, before: c.player, after: step.player, aboveBefore: aboveLeft(c), aboveAfter: aboveLeft(control), events },
  }
}

/** 押している向きから、止まる・歩く・走る (浅い・歩きのボタンなら歩く) */
function gaitOf(stick: Control['stick']): Gait {
  const length = Math.min(1, Math.hypot(stick.x, stick.z))
  return length < 0.05 ? 'still' : stick.walk || length < WALK_STICK ? 'walk' : 'run'
}

/**
 * 時間で進む。**動作の最中・倒れている間・ぶら下がり・はしごでは進まない** (はしごは登った距離で別に数える)。
 * 向きは、構えていればカメラの向き、でなければ進む向きへ TURN_SPEED で回す。変わらなければ同じ物を返す
 */
function advance(place: Place, player: Player, stick: Control['stick'], yaw: number, dt: number): Place {
  const free = player.act === null && player.down === 'none'
  const speed = free ? (MOVE_SPEED[player.stance]?.[player.gait] ?? 0) * (player.aiming ? AIM_SPEED_SCALE : 1) : 0
  const length = Math.hypot(stick.x, stick.z)
  // スティックの前はカメラの前。右はカメラの右
  const fx = Math.sin(yaw), fz = Math.cos(yaw)
  const dx = length > 0 ? (fx * stick.z - fz * stick.x) / length : 0
  const dz = length > 0 ? (fz * stick.z + fx * stick.x) / length : 0
  const moving = speed > 0 && length > 0
  const want = player.aiming && free ? yaw : moving ? Math.atan2(dx, dz) : place.facing
  const turn = Math.atan2(Math.sin(want - place.facing), Math.cos(want - place.facing))
  const step = Math.sign(turn) * Math.min(Math.abs(turn), TURN_SPEED * dt)
  if (!moving && step === 0) return place
  return { x: place.x + (moving ? dx * speed * dt : 0), z: place.z + (moving ? dz * speed * dt : 0), facing: place.facing + step }
}

/**
 * 前へ進む動作の緩急 (進み具合 0〜1 → 距離の割合 0〜1)。**何秒で何m かは domain の決まり** (ACT_MOTION)。ここにあるのは形だけ。
 *
 * 形は**型ごと**に、型に焼かれた腰の進み方から採る (in_place.ts が書き出す actMotion.generated.ts)。1 本の形を使い回すと、
 * 型の進みと体の位置が最大 50cm ずれて足が滑った (転がり始めに体が先に滑り出す・跳び越えの真ん中で半歩先に出る)。
 * 見た目の型を選ぶ決まり (viewmodel の pose.ts) と同じく、しゃがんで始めた転がり・しゃがんで終わる跳び越えは _crouch の形。
 * 伏せて終わる転がりは、分かれる所 (0.93 秒) までは同じ形なので分けない
 */
function profileOf(player: Player): { readonly times: readonly number[]; readonly share: readonly number[] } | null {
  const act = player.act
  if (act === null) return null
  const crouch = player.stance === 'crouch' && (act === 'roll' || player.actEnds === 'crouch')
  return ACT_PROFILE[crouch ? `${act}_crouch` : act] ?? ACT_PROFILE[act] ?? null
}
function motionAt(profile: { readonly times: readonly number[]; readonly share: readonly number[] } | null, t: number): number {
  const x = Math.min(1, Math.max(0, t))
  if (!profile) return x
  const { times, share } = profile
  for (let i = 1; i < times.length; i++) {
    if (x <= times[i]!) {
      const k = (x - times[i - 1]!) / (times[i]! - times[i - 1]!)
      return share[i - 1]! + (share[i]! - share[i - 1]!) * k
    }
  }
  return 1
}

/**
 * 前へ進む動作 (転がる・跳び越える) の分だけ、体の向きへ運ぶ。
 * 距離と長さは domain の決まりで、持っている物・終わり方によらない (型に焼かれた移動では運ばない)
 */
function carry(c: Control, place: Place, player: Player, dt: number): { place: Place; actElapsed: number | null } {
  const motion = player.actMotion
  if (motion === null) return { place, actElapsed: null }
  const before = c.actElapsed ?? 0
  const elapsed = before + dt
  const profile = profileOf(player)
  const forward = motion.meters * (motionAt(profile, elapsed / motion.seconds) - motionAt(profile, before / motion.seconds))
  return {
    place: forward === 0 ? place : { ...place, x: place.x + Math.sin(place.facing) * forward, z: place.z + Math.cos(place.facing) * forward },
    actElapsed: elapsed,
  }
}

/** 倒れた答え。構えのボタンを押していたら、押し直すまで効かないことを記録に出す */
function downed(c: Control, o: Outcome): Step {
  const step = tried(c, o)
  if (!o.ok || !c.aimHeld) return step
  return { ...step, reasons: [...step.reasons, { layer: 'application', rule: 'aim-repress-after-down', effect: 'applied' }] }
}

/** domain の出来事の答えを、Player の変化と理由にする */
function tried(c: Control, o: Outcome): Step {
  return o.ok
    ? { player: o.player, reasons: fromDomain(o.notes), events: [o.event] }
    : { player: c.player, reasons: o.rules.map((rule) => ({ layer: 'domain' as const, rule, effect: 'refused' as const })) }
}

/**
 * 手が離れた (自分で・グリップ切れ) 直後に、舞台が知っている高さで落ちたことを domain に与え、
 * 反応 (強着地・体力・死) を Step に重ねる。出来事は drop 1 つ (fell の drop は同じ出来事の続き)
 */
function landed(c: Control, step: Step): Step {
  const o = step.player.fell(c.below ?? 0)
  if (!o.ok) return step
  return { ...step, player: o.player, reasons: [...step.reasons, ...fromDomain(o.notes)] }
}

function apply(c: Control, cmd: Command): { control: Control; step: Step } {
  const to = (step: Step, patch: Partial<Control> = {}) => {
    const next: Control = { ...c, ...patch, player: step.player }
    // 舞台の事実は、その姿勢の間だけ持つ (ぶら下がりでなくなったら下までの高さは無い、など)
    const control: Control = {
      ...next,
      below: step.player.stance === 'hang' ? next.below : null,
      above: step.player.stance === 'ladder' ? next.above : null,
      climbed: step.player.stance === 'ladder' ? next.climbed : 0,
      actElapsed: step.player.actMotion === null ? null : next.actElapsed,
    }
    return { control, step }
  }
  switch (cmd.type) {
    case 'aim': {
      const aimed = followAim(c.player, cmd.held)
      // 今は構えられないが、動作が終わった後の Player なら構えられる — 動作が終わってから効く (記録に出す)。
      // 動作の名前で決めない (動作を足しても直さなくて済むように)。終わった後の Player を domain に聞く
      const later = cmd.held && !aimed.player.aiming && c.player.act !== null && followAim(c.player.finish(), true).player.aiming
      const reasons: Reason[] = later ? [...aimed.reasons, { layer: 'application', rule: 'aim-after-act', effect: 'applied' }] : [...aimed.reasons]
      return to({ player: aimed.player, reasons }, { aimHeld: cmd.held })
    }
    case 'fire':
      return to(tried(c, c.player.use()))
    case 'reload':
      return to(tried(c, c.player.reload()))
    case 'vault':
      return to(tried(c, c.player.vault(cmd.up, endsOf(c.player))))
    case 'hang': {
      const o = c.player.hang()
      return to(tried(c, o), o.ok ? { below: Math.max(0, cmd.below) } : {})
    }
    case 'ladder': {
      const o = c.player.ladder(cmd.from)
      const above = Math.max(0, cmd.above)
      return to(tried(c, o), o.ok ? { above, climbed: cmd.from === 'top' ? above : 0 } : {})
    }
    case 'climb':
      return to(tried(c, c.player.climb()))
    case 'drop': {
      const o = c.player.drop()
      if (!o.ok) return to(tried(c, o))
      return to(landed(c, { player: o.player, reasons: fromDomain(o.notes), events: [o.event] }))
    }
    // 吹き飛ばされたら、構えのボタンは押し直すまで効かない
    case 'blast':
      return to(downed(c, c.player.blast()), { ...(c.player.blast().ok && { aimHeld: false }) })
    case 'die':
      return to(downed(c, c.player.die()), { ...(c.player.die().ok && { aimHeld: false }) })
    case 'standUp':
      return to(tried(c, c.player.standUp()))
    // 眠ったら、吹き飛ばされた時と同じく構えのボタンは押し直すまで効かない
    case 'sedate': {
      const o = c.player.sedate(SEDATE_HIT)
      if (o.ok && o.event === 'slept') return to(downed(c, o), { aimHeld: false })
      return to(tried(c, o))
    }
    case 'tick': {
      const yaw = cmd.yaw ?? c.yaw
      const t = c.player.tick(cmd.dt)
      let step: Step = { player: t.player, reasons: fromDomain(t.notes), events: t.events }
      if (t.events.includes('drop')) step = landed(c, step)
      // はしごを登る進みは舞台/sim の仕事。登って上端に届いたら、domain に「上端に着いた」と知らせる
      let climbed = c.climbed
      if (step.player.stance === 'ladder' && step.player.act === null && step.player.gait === 'walk' && c.above !== null) {
        climbed = c.climbed + LADDER_SPEED * cmd.dt
        if (climbed >= c.above) {
          const top = step.player.ladderTop()
          if (top.ok) step = { player: top.player, reasons: [...step.reasons, ...fromDomain(top.notes)], events: [...(step.events ?? []), top.event] }
        }
      }
      const carried = carry(c, advance(c.place, step.player, c.stick, yaw, cmd.dt), step.player, cmd.dt)
      const { place, actElapsed } = carried
      if (c.rollHeld === null) return to(step, { climbed, place, yaw, actElapsed })
      // 押したまま ROLL_HOLD 秒を越えた時に 1 度だけ、伏せて終わるように頼み直す
      const held = c.rollHeld + cmd.dt
      if (c.rollHeld >= ROLL_HOLD || held < ROLL_HOLD || step.player.act !== 'roll') return to(step, { rollHeld: held, climbed, place, yaw, actElapsed })
      const prone = step.player.endAs('prone')
      if (!prone.ok) return to({ ...step, reasons: [...step.reasons, ...prone.rules.map((rule) => ({ layer: 'domain' as const, rule, effect: 'refused' as const }))] }, { rollHeld: held, climbed, place, yaw, actElapsed })
      return to({ ...step, player: prone.player, reasons: [...step.reasons, { layer: 'application', rule: 'roll-hold-prone', effect: 'applied' }] }, { rollHeld: held, climbed, place, yaw, actElapsed })
    }
    case 'roll': {
      if (!cmd.down) return to({ player: c.player, reasons: [] }, { rollHeld: null })
      const o = c.player.roll(endsOf(c.player))
      return to(tried(c, o), { rollHeld: o.ok ? 0 : null })
    }
    case 'move': {
      const stick = { x: cmd.x, z: cmd.z, walk: cmd.walk }
      const gait = gaitOf(stick)
      if (gait === c.player.gait) return to({ player: c.player, reasons: [] }, { stick })
      const changed = c.player.change({ gait })
      return to({ player: changed.player, reasons: fromDomain(changed.notes) }, { stick })
    }
    case 'motion': {
      const changed = c.player.change({ gait: cmd.motion })
      return to({ player: changed.player, reasons: fromDomain(changed.notes) })
    }
    case 'stance': {
      const changed = c.player.change({ stance: cmd.stance })
      return to({ player: changed.player, reasons: fromDomain(changed.notes) })
    }
    case 'held': {
      // 持ち替えたら、押したままの構えを新しい物で構え直す
      const changed = c.player.change({ held: cmd.held })
      const aimed = followAim(changed.player, c.aimHeld)
      return to({ player: aimed.player, reasons: [...fromDomain(changed.notes), ...aimed.reasons] })
    }
    case 'actDone': {
      const act = c.player.act
      // リロードの終わりは domain が時間で決める (tick)。型の終わりでは終えない
      if (act === null || act === 'reload') return to({ player: c.player, reasons: [] })
      // 動作の間に断られた動き (押したままの WASD) を、終わった後に当て直す
      const finished = c.player.finish()
      const moved = finished.change({ gait: gaitOf(c.stick) })
      const aimed = followAim(moved.player, c.aimHeld)
      const reasons: Reason[] = [...fromDomain(moved.notes), ...aimed.reasons]
      if (c.aimHeld && aimed.player.aiming) reasons.push({ layer: 'application', rule: act === 'throw' ? 'reaim-after-throw' : 'aim-after-act', effect: 'applied' })
      return to({ player: aimed.player, reasons })
    }
  }
}

/**
 * 転がる・跳び越える時に、どの姿勢で終えるかを頼む。**始めは今の姿勢のまま** (しゃがんで転がればしゃがんで終わる)。
 * あり得る終わり方は domain の表 (ENDS)。ボタンの押し方で分けるのはここ — 転がりを押したまま ROLL_HOLD 秒経ったら、
 * tick で伏せて終わるように頼み直す (2026-12-31 本人「application でローリング開始時の姿勢や押した秒数とかを分岐させる」)
 */
function endsOf(player: Player): Stance {
  return player.stance
}

/**
 * 構えのボタンに Player を合わせる。**残りが 0 の投げる物は振りかぶらない** (方針)。
 */
function followAim(player: Player, held: boolean): Step {
  const windupEmpty = player.kind === 'throwable' && player.left === 0
  const reasons: Reason[] = []
  if (held && windupEmpty) reasons.push({ layer: 'application', rule: 'empty-no-windup', effect: 'refused' })
  const changed = player.change({ aiming: held && !windupEmpty })
  reasons.push(...fromDomain(changed.notes))
  return { player: changed.player, reasons }
}

/** 見える所が同じか (メソッドは毎回新しい Player を返すので、中身で比べる) */
function samePlayer(a: Player, b: Player): boolean {
  return (
    a.gait === b.gait &&
    a.stance === b.stance &&
    a.actEnds === b.actEnds &&
    a.held === b.held &&
    a.aiming === b.aiming &&
    a.act === b.act &&
    a.life === b.life &&
    a.left === b.left &&
    a.reserve === b.reserve &&
    a.down === b.down &&
    a.stamina === b.stamina &&
    a.gripLeft === b.gripLeft &&
    a.sleepLeft === b.sleepLeft &&
    // リロードの進みも見る。見ないと、ほかに何も変わらない時 (伏せて止まっている時など) の tick を捨てて、リロードが終わらない
    a.reloadElapsed === b.reloadElapsed
  )
}
