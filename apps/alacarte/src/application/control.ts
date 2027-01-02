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
import { FALL_GRAVITY } from '../domain/player'
import type { Held } from '../domain/weapon'
import { ACT_PROFILE, CRAWL_HEAD_HEIGHT, CRAWL_PUSH_PHASE, LADDER_TOP, RISE_PROFILE, ROLL_HANDS_DOWN } from './actMotion.generated'
import { BODY_RADIUS, FLAT_STAGE, STEP_DOWN, STEP_UP, groundAt, headroomAt, ladderAt, moveOn, rollOnto, standAt, vaultAhead, type LadderGrip, type Stage } from './stage'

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
  /** ステージ (固い物・梯子・湧く所)。舞台の事実 (domain は持たない)。進む時に当たる・足元に合わせる */
  readonly stage: Stage
  /**
   * 宙にいる間 (縁から出た): 落ち始めた高さ (m)、下向きの速さ (m/s)、横の速さ (m/s)。足が着いていれば null。
   * 歩いて出たら domain は落ちる (fall)、転がって出たら転がったまま (着いた先でも転がり続ける)
   */
  readonly fall: { readonly from: number; readonly vy: number; readonly vx: number; readonly vz: number } | null
  /** 転がって物の上へ乗る途中: 乗る面の高さ (m) と、上がり切ったら進む先。上がり切るまで毎コマ見直さない (途中で当たらないと読んで落ちた) */
  readonly rollLift: { readonly top: number; readonly x: number; readonly z: number } | null
  /**
   * 跳び越える・上へ乗る間: 始めの足元の高さ・物の上面の高さ・前へ進む距離・型を流し始めた所 (進み具合)・縁までの距離・始めの位置・
   * 持ち上げる高さ (跳び越える時、足が上面を越える分)。物を見ずに跳んだ (試験・手動) 時は null
   */
  /** 掴んでいるはしご (舞台の事実)。登った高さ climbed で体の高さを決め、登り切ったら面の向こうへ立つ。はしごを離れたら null */
  readonly ladder: LadderGrip | null
  /** 登り切っている間: 始めた時の足元の高さと、始めてからの時間。体の高さ・前への位置は型の上がり方 (LADDER_TOP) で決める */
  readonly ladderTop: { readonly from: number; readonly elapsed: number } | null
  readonly vault: { readonly from: number; readonly top: number; readonly meters: number; readonly start: number; readonly edge: number; readonly x: number; readonly z: number; readonly lift: Lift } | null
}

/** 乗る時、床に着いた足と縁の間に空ける長さ (m) */
const VAULT_UP_TOE_GAP = 0.05
/**
 * 縁が近い時、乗る型をどこから流すか (進み具合 0〜1)。床に着いた一番前のつま先が、縁の VAULT_UP_TOE_GAP 手前に収まる所
 * (型から採った RISE_PROFILE の ahead)。縁が 0.7m 先なら始めから、近ければ踏み出しを飛ばす (2027-01-03 本人「A でやってみる？」)
 */
function vaultStart(clip: string, edge: number): number {
  const profile = RISE_PROFILE[clip]
  if (!profile) return 0
  const room = edge - VAULT_UP_TOE_GAP
  const { times, ahead } = profile
  for (let i = 0; i < times.length; i++) {
    if (ahead[i]! <= room) {
      if (i === 0) return 0
      // 前のコマとの間で、ちょうど収まる所
      const t = ahead[i - 1]! === ahead[i]! ? 1 : (ahead[i - 1]! - room) / (ahead[i - 1]! - ahead[i]!)
      return times[i - 1]! + (times[i]! - times[i - 1]!) * Math.min(1, Math.max(0, t))
    }
  }
  return 0
}

/** 跳び越える・上へ乗る時に流す型 (しゃがんで跳んでしゃがんで終わる時は _crouch。viewmodel の pose と同じ選び方) */
function clipOfVault(player: Player): string {
  const name = player.act === 'vaultUp' ? 'vault_up' : 'vault'
  return player.stance === 'crouch' && player.actEnds === 'crouch' ? `${name}_crouch` : name
}

/** 型が前提にしている塀を探す時の、塀の厚さ (m) と、足が一番高い所から下がってよい高さ (m) */
const OVER_DEPTH = 0.3
const OVER_SLACK = 0.1
const overEdges = new Map<string, number>()
/**
 * 跳び越える型が前提にしている縁の距離 (始めの体の中心から、m)。型から採った足の前後・高さと進み方で、厚さ OVER_DEPTH の塀を
 * 手前から置いてみて、塀の上を通る足の一番低い所が、両足が一番高い所 (約 0.98m) から OVER_SLACK 以内に入る一番近い距離。
 * 跳び越える型では約 1.0m。これより近い縁では、足が低いうちに塀を越えて塀にめり込んだ (2027-01-03 本人「これも多分モーションの最初切る必要ある？」)
 */
