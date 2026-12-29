/**
 * 体の状態。**何をしているか (動き・姿勢・持ち物・構え・最中の動作) と、その組み合わせの決まり。**
 *
 * 見た目 (どの型を流すか) はここでは決めない — それは presentation/viewmodel の仕事。
 * ここが答えるのは「その組み合わせはできるか」「できないなら何になるか」だけ。
 * 撃つ・投げる・転がるの出来事は action.ts。
 *
 * 決まりは **表に書く** (入口に if を増やさない。mgo の moves.ts と同じ考え)。
 * 数字と決まりは mgo の domain/player (stance.ts・locomotion.ts・moves.ts) を読んで書いた。
 * 写してはいない (apps ごとに domain を持つ、2026-12-28 本人)。統合の時に突き合わせる (PORTED.md)
 */
import { fullAmmo, kindOf, type Ammo, type Held, type Kind } from '../item/item'

export const GAITS = ['still', 'walk', 'run'] as const
/** 動き。止まる・歩く・走る。**続く状態だけ** — 転がるは一度きりの動作 (Act) */
export type Gait = (typeof GAITS)[number]

export const STANCES = ['stand', 'crouch', 'prone'] as const
/** 姿勢。立つ・しゃがむ・伏せる */
export type Stance = (typeof STANCES)[number]

/**
 * 最中の動作。**始まって、終わる** (終わりは action.ts の finish)。長さはここで決めない —
 * 試写では型の長さ (見た目) で終わりを知らせてもらう。転がる・投げる。撃つは一瞬なので最中を持たない
 */
export type Act = 'roll' | 'throw'

export interface Body {
  readonly gait: Gait
  readonly stance: Stance
  readonly held: Held
  /**
   * 構えているか (構えのボタンを押している)。銃なら狙う、投げる物なら振りかぶる。
   * **投げている最中も、押したままなら true のまま** — 投げ終わりに残りがあれば、また振りかぶる (action.ts の finish)
   */
  readonly aiming: boolean
  /** 物ごとの残り */
  readonly ammo: Ammo
  /** 最中の動作 (無ければ null) */
  readonly act: Act | null
}

/**
 * 姿勢ごとの**判定の頭の高さ** (m、床から)。遮蔽越しに見えるか・頭に当たったかはこの高さで決まる。
 * **構えでは変えない** — 構えの出し入れが「頭を撃たせない技」にならないように (2026-12-29 本人)。
 *
 * mgo の domain/player/stance.ts の HEAD_HEIGHT と同じ値 (49b374a)。伏せの 0.5 は実測 (0.11) より高い —
 * 起き上がりの途中は頭が上がるので、その中間を採っている
 */
export const HEAD_HEIGHT: Record<Stance, number> = { stand: 1.47, crouch: 0.94, prone: 0.5 }

/** 湧いた時の体。立って止まり、M4 を持ち、物は満杯 */
export const NEW_BODY: Body = { gait: 'still', stance: 'stand', held: 'm4', aiming: false, ammo: fullAmmo(), act: null }

// ── 決まりの表 ──────────────────────────────────────────────

/**
 * 姿勢ごとにできる動き。**伏せたまま走れない** — 伏せの動きは這うだけで、mgo でも伏せの速さは
 * 走りの 0.28 倍 (stance.ts の PRONE_SPEED_SCALE) の 1 段しかない。だから伏せの「歩く」が這うことになる
 */
const GAITS_BY_STANCE: Record<Stance, readonly Gait[]> = {
  stand: GAITS,
  crouch: GAITS,
  prone: ['still', 'walk'],
}

/** 構えている時にできない動き。**構えたまま走れない** (構えると歩きの速さまで。MGO2 も同じ) */
const NOT_WHILE_AIMING: readonly Gait[] = ['run']

/** 構えられる物の種類。**素手では構えない** */
const AIMABLE: readonly Kind[] = ['gun', 'throwable']

/**
 * 最中の動作の間、変えられない所。転がっている間は姿勢・持ち物・構えを変えられない。
 * 投げている間は姿勢と持ち物だけ — 構えのボタンは離せる (離したら投げ終わりに構えが解ける)。
 * 動き (スティック) はどちらでも変えられる (動作が終わった後の動きになる)
 */
const LOCKED_WHILE: Record<Act, readonly (keyof Body)[]> = {
  roll: ['stance', 'held', 'aiming'],
  throw: ['stance', 'held'],
}

/**
 * できない動きになった時に落とす先。走りながら伏せる・構えると、歩き (伏せなら這う) に落ちる。
 * 姿勢と構えを優先するのは、伏せるのは「身を隠す」ため・構えるのは「狙う」ためで、速さを保ちたい操作ではないから
 */
const FALLBACK_GAIT: Gait = 'walk'

// ── 問い ────────────────────────────────────────────────────

/** その姿勢でできる動き */
export function gaitsFor(stance: Stance): readonly Gait[] {
  return GAITS_BY_STANCE[stance]
}

/** 今の体でできる動き (姿勢と構えの両方の決まり) */
export function gaitsOf(body: Pick<Body, 'stance' | 'aiming'>): readonly Gait[] {
  const gaits = gaitsFor(body.stance)
  return body.aiming ? gaits.filter((g) => !NOT_WHILE_AIMING.includes(g)) : gaits
}

/** 構えられるか */
export function canAim(held: Held): boolean {
  const kind = kindOf(held)
  return kind !== null && AIMABLE.includes(kind)
}

/** 最中の動作で変えられない所か */
export function isLocked(body: Body, key: keyof Body): boolean {
  return body.act !== null && LOCKED_WHILE[body.act].includes(key)
}

/** その組み合わせができるか */
export function canBe(body: Body): boolean {
  return gaitsOf(body).includes(body.gait) && (!body.aiming || canAim(body.held))
}

/** 入力で変えられる所 */
export type Input = Partial<Pick<Body, 'gait' | 'stance' | 'held' | 'aiming'>>

/**
 * 体の一部を変える (入力)。**最中の動作で変えられない所は無視する。できない組み合わせになったら、動きの方を落とす**
 */
export function change(body: Body, input: Input): Body {
  const allowed = Object.fromEntries(Object.entries(input).filter(([key]) => !isLocked(body, key as keyof Body)))
  return settle({ ...body, ...allowed })
}

/** 決まりに合わせる。持てない構えは解き、できない動きは落とす */
export function settle(body: Body): Body {
  const aiming = body.aiming && canAim(body.held)
  const gait = gaitsOf({ ...body, aiming }).includes(body.gait) ? body.gait : FALLBACK_GAIT
  return { ...body, aiming, gait }
}
