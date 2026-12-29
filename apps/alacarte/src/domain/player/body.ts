/**
 * 体の状態。**何をしているか (動き・姿勢・持ち物) と、その組み合わせの決まり。**
 *
 * 見た目 (どの型を流すか) はここでは決めない — それは presentation/viewmodel の仕事。
 * ここが答えるのは「その組み合わせはできるか」「できないなら何になるか」だけ。
 *
 * 数字と決まりは mgo の domain/player (stance.ts・locomotion.ts・moves.ts) を読んで書いた。
 * 写してはいない (apps ごとに domain を持つ、2026-12-28 本人)。統合の時に突き合わせる (PORTED.md)
 */

/**
 * 動き (画面では「アクション」)。止まる・歩く・走る・転がる。
 * 転がるは**転がって立ち、また転がるを繰り返す** (2026-12-29 本人「ずっと転がる、立っては転がる」)
 */
export type Gait = 'still' | 'walk' | 'run' | 'roll'

/** 姿勢。立つ・しゃがむ・伏せる */
export type Stance = 'stand' | 'crouch' | 'prone'

/** 手に持っている物。M4・手榴弾・素手 */
export type Held = 'm4' | 'grenade' | 'none'

export interface Body {
  readonly gait: Gait
  readonly stance: Stance
  readonly held: Held
  /**
   * 構えているか。M4 なら銃を目の高さに上げて狙う、手榴弾なら振りかぶる。
   * **撃つ・投げるは状態ではなく一瞬の出来事なので、体には持たせない**
   */
  readonly aiming: boolean
}

export const GAITS: readonly Gait[] = ['still', 'walk', 'run', 'roll']
export const STANCES: readonly Stance[] = ['stand', 'crouch', 'prone']
export const HELDS: readonly Held[] = ['m4', 'grenade', 'none']

/**
 * 姿勢ごとの**判定の頭の高さ** (m、床から)。遮蔽越しに見えるか・頭に当たったかはこの高さで決まる。
 *
 * mgo の domain/player/stance.ts の HEAD_HEIGHT と同じ値 (49b374a)。立ちの 1.47 は soldier の骨の実測で、
 * ほかの体は素材を書き出す時に背丈を soldier に揃えてある (tools/fit_height.js)。伏せの 0.5 は実測 (0.11) より高い —
 * 起き上がりの途中は頭が上がるので、その中間を採っている
 */
export const HEAD_HEIGHT: Record<Stance, number> = { stand: 1.47, crouch: 0.94, prone: 0.5 }

/** 湧いた時の体。立って止まり、M4 を持つ */
export const NEW_BODY: Body = { gait: 'still', stance: 'stand', held: 'm4', aiming: false }

/**
 * その姿勢でできる動き。
 *
 * **伏せたまま走れない。** 伏せの動きは這うだけで、mgo でも伏せの速さは走りの 0.28 倍
 * (stance.ts の PRONE_SPEED_SCALE) の 1 段しかない。だから伏せの「歩く」が這うことになる。
 * **伏せたまま前へは転がれない** (伏せの転がりは横への寝返りで、別の動き)
 */
export function gaitsFor(stance: Stance): readonly Gait[] {
  return stance === 'prone' ? ['still', 'walk'] : GAITS
}

/**
 * 構えている時にできる動き。**構えたまま走れない・転がれない** (構えると歩きの速さまで。MGO2 も同じ)
 */
export function gaitsWhileAiming(gaits: readonly Gait[]): readonly Gait[] {
  return gaits.filter((g) => g !== 'run' && g !== 'roll')
}

/** 今の体でできる動き (姿勢と構えの両方の決まり) */
export function gaitsOf(body: Pick<Body, 'stance' | 'aiming'>): readonly Gait[] {
  const gaits = gaitsFor(body.stance)
  return body.aiming ? gaitsWhileAiming(gaits) : gaits
}

/** 構えられるか。**素手では構えない** (M4 は狙う、手榴弾は振りかぶる) */
export function canAim(held: Held): boolean {
  return held !== 'none'
}

/** その組み合わせができるか */
export function canBe(body: Body): boolean {
  return gaitsOf(body).includes(body.gait) && (!body.aiming || canAim(body.held))
}

/**
 * 体の一部を変える。**できない組み合わせになったら、動きの方を落とす。**
 *
 * 走りながら伏せたら、走りは這う (伏せの「歩く」) に落ちる。姿勢を優先するのは、
 * 伏せる操作は「身を隠す」ためで、速さを保ちたい操作ではないから
 */
export function change(body: Body, patch: Partial<Body>): Body {
  const next = { ...body, ...patch }
  // 銃を置いたら構えも解ける
  const aiming = next.aiming && canAim(next.held)
  const gait = gaitsOf({ ...next, aiming }).includes(next.gait) ? next.gait : 'walk'
  return { ...next, aiming, gait }
}