function overEdge(clip: string, profile: { readonly times: readonly number[]; readonly share: readonly number[] } | null, meters: number): number {
  const key = `${clip}:${meters}`
  const known = overEdges.get(key)
  if (known !== undefined) return known
  const shape = RISE_PROFILE[clip]
  let found = 0
  if (shape) {
    const peak = Math.max(...shape.feetHeight.map((h) => Math.min(...h)))
    for (let e = 0; e <= 2; e += 0.05) {
      let low = Infinity
      for (let p = 0; p <= 1; p += 0.005) {
        const traveled = meters * motionAt(profile, p)
        for (const side of [0, 1]) {
          const at = traveled + sampleAt(shape.times, shape.feetForward.map((f) => f[side]!), p)
          if (at > e && at < e + OVER_DEPTH) low = Math.min(low, sampleAt(shape.times, shape.feetHeight.map((h) => h[side]!), p))
        }
      }
      if (low >= peak - OVER_SLACK) {
        found = e
        break
      }
    }
  }
  overEdges.set(key, found)
  return found
}

/** 縁が型の前提 (overEdge) より近い時、型をどこから流すか: その所から型のまま進むと、縁が前提の位置に来る所 */
function overStart(clip: string, profile: { readonly times: readonly number[]; readonly share: readonly number[] } | null, meters: number, edge: number): number {
  const short = overEdge(clip, profile, meters) - edge
  if (short <= 0) return 0
  for (let p = 0; p <= 1; p += 0.005) if (meters * motionAt(profile, p) >= short) return p
  return 0
}

/** 登り切る型で体が上がる高さ (m、型の最後)。足がこれだけ上端より下に来たら登り切る型を始める */
const ladderTopRise = () => LADDER_TOP.rise[LADDER_TOP.rise.length - 1]!

/** 跳び越える時、足と上面の間に空ける高さ (m) */
const VAULT_FOOT_CLEARANCE = 0.03
/** 持ち上げる高さの上限 (m)。VAULT_MAX (1.2) の塀でこれを超えたら型が合っていない */
const VAULT_LIFT_MAX = 0.6
/** 足が塀の上にある間の前後で、体を上げ下げする長さ (進み具合) */
const VAULT_LIFT_EASE = 0.15
/** 跳び越える時の持ち上げ: 高さ (m) と、足が塀の上にある間 (進み具合)。持ち上げない時は height 0 */
interface Lift {
  readonly height: number
  readonly from: number
  readonly to: number
  /** 上げ始める所。型を途中から流した時は、その所より前にしない (いきなり浮かない) */
  readonly rise: number
}
const NO_LIFT: Lift = { height: 0, from: 0, to: 0, rise: 0 }
/**
 * 跳び越える時に体を持ち上げる高さ (2027-01-03 本人「B で行ってみるか」= 1.2m の塀も跳べるまま)。型は約 1.0m の塀用で、足は 0.98m までしか
 * 上がらない。進み具合ごとに、足 (型から採った前後と高さ) が塀の上 (縁〜向こうの縁) にある所で、上面を越えるのに足りない高さを採り、
 * 一番大きいものを取る。その間は持ち上げたまま、前後 VAULT_LIFT_EASE で滑らかに上げ下げする。低い塀なら持ち上げない
 */
function vaultLift(clip: string, profile: { readonly times: readonly number[]; readonly share: readonly number[] } | null, start: number, meters: number, from: number, ahead: { readonly top: number; readonly edge: number; readonly far: number }): Lift {
  const shape = RISE_PROFILE[clip]
  if (!shape) return NO_LIFT
  const scale = meters / (1 - motionAt(profile, start) || 1)
  let height = 0
  let first = Number.NaN
  let last = Number.NaN
  for (let p = start; p <= 1; p += 0.01) {
    const traveled = scale * (motionAt(profile, p) - motionAt(profile, start))
    for (const side of [0, 1]) {
      const at = traveled + sampleAt(shape.times, shape.feetForward.map((f) => f[side]!), p)
      // 塀の上にある足だけ (手前の面に沿って上がる足は数えない)
      if (at <= ahead.edge || at >= ahead.far) continue
      const short = ahead.top + VAULT_FOOT_CLEARANCE - from - sampleAt(shape.times, shape.feetHeight.map((h) => h[side]!), p)
      if (short <= 0) continue
      height = Math.max(height, short)
      if (Number.isNaN(first)) first = p
      last = p
    }
  }
  if (height === 0) return NO_LIFT
  return { height: Math.min(height, VAULT_LIFT_MAX), from: first, to: last, rise: Math.max(start, first - VAULT_LIFT_EASE) }
}

/** 進み具合 p での持ち上げの高さ */
function liftAt(lift: Lift, p: number): number {
  if (lift.height === 0) return 0
  const ease = (x: number) => x * x * (3 - 2 * x)
  if (p < lift.from) return lift.height * ease(Math.min(1, Math.max(0, (p - lift.rise) / (lift.from - lift.rise || 1))))
  if (p > lift.to) return lift.height * ease(Math.max(0, 1 - (p - lift.to) / VAULT_LIFT_EASE))
  return lift.height
}

/**
 * 上へ乗った後、縁からどれだけ上に入るか (m、体の中心)。進む距離は縁までの距離 + これ (mgo の soldier.ts VAULT_UP_ONTO と同じ)。
 * 決まった距離 (1.13m) で進むと、縁から離れて押した時に脚が上がる前に縁へめり込んだ (2027-01-02 本人「縁にぶつかって貫通するような見た目」)
 */
