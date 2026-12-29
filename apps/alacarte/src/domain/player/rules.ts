/**
 * 体の決まりの表。**棚の外には出さない** (index.ts は出さない)。Body のメソッドだけが読む。
 *
 * 決まりは表に書く (入口に if を増やさない。mgo の moves.ts と同じ考え)。
 * 数字と決まりは mgo の domain/player (stance.ts・locomotion.ts・moves.ts) を読んで書いた。
 * 写してはいない (apps ごとに domain を持つ、2026-12-28 本人)。統合の時に突き合わせる (PORTED.md)
 */
import type { Kind } from '../item'
import type { Act, Event, Gait, Stance } from './types'

/**
 * 決まりの名前。**体が断った・変えた時に、どの決まりでそうしたかを返す** (試写の記録に出す、2026-12-29 本人)。
 * 下の表の行と 1 対 1。表に行を足したら、ここにも足す
 */
export type RuleId =
  /** GAITS_BY_STANCE: 伏せたまま走れない */
  | 'prone-no-run'
  /** NOT_WHILE_AIMING: 構えたまま走れない */
  | 'aiming-no-run'
  /** AIMABLE: 素手では構えない */
  | 'unarmed-no-aim'
  /** LOCKED_WHILE.roll: 転がっている間は姿勢・持ち物・構えを変えられない。ほかの動作もできない */
  | 'busy-roll'
  /** LOCKED_WHILE.throw: 投げている間は姿勢・持ち物を変えられない。ほかの動作もできない */
  | 'busy-throw'
  /** USE: 素手では何も使えない */
  | 'unarmed-no-use'
  /** USE.throwable.needsAim: 投げる物は振りかぶっている時だけ投げる */
  | 'throw-needs-aim'
  /** 残りが無ければ使えない (0 未満にならない) */
  | 'empty'
  /** NO_ROLL_STANCES: 伏せたまま前へは転がれない */
  | 'no-roll-prone'
  /** 構えたまま転がれない */
  | 'no-roll-aiming'

/** 最中の動作の間、の決まりの名前 */
export const BUSY: Record<Act, RuleId> = { roll: 'busy-roll', throw: 'busy-throw' }

export const GAITS = ['still', 'walk', 'run'] as const
export const STANCES = ['stand', 'crouch', 'prone'] as const

/**
 * 姿勢ごとにできる動き。**伏せたまま走れない** — 伏せの動きは這うだけで、mgo でも伏せの速さは
 * 走りの 0.28 倍 (stance.ts の PRONE_SPEED_SCALE) の 1 段しかない。だから伏せの「歩く」が這うことになる
 */
export const GAITS_BY_STANCE: Record<Stance, readonly Gait[]> = {
  stand: GAITS,
  crouch: GAITS,
  prone: ['still', 'walk'],
}

/** 構えている時にできない動き。**構えたまま走れない** (構えると歩きの速さまで。MGO2 も同じ) */
export const NOT_WHILE_AIMING: readonly Gait[] = ['run']

/** 構えられる物の種類。**素手では構えない** */
export const AIMABLE: readonly Kind[] = ['gun', 'throwable']

/** 入力で変えられる所 */
export type InputKey = 'gait' | 'stance' | 'held' | 'aiming'

/**
 * 最中の動作の間、変えられない所。転がっている間は姿勢・持ち物・構えを変えられない。
 * 投げている間は姿勢と持ち物だけ — 構えのボタンは離せる (離したら投げ終わりに構えが解ける)。
 * 動き (スティック) はどちらでも変えられる (動作が終わった後の動きになる)
 */
export const LOCKED_WHILE: Record<Act, readonly InputKey[]> = {
  roll: ['stance', 'held', 'aiming'],
  throw: ['stance', 'held'],
}

/**
 * できない動きになった時に落とす先。走りながら伏せる・構えると、歩き (伏せなら這う) に落ちる。
 * 姿勢と構えを優先するのは、伏せるのは「身を隠す」ため・構えるのは「狙う」ためで、速さを保ちたい操作ではないから
 */
export const FALLBACK_GAIT: Gait = 'walk'

/**
 * 物の種類ごとの「使う」。銃は撃つ (構えていなくても腰で撃てる)、投げる物は **振りかぶっている時だけ** 投げる
 * (構える → 投擲、2026-12-29 本人)
 */
export const USE: Record<Kind, { readonly event: Event; readonly needsAim: boolean; readonly act: Act | null }> = {
  gun: { event: 'shot', needsAim: false, act: null },
  throwable: { event: 'throw', needsAim: true, act: 'throw' },
}

/** 転がれない姿勢。**伏せたまま前へは転がれない** (伏せの転がりは横への寝返りで、別の動き) */
export const NO_ROLL_STANCES: readonly Stance[] = ['prone']

/**
 * 姿勢ごとの**判定の頭の高さ** (m、床から)。遮蔽越しに見えるか・頭に当たったかはこの高さで決まる。
 * **構えでは変えない** — 構えの出し入れが「頭を撃たせない技」にならないように (2026-12-29 本人)。
 *
 * mgo の domain/player/stance.ts の HEAD_HEIGHT と同じ値 (49b374a)。伏せの 0.5 は実測 (0.11) より高い —
 * 起き上がりの途中は頭が上がるので、その中間を採っている
 */
export const HEAD_HEIGHT: Record<Stance, number> = { stand: 1.47, crouch: 0.94, prone: 0.5 }
