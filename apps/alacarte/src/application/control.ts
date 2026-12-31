/**
 * 操作。**入力 (ボタン) をどう Player に渡すか** — 操作の方針はここ、決まり (あり得る状態) は domain。
 *
 * domain は「残りは 0 未満にならない」「素手では構えない」のように、壊れた状態を作らせない。
 * ここは「残りが 0 の投げる物は振りかぶらない」「投げ終わりに、構えを押したままなら構え直す」のように、
 * ボタンの解釈を決める。ゲームによって変えたくなる所 (2026-12-29 本人)。
 *
 * 画面 (screens) はボタンを Command にして handle に渡し、返ってきた Player を描くだけ
 */
import type { Event, Gait, Note, Outcome, Player, RuleId, Stance } from '../domain/player'
import type { Held } from '../domain/weapon'

export interface Control {
  readonly player: Player
  /** 構えのボタンを押しているか。**体の構え (player.aiming) とは別** — 押していても構えられない時がある */
  readonly aimHeld: boolean
  /** ローリングを繰り返しているか (試写の見せ方。domain では一度きりの動作) */
  readonly rolling: boolean
}

export type Command =
  | { readonly type: 'aim'; readonly held: boolean }
  | { readonly type: 'fire' }
  | { readonly type: 'motion'; readonly motion: Gait | 'roll' }
  | { readonly type: 'stance'; readonly stance: Stance }
  | { readonly type: 'held'; readonly held: Held }
  | { readonly type: 'reload' }
  /** 跳び越える (up: 上へ乗り越える)。目の前に物があるかは舞台が決める (試写では、あるものとする) */
  | { readonly type: 'vault'; readonly up: boolean }
  /** 縁にぶら下がる・登る・手を離す (同上) */
  /** 縁にぶら下がる。below は縁から足の下の床までの高さ (m)。縁という物が決めること (試写では選ぶ) */
  | { readonly type: 'hang'; readonly below: number }
  | { readonly type: 'climb' }
  | { readonly type: 'drop' }
  /** 吹き飛ばされる (爆風など、外からの出来事)。何をしていても倒れる */
  | { readonly type: 'blast' }
  /** 死ぬ (同上) */
  | { readonly type: 'die' }
  /** 麻酔を 1 発受ける (スタミナが SEDATE_HIT 減る。0 で眠る) */
  | { readonly type: 'sedate' }
  | { readonly type: 'standUp' }
  /** 時間が進んだ (秒)。リロードは domain が時間で進める */
  | { readonly type: 'tick'; readonly dt: number }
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
  /** ローリングを繰り返している時は、転がり終わったらまた転がる (試写の見せ方) */
  | 'roll-again'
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

export function start(player: Player, rolling: boolean): Control {
  return { player, aimHeld: player.aiming, rolling }
}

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
  const moved = events.length > 0 || !samePlayer(c.player, step.player) || control.rolling !== c.rolling
  const outcome: Entry['outcome'] = reasons.some((r) => r.effect === 'adjusted')
    ? 'changed'
    : moved
      ? 'done'
      : reasons.some((r) => r.effect === 'refused')
        ? 'refused'
        : 'same'
  // 何も変わらなければ、受け取った状態をそのまま返す (時間・型の終わりは毎コマ来る。新しい物を作ると画面が毎コマ描き直す)
  const unchanged = events.length === 0 && samePlayer(c.player, control.player) && control.rolling === c.rolling && control.aimHeld === c.aimHeld
  return { control: unchanged ? c : control, events, entry: { command: cmd, outcome, reasons, before: c.player, after: step.player, events } }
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

function apply(c: Control, cmd: Command): { control: Control; step: Step } {
  const to = (step: Step, patch: Partial<Control> = {}) => ({ control: { ...c, ...patch, player: step.player }, step })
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
    case 'hang':
      return to(tried(c, c.player.hang(cmd.below)))
    case 'climb':
      return to(tried(c, c.player.climb()))
    case 'drop':
      return to(tried(c, c.player.drop()))
    // 吹き飛ばされたら、繰り返しの転がりも止まる。構えのボタンは押し直すまで効かない
    case 'blast':
      return to(downed(c, c.player.blast()), { rolling: false, ...(c.player.blast().ok && { aimHeld: false }) })
    case 'die':
      return to(downed(c, c.player.die()), { rolling: false, ...(c.player.die().ok && { aimHeld: false }) })
    case 'standUp':
      return to(tried(c, c.player.standUp()))
    // 眠ったら、吹き飛ばされた時と同じく繰り返しの転がりも止まり、構えのボタンは押し直すまで効かない
    case 'sedate': {
      const o = c.player.sedate(SEDATE_HIT)
      if (o.ok && o.event === 'slept') return to(downed(c, o), { rolling: false, aimHeld: false })
      return to(tried(c, o))
    }
    case 'tick': {
      const t = c.player.tick(cmd.dt)
      return to({ player: t.player, reasons: fromDomain(t.notes), events: t.events })
    }
    case 'motion': {
      if (cmd.motion === 'roll') {
        const o = c.player.roll(endsOf(c.player))
        return to(tried(c, o), { rolling: o.ok || c.rolling })
      }
      const changed = c.player.change({ gait: cmd.motion })
      return to({ player: changed.player, reasons: fromDomain(changed.notes) }, { rolling: false })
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
      const aimed = followAim(c.player.finish(), c.aimHeld)
      const reasons: Reason[] = [...aimed.reasons]
      if (c.aimHeld && aimed.player.aiming) reasons.push({ layer: 'application', rule: act === 'throw' ? 'reaim-after-throw' : 'aim-after-act', effect: 'applied' })
      if (!c.rolling || act !== 'roll') return to({ player: aimed.player, reasons })
      const again = aimed.player.roll(endsOf(aimed.player))
      if (!again.ok) return to({ player: aimed.player, reasons: [...reasons, ...again.rules.map((rule) => ({ layer: 'domain' as const, rule, effect: 'refused' as const }))] })
      return to({ player: again.player, reasons: [...reasons, { layer: 'application', rule: 'roll-again', effect: 'applied' }], events: [again.event] })
    }
  }
}

/**
 * 転がる・跳び越える時に、どの姿勢で終えるかを頼む。**今は始めた姿勢のまま** (しゃがんで転がればしゃがんで終わる)。
 * あり得る終わり方は domain の表 (ENDS)。ボタンの押し方で分けるのはここ — 長押しなら伏せて終わる、などは
 * Command に押した長さを載せて、ここで分ける (2026-12-31 本人「application でローリング開始時の姿勢や押した秒数とかを分岐させる」)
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