const VAULT_UP_ONTO = 0.4

/** 落ちる時の重力 (m/s²)。domain の着地の決まりと同じ値 (落ちた高さから速さを出す側と食い違わないよう、domain から読む) */
const GRAVITY = FALL_GRAVITY

/** 舞台の上の位置 (m、y は足元の高さ) と向き (rad、0 は +z、+x へ回ると増える) */
export interface Place {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly facing: number
}

/** 体の高さ (m) = 判定の頭の高さ (domain) + 頭の上の分。天井の下を通れるか (伏せてしか通れない通路) をこれで見る */
const HEAD_TOP = 0.15
/**
 * 当たり判定の体の高さ (足元から頭の上まで)。伏せは這う型で測った頭の高さ (CRAWL_HEAD_HEIGHT) から — domain の頭の高さ (撃たれる判定、
 * 伏せは 0.5) は起き上がりの途中も含めて高めに採った値で、通路に入れるかに使うと体が上下に太すぎた
 * (2027-01-03 本人「もう少し扁平でいいよ、そしたら prone しか通れない通路をもっと天井低くできるでしょ」)
 */
const bodyHeight = (player: Player) => (player.stance === 'prone' ? CRAWL_HEAD_HEIGHT : player.headHeight) + HEAD_TOP

/** 当たり判定の体 (カプセル): 半径と、足元から頭の上までの高さ。試写でカプセルを描くため */
export function bodyOf(c: Control): { readonly radius: number; readonly height: number } {
  return { radius: BODY_RADIUS, height: bodyHeight(c.player) }
}
/** 乗る型 (vault_up) で乗れる高さ (m)。動作が終わった時、体の下の面がこれまで高ければ上に乗せる (mgo の跳べる上限 VAULT_MAX 1.2 + 少し) */
const SETTLE_UP = 1.3

/** スティックがこれより浅ければ歩く (mgo の WALK_STICK) */
export const WALK_STICK = 0.6
/** 進む向きへ体を回す速さ (rad/s) */
export const TURN_SPEED = 12

/**
 * ローリングを長押しとみなす秒数 (転がり始めてから)。押したままこれだけ経つと、伏せて終わる。
 * **転がる長さ (domain の ACT_MOTION、1.6 秒) の後半に入るまで押し続けた時だけ** (2027-01-02 本人「roll モーションの後半部分まで roll button を
 * 長押ししていた時だけ prone で終わるようにして、今結構簡単に prone で終わるようになってる」。前は 0.3 秒)。
 * 伏せて終わる型は 28 コマ目 (0.93 秒) から分かれる (tools/compose の ROLL_PRONE) ので、それより前に決める
 */
export const ROLL_HOLD = 0.8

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
  /** 跳び越える。越えるか乗るかは前の物で決まる (stage.ts の vaultAhead)。up を渡すと物を見ずにそれで跳ぶ (試験・試写の手動) */
  | { readonly type: 'vault'; readonly up?: boolean }
  /** 縁にぶら下がる。below は縁から足の下の床までの高さ (m)。縁という物 (舞台) が決めること (試写では選ぶ)。domain には渡さず、ここで持つ */
  | { readonly type: 'hang'; readonly below: number }
  /**
   * はしごを掴む。above ははしごの上端までの高さ (m)。はしごという物 (舞台) が決めること (試写では選ぶ)。domain には渡さず、ここで持つ。
   * from はどちらの端に立っているか (舞台の事実)。domain には掴む動作を選ぶために与える。上からなら、登った距離は上端までの高さと同じ (残り 0)
   */
  | { readonly type: 'ladder'; readonly above: number; readonly from: LadderEnd }
  /** はしごを掴む (G)。近くのはしごは舞台が探す。下の端からだけ (降りるは domain にまだ無い) */
  | { readonly type: 'grabLadder' }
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
  /** 時間が進んだ。yaw はカメラの向き、phase は流れている型の再生位置 (0..1、這う時の進み方に使う。無ければ等速) */
  | { readonly type: 'tick'; readonly dt: number; readonly yaw?: number; readonly phase?: number }
  /** 最中の動作 (リロード以外) の型が流れ終わった */
  | { readonly type: 'actDone' }
  /** ステージを替えた (読み込んだ)。湧く所へ置き直す */
  | { readonly type: 'stage'; readonly stage: Stage }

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
  /** 伏せて縁まで這ったので、落ちずにしゃがみに起き上がった */
  | 'prone-edge'
  /** 前に跳び越える・乗る物が無い (高さ 0.3〜1.2m、越えた先か上に立てる所) */
  | 'nothing-to-vault'
  /** 手の届く所 (面から 0.85m・下の端) にはしごが無い */
  | 'no-ladder'
  /** 天井が低くて、立つ・しゃがむと頭がつかえる (伏せてしか通れない通路) */
  | 'low-ceiling'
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

export function start(player: Player, stage: Stage = FLAT_STAGE): Control {
  return { player, aimHeld: player.aiming, rollHeld: null, below: null, above: null, climbed: 0, place: spawnOf(stage), stick: { x: 0, z: 0, walk: false }, yaw: stage.spawn.facing, actElapsed: null, stage, fall: null, rollLift: null, vault: null, ladder: null, ladderTop: null }
}

