/**
 * 操作。**入力 (ボタン) をどう体に渡すか** — 操作の方針はここ、決まり (あり得る状態) は domain。
 *
 * domain は「残りは 0 未満にならない」「素手では構えない」のように、壊れた状態を作らせない。
 * ここは「残りが 0 の投げる物は振りかぶらない」「投げ終わりに、構えを押したままなら構え直す」のように、
 * ボタンの解釈を決める。ゲームによって変えたくなる所 (2026-12-29 本人)。
 *
 * 画面 (screens) はボタンを Command にして handle に渡し、返ってきた体を描くだけ
 */
import type { Body, Event, Gait, Note, Outcome, RuleId, Stance } from '../domain/player'
import type { Held } from '../domain/item'

export interface Control {
  readonly body: Body
  /** 構えのボタンを押しているか。**体の構え (body.aiming) とは別** — 押していても構えられない時がある */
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
  | { readonly type: 'hang' }
  | { readonly type: 'climb' }
  | { readonly type: 'drop' }
  /** 吹き飛ばされる (爆風など、外からの出来事)。何をしていても倒れる */
  | { readonly type: 'blast' }
  /** 死ぬ (同上) */
  | { readonly type: 'die' }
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
  readonly before: Body
  readonly after: Body
  readonly events: readonly Event[]
}

export interface Result {
  readonly control: Control
  /** 起きた出来事 (見た目・音の手掛かり) */
  readonly events: readonly Event[]
  readonly entry: Entry
}

export function start(body: Body, rolling: boolean): Control {
  return { body, aimHeld: body.aiming, rolling }
}

/** 体の変化 (domain の答え) と、足した理由 */
interface Step {
  readonly body: Body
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
  const moved = events.length > 0 || !sameBody(c.body, step.body) || control.rolling !== c.rolling
  const outcome: Entry['outcome'] = reasons.some((r) => r.effect === 'adjusted')
    ? 'changed'
    : moved
      ? 'done'
      : reasons.some((r) => r.effect === 'refused')
        ? 'refused'
        : 'same'
  return { control, events, entry: { command: cmd, outcome, reasons, before: c.body, after: step.body, events } }
}

/** 倒れた答え。構えのボタンを押していたら、押し直すまで効かないことを記録に出す */
function downed(c: Control, o: Outcome): Step {
  const step = tried(c, o)
  if (!o.ok || !c.aimHeld) return step
  return { ...step, reasons: [...step.reasons, { layer: 'application', rule: 'aim-repress-after-down', effect: 'applied' }] }
}

/** domain の出来事の答えを、体の変化と理由にする */
function tried(c: Control, o: Outcome): Step {
  return o.ok
    ? { body: o.body, reasons: fromDomain(o.notes), events: [o.event] }
    : { body: c.body, reasons: o.rules.map((rule) => ({ layer: 'domain' as const, rule, effect: 'refused' as const })) }
}

function apply(c: Control, cmd: Command): { control: Control; step: Step } {
  const to = (step: Step, patch: Partial<Control> = {}) => ({ control: { ...c, ...patch, body: step.body }, step })
  switch (cmd.type) {
    case 'aim': {
      const aimed = followAim(c.body, cmd.held)
      // 今は構えられないが、動作が終わった後の体なら構えられる — 動作が終わってから効く (記録に出す)。
      // 動作の名前で決めない (動作を足しても直さなくて済むように)。終わった後の体を domain に聞く
      const later = cmd.held && !aimed.body.aiming && c.body.act !== null && followAim(c.body.finish(), true).body.aiming
      const reasons: Reason[] = later ? [...aimed.reasons, { layer: 'application', rule: 'aim-after-act', effect: 'applied' }] : [...aimed.reasons]
      return to({ body: aimed.body, reasons }, { aimHeld: cmd.held })
    }
    case 'fire':
      return to(tried(c, c.body.use()))
    case 'reload':
      return to(tried(c, c.body.reload()))
    case 'vault':
      return to(tried(c, c.body.vault(cmd.up)))
    case 'hang':
      return to(tried(c, c.body.hang()))
    case 'climb':
      return to(tried(c, c.body.climb()))
    case 'drop':
      return to(tried(c, c.body.drop()))
    // 吹き飛ばされたら、繰り返しの転がりも止まる。構えのボタンは押し直すまで効かない
    case 'blast':
      return to(downed(c, c.body.blast()), { rolling: false, ...(c.body.blast().ok && { aimHeld: false }) })
    case 'die':
      return to(downed(c, c.body.die()), { rolling: false, ...(c.body.die().ok && { aimHeld: false }) })
    case 'standUp':
      return to(tried(c, c.body.standUp()))
    case 'tick': {
      const t = c.body.tick(cmd.dt)
      return to({ body: t.body, reasons: [], events: t.events })
    }
    case 'motion': {
      if (cmd.motion === 'roll') {
        const o = c.body.roll()
        return to(tried(c, o), { rolling: o.ok || c.rolling })
      }
      const changed = c.body.explain({ gait: cmd.motion })
      return to({ body: changed.body, reasons: fromDomain(changed.notes) }, { rolling: false })
    }
    case 'stance': {
      const changed = c.body.explain({ stance: cmd.stance })
      return to({ body: changed.body, reasons: fromDomain(changed.notes) })
    }
    case 'held': {
      // 持ち替えたら、押したままの構えを新しい物で構え直す
      const changed = c.body.explain({ held: cmd.held })
      const aimed = followAim(changed.body, c.aimHeld)
      return to({ body: aimed.body, reasons: [...fromDomain(changed.notes), ...aimed.reasons] })
    }
    case 'actDone': {
      const act = c.body.act
      // リロードの終わりは domain が時間で決める (tick)。型の終わりでは終えない
      if (act === null || act === 'reload') return to({ body: c.body, reasons: [] })
      const aimed = followAim(c.body.finish(), c.aimHeld)
      const reasons: Reason[] = [...aimed.reasons]
      if (c.aimHeld && aimed.body.aiming) reasons.push({ layer: 'application', rule: act === 'throw' ? 'reaim-after-throw' : 'aim-after-act', effect: 'applied' })
      if (!c.rolling || act !== 'roll') return to({ body: aimed.body, reasons })
      const again = aimed.body.roll()
      if (!again.ok) return to({ body: aimed.body, reasons: [...reasons, ...again.rules.map((rule) => ({ layer: 'domain' as const, rule, effect: 'refused' as const }))] })
      return to({ body: again.body, reasons: [...reasons, { layer: 'application', rule: 'roll-again', effect: 'applied' }], events: [again.event] })
    }
  }
}

/**
 * 構えのボタンに体を合わせる。**残りが 0 の投げる物は振りかぶらない** (方針)。
 */
function followAim(body: Body, held: boolean): Step {
  const windupEmpty = body.kind === 'throwable' && body.left === 0
  const reasons: Reason[] = []
  if (held && windupEmpty) reasons.push({ layer: 'application', rule: 'empty-no-windup', effect: 'refused' })
  const changed = body.explain({ aiming: held && !windupEmpty })
  reasons.push(...fromDomain(changed.notes))
  return { body: changed.body, reasons }
}

/** 見える所が同じか (メソッドは毎回新しい体を返すので、中身で比べる) */
function sameBody(a: Body, b: Body): boolean {
  return (
    a.gait === b.gait &&
    a.stance === b.stance &&
    a.held === b.held &&
    a.aiming === b.aiming &&
    a.act === b.act &&
    a.left === b.left &&
    a.reserve === b.reserve &&
    a.down === b.down
  )
}
