/**
 * 操作。**入力 (ボタン) をどう体に渡すか** — 操作の方針はここ、決まり (あり得る状態) は domain。
 *
 * domain は「残りは 0 未満にならない」「素手では構えない」のように、壊れた状態を作らせない。
 * ここは「残りが 0 の投げる物は振りかぶらない」「投げ終わりに、構えを押したままなら構え直す」のように、
 * ボタンの解釈を決める。ゲームによって変えたくなる所 (2026-12-29 本人)。
 *
 * 画面 (screens) はボタンを Command にして handle に渡し、返ってきた体を描くだけ
 */
import type { Body, Event, Gait, Stance } from '../domain/player'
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
  | { readonly type: 'restock' }
  /** 最中の動作 (転がる・投げる) の型が流れ終わった */
  | { readonly type: 'actDone' }

export interface Result {
  readonly control: Control
  /** 起きた出来事 (見た目・音の手掛かり。無ければ null) */
  readonly event: Event | null
}

export function start(body: Body, rolling: boolean): Control {
  return { body, aimHeld: body.aiming, rolling }
}

export function handle(c: Control, cmd: Command): Result {
  const quiet = (control: Control): Result => ({ control, event: null })
  switch (cmd.type) {
    case 'aim':
      return quiet({ ...c, aimHeld: cmd.held, body: followAim(c.body, cmd.held) })
    case 'fire': {
      const outcome = c.body.use()
      return outcome ? { control: { ...c, body: outcome.body }, event: outcome.event } : quiet(c)
    }
    case 'motion':
      if (cmd.motion === 'roll') {
        const outcome = c.body.roll()
        return { control: { ...c, rolling: true, body: outcome?.body ?? c.body }, event: outcome?.event ?? null }
      }
      return quiet({ ...c, rolling: false, body: c.body.change({ gait: cmd.motion }) })
    case 'stance':
      return quiet({ ...c, body: c.body.change({ stance: cmd.stance }) })
    case 'held':
      // 持ち替えたら、押したままの構えを新しい物で構え直す
      return quiet({ ...c, body: followAim(c.body.change({ held: cmd.held }), c.aimHeld) })
    case 'restock':
      return quiet({ ...c, body: followAim(c.body.restock(), c.aimHeld) })
    case 'actDone': {
      if (c.body.act === null) return quiet(c)
      // 投げ終わり: 押したままで残りがあれば構え直す (投げたら構えが解ける、とは限らない)。転がり終わり: 押していたら構える
      const done = followAim(c.body.finish(), c.aimHeld)
      const again = c.rolling ? done.roll() : null
      return { control: { ...c, body: again?.body ?? done }, event: again?.event ?? null }
    }
  }
}

/** 構えのボタンに体を合わせる。**残りが 0 の投げる物は振りかぶらない** (方針) */
function followAim(body: Body, held: boolean): Body {
  const windupEmpty = body.kind === 'throwable' && body.left === 0
  return body.change({ aiming: held && !windupEmpty })
}