const spawnOf = (stage: Stage): Place => ({ x: stage.spawn.x, y: stage.spawn.y, z: stage.spawn.z, facing: stage.spawn.facing })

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
    control.actElapsed === c.actElapsed &&
    control.stage === c.stage &&
    control.fall === c.fall &&
    control.rollLift === c.rollLift &&
    control.vault === c.vault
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
 * 時間で進む。速さは domain の体が答える (動作の最中・倒れている間・ぶら下がり・はしごでは 0。はしごは登った距離で別に数える)。
 * 向きは、構えていればカメラの向き、でなければ進む向きへ TURN_SPEED で回す。変わらなければ同じ物を返す
 */
/*
 * 這う時の進み方 (mgo の motion.ts crawlSurge と同じ式)。**等速で滑らず、手足が地面を掻いた所でぐいと前へ出る。**
 * 這う型 (crawl_f、3.90 秒) の 1 周に蹴りが 2 回。**蹴りの位相は型から測る** (in_place.ts が書き出す CRAWL_PUSH_PHASE)。
 * mgo の 0.19 を手で置いていた頃は、手も入れた蹴りより 0.25 秒遅れていた (2027-01-02 本人「タイミング合ってる？」)。
 * 山の間も少し (CRAWL_FLOOR) 進む — 0 だと 1 周に 2 回止まって、引っ掛かって見える。**均すと 1** なので、速さ (domain) は変わらない
 */
const CRAWL_PUSHES = 2
const CRAWL_SHARP = 2
const CRAWL_FLOOR = 0.15
export function crawlSurge(phase: number): number {
  const wave = 0.5 + 0.5 * Math.cos(2 * Math.PI * CRAWL_PUSHES * (phase - CRAWL_PUSH_PHASE))
  const shaped = CRAWL_FLOOR + (1 - CRAWL_FLOOR) * wave ** CRAWL_SHARP
  // 均して 1 になるよう割る。cos^2 の平均は 3/8
  return shaped / (CRAWL_FLOOR + (1 - CRAWL_FLOOR) * 0.375)
}

/*
 * 伏せた体の長さ (mgo の soldier.ts BODY_BOX.prone・PRONE_EDGE_DROP と同じ)。**中心の筒だけだと頭が縁の外 (宙) に出る。**
 * 頭 (前 PRONE_FRONT) か足 (後ろ PRONE_BACK) の下が PRONE_EDGE_DROP より深ければ、縁で止まってしゃがみに起き上がる
 * (2027-01-02 本人「縁まで prone したら体勢が変わる」)。それより浅い段はそのまま這い降りる
 */
const PRONE_FRONT = 0.65
const PRONE_BACK = 0.95
const PRONE_EDGE_DROP = 0.6
function proneOverEdge(stage: Stage, place: Place): boolean {
  const fx = Math.sin(place.facing), fz = Math.cos(place.facing)
  return [PRONE_FRONT, -PRONE_BACK].some((reach) => place.y - groundAt(stage, place.x + fx * reach, place.z + fz * reach, place.y) >= PRONE_EDGE_DROP)
}

function advance(stage: Stage, place: Place, player: Player, stick: Control['stick'], yaw: number, dt: number, phase?: number): Place {
  // 速さは体の性能 (domain の Body が答える。動作の最中・倒れている間・ぶら下がり・はしごでは 0)。
  // 伏せて這う間 (構えていない) は、這う型の再生位置で緩急を付ける
  const crawling = player.stance === 'prone' && !player.aiming && player.act === null && phase !== undefined
  const speed = player.speed * (crawling ? crawlSurge(phase) : 1)
  const length = Math.hypot(stick.x, stick.z)
  // スティックの前はカメラの前。右はカメラの右
  const fx = Math.sin(yaw), fz = Math.cos(yaw)
  const dx = length > 0 ? (fx * stick.z - fz * stick.x) / length : 0
  const dz = length > 0 ? (fz * stick.z + fx * stick.x) / length : 0
  const moving = speed > 0 && length > 0
  const want = player.aiming && player.act === null && player.down === 'none' ? yaw : moving ? Math.atan2(dx, dz) : place.facing
  const turn = Math.atan2(Math.sin(want - place.facing), Math.cos(want - place.facing))
  const step = Math.sign(turn) * Math.min(Math.abs(turn), TURN_SPEED * dt)
  if (!moving && step === 0) return place
  if (!moving) return { ...place, facing: place.facing + step }
  // 壁で止まり (当たらない向きへは滑る)、足元は坂・段に合わせる (stage.ts)
  const m = moveOn(stage, place.x, place.y, place.z, place.x + dx * speed * dt, place.z + dz * speed * dt, bodyHeight(player))
  return { x: m.x, y: m.y, z: m.z, facing: place.facing + step }
}

/**
 * 前へ進む動作の緩急 (進み具合 0〜1 → 距離の割合 0〜1)。**何秒で何m かは domain の決まり** (ACT_MOTION)。ここにあるのは形だけ。
 *
 * 形は**型ごと**に、型に焼かれた腰の進み方から採る (in_place.ts が書き出す actMotion.generated.ts)。1 本の形を使い回すと、
 * 型の進みと体の位置が最大 50cm ずれて足が滑った (転がり始めに体が先に滑り出す・跳び越えの真ん中で半歩先に出る)。
 * 見た目の型を選ぶ決まり (viewmodel の pose.ts) と同じく、しゃがんで始めた転がり・しゃがんで終わる跳び越えは _crouch の形。
 * 伏せて終わる転がりは _prone の形。長押しで終わり方が途中で替わっても跳ばないよう、分かれる所 (0.93 秒) までは同じ形 (in_place.ts の ROLL_SPLIT)
 */
function profileOf(player: Player): { readonly times: readonly number[]; readonly share: readonly number[] } | null {
  const act = player.act
  if (act === null) return null
  const crouch = player.stance === 'crouch' && (act === 'roll' || player.actEnds === 'crouch')
  const prone = act === 'roll' && player.actEnds === 'prone'
  const name = `${act}${crouch ? '_crouch' : ''}${prone ? '_prone' : ''}`
  return ACT_PROFILE[name] ?? ACT_PROFILE[act] ?? null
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
/** 転がって物の上へ乗る時、体を上げる速さ (m/s)。腰の高さ (1m) を 0.25 秒で上がる。上がり切るまで前へは進まない */
const ROLL_RISE_RATE = 4

function carry(c: Control, place: Place, player: Player, dt: number): { place: Place; actElapsed: number | null; rollLift: Control['rollLift'] } {
  const motion = player.actMotion
  if (motion === null) return { place, actElapsed: null, rollLift: null }
  const before = c.actElapsed ?? 0
  const elapsed = before + dt
  const profile = profileOf(player)
  // 上へ乗る時は、縁までの距離に合わせて進む (VAULT_UP_ONTO)。途中から流したら、残りの進みでその距離を運ぶ
  const over = player.act === 'vault' || player.act === 'vaultUp' ? c.vault : null
  const meters = over !== null ? over.meters / (1 - motionAt(profile, over.start) || 1) : motion.meters
  const forward = meters * (motionAt(profile, elapsed / motion.seconds) - motionAt(profile, before / motion.seconds))
  // 物の上へ上がっている途中。上がり切ったら、乗ると決めた所 (物の上) へ進む
  if (c.rollLift !== null && player.act === 'roll') {
    const lift = c.rollLift
    const y = Math.min(lift.top, place.y + ROLL_RISE_RATE * dt)
    if (y < lift.top) return { place: { ...place, y }, actElapsed: elapsed, rollLift: lift }
    return { place: { ...place, x: lift.x, y, z: lift.z }, actElapsed: elapsed, rollLift: null }
  }
  if (forward === 0) return { place, actElapsed: elapsed, rollLift: null }
  const toX = place.x + Math.sin(place.facing) * forward
  const toZ = place.z + Math.cos(place.facing) * forward
  // 転がる間は壁で止まる。跳び越える・乗る間は物を越えるので当てない (高さは動作の後に合わせる: settle)
  if (player.act === 'roll') {
    const m = moveOn(c.stage, place.x, place.y, place.z, toX, toZ, bodyHeight(player))
    // 腰の高さまでの物に当たったら、その上へ転がって乗る (stage.ts の rollOnto)。上がり切るまではその場で体を上げる。
    // 乗れるのは跳び込んでいる間 = 手が地面に着くまで (型から測った ROLL_HANDS_DOWN)。手を着いた後 (転がっている最中) は当たって止まる。
    // 上がり始めたら、手が着く所を過ぎても上がり切る (rollLift)
    const diving = before / motion.seconds <= ROLL_HANDS_DOWN
    const onto = m.stoppedBy === 'wall' && diving ? rollOnto(c.stage, place.x, place.y, place.z, toX, toZ, bodyHeight(player)) : null
    if (onto !== null) {
      const lift = { top: onto, x: toX, z: toZ }
      const y = Math.min(onto, place.y + ROLL_RISE_RATE * dt)
      if (y < onto) return { place: { ...place, y }, actElapsed: elapsed, rollLift: lift }
      return { place: { ...place, x: toX, y, z: toZ }, actElapsed: elapsed, rollLift: null }
    }
    return { place: { ...place, x: m.x, y: m.y, z: m.z }, actElapsed: elapsed, rollLift: null }
  }
  // 上へ乗る間は、型から採った上がり方 (足が台へ上がっていく形) で、本当の台の高さまで体を上げる。型の腰からは抜いてある
  // 縁を越えた足が台の上面より下にならないよう、その分だけ早く上げる (型から採った足の前後と高さ。縁が近い時に効く)
  // 跳び越える間は、足が塀の上にある間だけ、上面を越える分 (lift) 体を持ち上げる
  if (player.act === 'vault' && c.vault !== null) {
    const y = c.vault.from + liftAt(c.vault.lift, elapsed / motion.seconds)
    return { place: { ...place, x: toX, y, z: toZ }, actElapsed: elapsed, rollLift: null }
  }
  if (player.act === 'vaultUp' && c.vault !== null) {
    const { from, top, edge } = c.vault
    const shape = RISE_PROFILE[clipOfVault(player)]
    const progress = elapsed / motion.seconds
    let y = from + (top - from) * riseAt(shape, progress)
    if (shape) {
      const traveled = (toX - c.vault.x) * Math.sin(place.facing) + (toZ - c.vault.z) * Math.cos(place.facing)
      for (const side of [0, 1]) {
        const ahead = traveled + sampleAt(shape.times, shape.feetForward.map((f) => f[side]!), progress)
        if (ahead > edge) y = Math.max(y, Math.min(top, top - sampleAt(shape.times, shape.feetHeight.map((h) => h[side]!), progress)))
      }
    }
    // 一度上げたら下げない
    return { place: { ...place, x: toX, y: Math.max(y, place.y), z: toZ }, actElapsed: elapsed, rollLift: null }
  }
  return { place: { ...place, x: toX, z: toZ }, actElapsed: elapsed, rollLift: null }
}

/** 進み具合 x (0〜1) での値 (間は線形) */
function sampleAt(times: readonly number[], values: readonly number[], x: number): number {
  for (let i = 1; i < times.length; i++) if (x <= times[i]!) return values[i - 1]! + ((values[i]! - values[i - 1]!) * (x - times[i - 1]!)) / (times[i]! - times[i - 1]! || 1)
  return values[values.length - 1]!
}

/** 上がり方の形から、進み具合 x (0〜1) の上がりの割合 */
function riseAt(profile: { readonly times: readonly number[]; readonly rise: readonly number[] } | undefined, x: number): number {
  if (!profile) return x >= 1 ? 1 : 0
  const { times, rise } = profile
  for (let i = 1; i < times.length; i++) if (x <= times[i]!) return rise[i - 1]! + ((rise[i]! - rise[i - 1]!) * (x - times[i - 1]!)) / (times[i]! - times[i - 1]! || 1)
  return 1
}

/**
 * 動作の後、足元を合わせる。乗る型 (vault_up) で箱の上へ進んだら、その面 (SETTLE_UP まで) に乗せる。
 * 動作の最中 (跳び越えて物の上を通っている間) は合わせない — 型が体を上げているので、足すと二重に跳ねる
 */
function settle(stage: Stage, place: Place, player: Player): Place {
  if (player.act !== null) return place
  const ground = standAt(stage, place.x, place.z, place.y + SETTLE_UP - STEP_UP, bodyHeight(player))
  return ground > place.y + 1e-6 ? { ...place, y: ground } : place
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

/**
 * 宙にいる間 (縁から出た)。mgo の stepMovement と同じく、**横は出た時の勢いのまま** (空中でスティックは効かない、AIR_CONTROL 0)、
 * 縦は重力。**転がって出たら、転がる動作のまま進む** (転がりの進み方で横へ。少し離れた所へ転がって飛び乗る。2027-01-02 本人)。
 * 宙で転がり終えたら、そこから落ちる (walkOff)。
 * 足元の面に届いたら、落ちた高さを domain に与え (fell)、反応 (膝を曲げる・受け身・体力・死) を重ねる。転がったまま軽く着いたら、転がり続ける
 */
function airborne(c: Control, step: Step, dt: number, to: (step: Step, patch?: Partial<Control>) => { control: Control; step: Step }, patch: Partial<Control>) {
  const fall = c.fall!
  let s = step
  if (s.player.act !== 'roll' && s.player.act !== 'fall') {
    const off = s.player.walkOff()
    if (off.ok) s = { player: off.player, reasons: [...s.reasons, ...fromDomain(off.notes)], events: [...(s.events ?? []), off.event] }
  }
  let x: number, z: number
  let actElapsed: number | null = null
  if (s.player.act === 'roll') {
    const carried = carry(c, c.place, s.player, dt)
    ;({ x, z } = carried.place)
    actElapsed = carried.actElapsed
  } else {
    const m = moveOn(c.stage, c.place.x, c.place.y, c.place.z, c.place.x + fall.vx * dt, c.place.z + fall.vz * dt, bodyHeight(s.player))
    ;({ x, z } = m)
  }
  const vx = (x - c.place.x) / dt
  const vz = (z - c.place.z) / dt
  const vy = fall.vy + GRAVITY * dt
  const y = c.place.y - vy * dt
  const ground = standAt(c.stage, x, z, c.place.y, bodyHeight(s.player))
  if (y > ground) return to(s, { ...patch, place: { ...c.place, x, y, z }, fall: { ...fall, vy, vx, vz }, actElapsed })
  const place = { ...c.place, x, y: ground, z }
  const o = s.player.fell(fall.from - ground)
  if (!o.ok) return to(s, { ...patch, place, fall: null, actElapsed })
  // 転がったまま軽く着いた — 何も変わらない (出来事も出さない。出すと転がる型を流し直す)
  if (o.player.act === 'roll') return to({ ...s, player: o.player }, { ...patch, place, fall: null, actElapsed })
  return to({ player: o.player, reasons: [...s.reasons, ...fromDomain(o.notes)], events: [...(s.events ?? []), o.event] }, { ...patch, place, fall: null, actElapsed })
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
      // 宙にいるかは舞台の事実。着いた時 (airborne)・ステージを替えた時だけ消す
      rollLift: step.player.act === 'roll' ? next.rollLift : null,
      vault: step.player.act === 'vault' || step.player.act === 'vaultUp' ? next.vault : null,
      ladder: step.player.stance === 'ladder' || step.player.act === 'ladderTop' ? next.ladder : null,
      ladderTop: step.player.act === 'ladderTop' ? (next.ladderTop ?? { from: next.place.y, elapsed: 0 }) : null,
    }
    // はしごを登った高さで体の高さを決める。登り切る動作が終わったら、面の向こう (上端の高さ) へ立つ。
    // 死んだ・手を離したなどでそれ以外に離れたら、その下の床へ下ろす
    if (c.ladder !== null) {
      const grip = c.ladder
      // 登り切っている間: 型の上がり方で体を上げ、上がり切る頃に面の向こうへ進む
      if (control.ladder !== null && control.ladderTop !== null) {
        const { from, elapsed } = control.ladderTop
        const p = Math.min(1, elapsed / LADDER_TOP.seconds)
        const lifted = sampleAt(LADDER_TOP.times, LADDER_TOP.rise, p) * ((grip.ladder.max[1] - from) / ladderTopRise())
        // 面の向こうへは、腰がほぼ上がり切ってから足が止まるまで (型から測った stepFrom〜stepTo) に進む。上端に立って踏み直す歩みに合わせる。
        // 足が止まった後も進めると滑って見え (本人「slide してるみたい」)、踏み上がる一歩だけに詰めると速すぎた (本人「ギュンって一歩素早すぎない？」)
        const k = Math.min(1, Math.max(0, (p - LADDER_TOP.stepFrom) / (LADDER_TOP.stepTo - LADDER_TOP.stepFrom)))
        const over = k * k * (3 - 2 * k)
        return { control: { ...control, place: { ...control.place, facing: grip.facing, x: grip.x + (grip.overX - grip.x) * over, z: grip.z + (grip.overZ - grip.z) * over, y: from + lifted } }, step }
      }
      if (control.ladder !== null && step.player.stance === 'ladder') {
        return { control: { ...control, place: { ...control.place, x: grip.x, z: grip.z, facing: grip.facing, y: grip.ladder.min[1] + Math.min(control.climbed, grip.ladder.max[1] - grip.ladder.min[1]) } }, step }
      }
      if (control.ladder === null && step.player.act !== 'ladderTop') {
        const over = c.player.act === 'ladderTop' || c.ladderTop !== null
        const place = over
          ? { ...control.place, x: grip.overX, z: grip.overZ, y: grip.ladder.max[1] }
          : { ...control.place, y: standAt(c.stage, control.place.x, control.place.z, control.place.y, bodyHeight(step.player)) }
        return { control: { ...control, place }, step }
      }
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
    case 'vault': {
      if (cmd.up !== undefined) return to(tried(c, c.player.vault(cmd.up, endsOf(c.player))))
      // 前に跳べる物が無ければ跳ばない。物の事実は舞台 (application) が持つ
      const ahead = vaultAhead(c.stage, c.place.x, c.place.y, c.place.z, c.place.facing)
      if (ahead === null) return to({ player: c.player, reasons: [{ layer: 'application', rule: 'nothing-to-vault', effect: 'refused' }] })
      const o = c.player.vault(ahead.up, endsOf(c.player))
      if (!o.ok || o.player.actMotion === null) return to(tried(c, o))
      // 縁が近ければ、床に着いた足が縁の手前に収まる所から型を流す (踏み出しを飛ばす)
      const clip = clipOfVault(o.player)
      const motion = o.player.actMotion
      const profile = profileOf(o.player)
      // 跳び越える時は、型が前提にしている縁の距離 (overEdge) に合わせて、近い分だけ型の始めを切る。進む距離は型のまま (残りの分)
      const startAt = ahead.up ? vaultStart(clip, ahead.edge) : Math.max(vaultStart(clip, ahead.edge), overStart(clip, profile, motion.meters, ahead.edge))
      const meters = ahead.up ? ahead.edge + VAULT_UP_ONTO : motion.meters * (1 - motionAt(profile, startAt))
      const from = c.place.y
      const lift = ahead.up ? NO_LIFT : vaultLift(clip, profile, startAt, meters, from, ahead)
      return to(tried(c, o), { vault: { from, top: ahead.top, meters, start: startAt, edge: ahead.edge, x: c.place.x, z: c.place.z, lift }, actElapsed: startAt * motion.seconds })
    }
    case 'hang': {
      const o = c.player.hang()
      return to(tried(c, o), o.ok ? { below: Math.max(0, cmd.below) } : {})
    }
    case 'ladder': {
      const o = c.player.ladder(cmd.from)
      const above = Math.max(0, cmd.above)
      return to(tried(c, o), o.ok ? { above, climbed: cmd.from === 'top' ? above : 0 } : {})
    }
    case 'grabLadder': {
      const grip = ladderAt(c.stage, c.place.x, c.place.y, c.place.z, bodyHeight(c.player))
      // 下の端から掴める所 (足元が下端から段差の内)。上から掴んで降りるは、降りる動きが domain にまだ無い
      if (grip === null || Math.abs(c.place.y - grip.ladder.min[1]) > STEP_UP) return to({ player: c.player, reasons: [{ layer: 'application', rule: 'no-ladder', effect: 'refused' }] })
      const o = c.player.ladder('bottom')
      if (!o.ok) return to(tried(c, o))
      return to(tried(c, o), { above: grip.ladder.max[1] - c.place.y, climbed: 0, ladder: grip, place: { x: grip.x, y: c.place.y, z: grip.z, facing: grip.facing } })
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
      if (step.player.climbSpeed > 0 && c.above !== null) {
        climbed = c.climbed + step.player.climbSpeed * cmd.dt
        // 登り切る型は体を LADDER_TOP の最後の rise だけ引き上げて上端に立つ。足がその分だけ下に来た所で始める
        if (climbed >= c.above - ladderTopRise()) {
          const top = step.player.ladderTop()
          if (top.ok) step = { player: top.player, reasons: [...step.reasons, ...fromDomain(top.notes)], events: [...(step.events ?? []), top.event] }
        }
      }
      if (c.ladderTop !== null && step.player.act === 'ladderTop') return to(step, { climbed, yaw, ladderTop: { ...c.ladderTop, elapsed: c.ladderTop.elapsed + cmd.dt } })
      if (c.fall !== null) return airborne(c, step, cmd.dt, to, { climbed, yaw })
      const carried = carry(c, advance(c.stage, c.place, step.player, c.stick, yaw, cmd.dt, cmd.phase), step.player, cmd.dt)
      const { actElapsed, rollLift } = carried
      const place = settle(c.stage, carried.place, step.player)
      // 伏せて這い、頭か足が縁の外へ出た — 出る前の所へ戻して、しゃがみに起き上がる (落ちない)
      if (step.player.stance === 'prone' && step.player.act === null && proneOverEdge(c.stage, place)) {
        const rise = step.player.change({ stance: 'crouch' })
        return to({ player: rise.player, reasons: [...step.reasons, { layer: 'application', rule: 'prone-edge', effect: 'applied' }, ...fromDomain(rise.notes)], events: step.events }, { climbed, place: { ...c.place, facing: place.facing }, yaw, actElapsed, rollLift: null })
      }
      // 縁から出た (足元が段差より深い)。横の勢いは出た時のまま (mgo の airX・airZ)。
      // 歩いて出たら domain に足場が無くなったと伝えて落ちる。転がって出たら転がったまま宙へ
      // 跳び越える・上へ乗る間は物の上を通るので、足元を見ない (終わってから落ちる)
      const overObstacle = step.player.act === 'vault' || step.player.act === 'vaultUp'
      if (rollLift === null && !overObstacle && standAt(c.stage, place.x, place.z, place.y, bodyHeight(step.player)) < place.y - STEP_DOWN) {
        const fall = { from: place.y, vy: 0, vx: (place.x - c.place.x) / cmd.dt, vz: (place.z - c.place.z) / cmd.dt }
        if (step.player.act === 'roll') return to(step, { climbed, place, yaw, actElapsed, fall, rollLift: null })
        const off = step.player.walkOff()
        if (off.ok) return to({ player: off.player, reasons: [...step.reasons, ...fromDomain(off.notes)], events: [...(step.events ?? []), off.event] }, { climbed, place, yaw, actElapsed: null, rollHeld: null, fall, rollLift: null })
      }
      if (c.rollHeld === null) return to(step, { climbed, place, yaw, actElapsed, rollLift })
      // 押したまま ROLL_HOLD 秒を越えた時に 1 度だけ、伏せて終わるように頼み直す
      const held = c.rollHeld + cmd.dt
      if (c.rollHeld >= ROLL_HOLD || held < ROLL_HOLD || step.player.act !== 'roll') return to(step, { rollHeld: held, climbed, place, yaw, actElapsed, rollLift })
      const prone = step.player.endAs('prone')
      if (!prone.ok) return to({ ...step, reasons: [...step.reasons, ...prone.rules.map((rule) => ({ layer: 'domain' as const, rule, effect: 'refused' as const }))] }, { rollHeld: held, climbed, place, yaw, actElapsed, rollLift })
      return to({ ...step, player: prone.player, reasons: [...step.reasons, { layer: 'application', rule: 'roll-hold-prone', effect: 'applied' }] }, { rollHeld: held, climbed, place, yaw, actElapsed, rollLift })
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
      // 天井が低い (伏せてしか通れない通路) と、立つ・しゃがむと頭がつかえる。変えた後の体の高さで測る — 舞台の事実なので application が断る
      const taller = bodyHeight(changed.player.finish())
      if (taller > bodyHeight(c.player.finish()) + 1e-6 && taller > headroomAt(c.stage, c.place.x, c.place.z, c.place.y) + 1e-6) {
        return to({ player: c.player, reasons: [{ layer: 'application', rule: 'low-ceiling', effect: 'refused' }] })
      }
      return to({ player: changed.player, reasons: fromDomain(changed.notes) })
    }
    case 'held': {
      // 持ち替えたら、押したままの構えを新しい物で構え直す
      const changed = c.player.change({ held: cmd.held })
      const aimed = followAim(changed.player, c.aimHeld)
      return to({ player: aimed.player, reasons: [...fromDomain(changed.notes), ...aimed.reasons] })
    }
    case 'stage':
      return to({ player: c.player, reasons: [] }, { stage: cmd.stage, place: spawnOf(cmd.stage), yaw: cmd.stage.spawn.facing, fall: null })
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
