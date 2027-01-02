/**
 * 体の決まりの表。**ディレクトリの外には出さない** (index.ts は出さない)。Body と Player のメソッドだけが読む。
 *
 * 決まりは表に書く (入口に if を増やさない。mgo の moves.ts と同じ考え)。
 * 数字と決まりは mgo の domain/player (stance.ts・locomotion.ts・moves.ts・movesTable.ts) を読んで書いた。
 * 写してはいない (apps ごとに domain を持つ、2026-12-28 本人)。統合の時に突き合わせる (PORTED.md)
 */
import type { Kind } from '../weapon'
import { GAITS, type Act, type Down, type Event, type Gait, type Stance } from './types'

/**
 * 体側の決まりの名前。**体が断った・変えた時に、どの決まりでそうしたかを返す** (試写の記録に出す、2026-12-29 本人)。
 * 下の表の行と 1 対 1。表に行を足したら、ここにも足す。
 * 物側の決まり (持っているか・残り・弾倉・予備) は weapon.ts の WeaponRuleId。合わせた名前は body.ts の RuleId
 */
export type BodyRuleId =
  /** GAITS_BY_STANCE: 伏せたまま走れない */
  | 'prone-no-run'
  /** GAITS_BY_STANCE: ぶら下がったまま走れない (横へ動くだけ) */
  | 'hang-no-run'
  /** AIMABLE: 素手では構えない */
  | 'unarmed-no-aim'
  /** USE: 素手では何も使えない */
  | 'unarmed-no-use'
  /** USE.needsAim: 構えていないと使えない (銃は撃てない、投げる物は投げられない) */
  | 'needs-aim'
  /** NEEDS: 転がるのは立ち・しゃがみから (伏せ・ぶら下がり・倒れからは転がれない) */
  | 'roll-stance'
  /** NEEDS: 構えたまま転がれない */
  | 'no-roll-aiming'
  /** NEEDS: 跳び越えるのは立ち・しゃがみから */
  | 'vault-stance'
  /** NEEDS: 構えたまま跳び越えられない */
  | 'no-vault-aiming'
  /** ENDS: 転がり始めた姿勢からは、頼まれた姿勢で終われない */
  | 'roll-end'
  /** ENDS: 跳び越え始めた姿勢からは、頼まれた姿勢で終われない */
  | 'vault-end'
  /** ENDS: 終わり方を変えられる動作 (転がる) の最中ではない */
  | 'no-end-to-change'
  /** ENTERED_BY_ACT: 姿勢を変えるだけではぶら下がれない (縁に手を掛ける動作でだけ入る) */
  | 'hang-needs-grab'
  /** NEEDS: ぶら下がるのは立ち・しゃがみから */
  | 'hang-stance'
  /** ENTERED_BY_ACT: 姿勢を変えるだけでははしごに掴まれない (はしごを掴む動作でだけ入る) */
  | 'ladder-needs-grab'
  /** NEEDS: はしごを掴むのは立ち・しゃがみから */
  | 'ladder-stance'
  /** GAITS_BY_STANCE: はしごの上では走れない (登るだけ) */
  | 'ladder-no-run'
  /** BLOCKED_BY: はしごを掴んでいる・登り切っている間 (途中で止められない) */
  | 'busy-ladder'
  /** BLOCKED_BY: はしごの上 (登る・止まるだけ。両手が塞がるので撃てない・持ち替えられない) */
  | 'on-ladder'
  /** NEEDS: 登る・手を離すのはぶら下がっている時だけ */
  | 'not-hanging'
  /** fell: 落ちていない (手を離した直後でなければ、落下の反応は無い) */
  | 'not-falling'
  | 'not-on-ground'
  /** ladderTop: はしごに掴まって止まっている時でなければ、上端に着けない */
  | 'not-on-ladder'
  /** NEEDS: 起き上がるのは倒れている時だけ */
  | 'not-downed'
  /** BLOCKED_BY: 転がっている間 */
  | 'busy-roll'
  /** BLOCKED_BY: 投げている間 */
  | 'busy-throw'
  /** BLOCKED_BY: リロードの間 */
  | 'busy-reload'
  /** BLOCKED_BY: 跳び越えている間 */
  | 'busy-vault'
  /** BLOCKED_BY: 縁に手を掛けている間 (体が落ちきるまで、登る・手を離すもできない) */
  | 'busy-grab'
  /** BLOCKED_BY: 登っている・手を離している間 */
  | 'busy-climb'
  | 'busy-fall'
  /** BLOCKED_BY: 起き上がっている間 (途中では止められない) */
  | 'busy-stand-up'
  /** BLOCKED_BY: 伏せ ⇔ しゃがみを変えている間 (何もできない) */
  | 'busy-stance'
  /** BLOCKED_BY: 振りかぶっている間 (振りかぶり切るまで投げられない) */
  | 'busy-windup'
  /** BLOCKED_BY: ぶら下がっている間 (横へ動く・登る・手を離すだけ) */
  | 'hanging'
  /** BLOCKED_BY: 倒れている間 (構える・撃つ・持ち替える・起き上がるだけ) */
  | 'downed'
  /** BLOCKED_BY: 眠っている (何もできない。時間で起きる) */
  | 'asleep'
  /** BLOCKED_BY: 死んでいる (何もできない) */
  | 'dead'
  /** GRIP: ぶら下がっていられる時間 (スタミナで決まる) を過ぎて、手が離れた */
  | 'grip-out'
  /** FALL: 下まで高いので、強着地して体力が減った (0 になったら死ぬ) */
  | 'fall'
  /** CANCELLED_BY: リロードが止まった。弾が移る位置の前なら弾は移らない */
  | 'reload-cancelled'
  /** 吹き飛ばされて (倒れて・死んで)、していたことが途中で終わった */
  | 'interrupted'


/**
 * **動作でだけ入る姿勢** (と、姿勢を変えるだけで入ろうとした時の決まりの名前)。ここに無い姿勢は、体が自分で
 * いつでも切り替えられる (立つ・しゃがむ・伏せる)。ぶら下がるは縁という物が要るので、手を掛ける動作 (hang) でだけ入る。
 * 抜けるのも動作 (登る・手を離す) で、ぶら下がっている間に姿勢は変えられない (BLOCKED_BY.hanging)
 */
export const ENTERED_BY_ACT: Partial<Record<Stance, BodyRuleId>> = { hang: 'hang-needs-grab', ladder: 'ladder-needs-grab' }

/**
 * 姿勢ごとにできる動き。**伏せたまま走れない** — 伏せの動きは這うだけで、mgo でも伏せの速さは
 * 走りの 0.28 倍 (stance.ts の PRONE_SPEED_SCALE) の 1 段しかない。だから伏せの「歩く」が這うことになる。
 * **ぶら下がりの「歩く」は横へ動く** (試写では右へ、2026-12-29 本人)
 */
export const GAITS_BY_STANCE: Record<Stance, readonly Gait[]> = {
  stand: GAITS,
  crouch: GAITS,
  prone: ['still', 'walk'],
  hang: ['still', 'walk'],
  // はしごの「歩く」は登る (降りるはまだ無い、2026-12-31 本人「いったん下る以外」)
  ladder: ['still', 'walk'],
}
/** GAITS_BY_STANCE で落とした時の決まりの名前 */
export const NO_RUN: Partial<Record<Stance, BodyRuleId>> = { prone: 'prone-no-run', hang: 'hang-no-run', ladder: 'ladder-no-run' }

/*
 * 構えたまま走れる。**構えで動きは制限しない** — mgo も、構えたままスティックを倒し切れば動けて、
 * 速さが武器ごとの割合 (weapons.ts の aimSpeedScale、M4 は 0.55) で落ちるだけ。
 * 「構えたまま走れない」は確かめずに入れた誤り (2026-12-29 本人「構えたまま走れるよね？」)。
 * 速さを持つ時は、武器の一覧 (weapon/specs.ts) に構えの速さの割合を足す
 */

/** 構えられる物の種類。**素手では構えない** */
export const AIMABLE: readonly Kind[] = ['gun', 'throwable']

/** 体が自分で変えられる所 (動き・姿勢・持ち物・構え) */
export type ChangeKey = 'gait' | 'stance' | 'held' | 'aiming'

/** 体がすること (自分で変える所と、出来事)。表の列 */
export type Doing = ChangeKey | 'use' | 'reload' | 'roll' | 'vault' | 'hang' | 'climb' | 'standUp' | 'ladder' | 'ladderTop'

/** 体の状況。表の行。最中の動作と、ぶら下がり・倒れている・死んでいる */
export type Situation = Act | 'hanging' | 'onLadder' | 'downed' | 'asleep' | 'dead'

const ALL: readonly Doing[] = ['gait', 'stance', 'held', 'aiming', 'use', 'reload', 'roll', 'vault', 'hang', 'climb', 'standUp', 'ladder', 'ladderTop']
const allBut = (...allowed: Doing[]) => ALL.filter((d) => !allowed.includes(d))

/**
 * **状況ごとに、できないこと** (と、その決まりの名前)。ここに無い組み合わせはできる。
 *
 * - 転がる・跳び越える・手を掛ける・登る・起き上がる間: 動き (スティック) だけ変えられる (動作が終わった後の動きになる)
 * - 投げている間: 構えのボタンは離せる (離したら投げ終わりに構えが解ける)
 * - リロードの間: 姿勢・構えは変えられる。**転がる・持ち替えはでき、その時リロードは止まる** (CANCELLED_BY)
 * - ぶら下がっている間: 横へ動く・登る・手を離すだけ
 * - 倒れている間: 構える・撃つ・持ち替える・起き上がるだけ (mgo と同じく倒れたまま撃てる)
 * - 死んでいる: 何もできない
 *
 * 吹き飛ばされる (倒れる・死ぬ) のは外からの出来事なので、この表を引かない — **何をしていても吹き飛ぶ**
 * (2026-12-29 本人「grenade に当たったら、vault の途中でも hang の途中でも roll の途中でも吹っ飛ぶ」)。
 * **ただし倒れている間 (起き上がる途中も) は、もう吹き飛ばない** (mgo の knockDown と同じ。2026-12-29 本人 OK)
 */
export const BLOCKED_BY: Record<Situation, { readonly rule: BodyRuleId; readonly blocks: readonly Doing[] }> = {
  roll: { rule: 'busy-roll', blocks: allBut('gait') },
  throw: { rule: 'busy-throw', blocks: allBut('gait', 'aiming') },
  reload: { rule: 'busy-reload', blocks: ['use', 'reload', 'vault', 'hang'] },
  vault: { rule: 'busy-vault', blocks: allBut('gait') },
  vaultUp: { rule: 'busy-vault', blocks: allBut('gait') },
  grab: { rule: 'busy-grab', blocks: allBut('gait') },
  climb: { rule: 'busy-climb', blocks: allBut('gait') },
  drop: { rule: 'busy-climb', blocks: allBut('gait') },
  dropHard: { rule: 'busy-climb', blocks: allBut('gait') },
  // 足場が無くなって落ちている間。着地するまで何もできない (動きは空中で流れるだけ)
  fall: { rule: 'busy-fall', blocks: allBut('gait') },
  // 落ちて着地した (膝を曲げて受け止める・受け身)。その間は動けない (mgo も止める: LANDING_TIME・hardLandTimer)
  land: { rule: 'busy-fall', blocks: ALL },
  landHard: { rule: 'busy-fall', blocks: ALL },
  // 落ちて死ぬところ。もう何もできない (動きも)
  dropFatal: { rule: 'busy-climb', blocks: ALL },
  standUp: { rule: 'busy-stand-up', blocks: allBut('gait') },
  // 伏せ ⇔ しゃがみを変えている間は、動きも含めて何もできない (2026-12-31 本人「一旦それらの動作を禁止していい」)
  proneRise: { rule: 'busy-stance', blocks: ALL },
  proneDown: { rule: 'busy-stance', blocks: ALL },
  proneStand: { rule: 'busy-stance', blocks: ALL },
  // しゃがみから立つ間だけは、動き始める・構えることができる (立ち上がるのを打ち切って動く・構える。body.ts の change)
  crouchStand: { rule: 'busy-stance', blocks: allBut('gait', 'aiming') },
  standProne: { rule: 'busy-stance', blocks: ALL },
  // 振りかぶっている間は、動き・姿勢・持ち替え・構えを解くだけ (2027-01-02 本人 OK、構えた時だけ振りかぶる)
  windup: { rule: 'busy-windup', blocks: allBut('gait', 'stance', 'held', 'aiming') },
  hanging: { rule: 'hanging', blocks: allBut('gait', 'climb') },
  // はしごを掴む・登り切る間は、動き (スティック) だけ変えられる。はしごの上では登る・止まるだけ (mgo の ladder.ts「登っている間は無防備」)
  ladderMount: { rule: 'busy-ladder', blocks: allBut('gait') },
  ladderMountDown: { rule: 'busy-ladder', blocks: allBut('gait') },
  ladderTop: { rule: 'busy-ladder', blocks: allBut('gait') },
  onLadder: { rule: 'on-ladder', blocks: allBut('gait', 'ladderTop') },
  downed: { rule: 'downed', blocks: allBut('held', 'aiming', 'use', 'standUp') },
  asleep: { rule: 'asleep', blocks: ALL },
  dead: { rule: 'dead', blocks: ALL },
}

/**
 * 止められる動作と、止めること。**リロードの間に転がる・持ち替えると、リロードは止まる** — 弾が移る位置
 * (weapon/specs.ts の loadsAt) の前なら弾は移らない (2026-12-29 本人「動作の最初の部分だけでキャンセルしたら充填されない」)
 */
export const CANCELLED_BY: Partial<Record<Act, readonly Doing[]>> = { reload: ['roll', 'held'] }

/**
 * **前へ進む動作の、長さと距離** (秒・m)。体の性能なので domain が持つ (2027-01-02 本人「どれだけ進むかは domain に持ちたい」)。
 * 持っている物・終わり方で変わらない — 型に焼かれた腰の移動で運ぶと、同じ転がりでも
 * しゃがみから 4.51m・伏せて終わると 4.28m と変わっていた。値はその型から採って正本にした。
 * **転がりは 4.3m** (伏せて終わる型の距離にそろえた。2027-01-02 本人「4.3m に統一」。前は 4.5m で、伏せて終わる時に足が 20cm 滑った)。
 * 立ち・しゃがみで終わる型は 4.5m 焼かれているので、今はそちらが最大 20cm 滑る — 型を 4.3m に縮めるのは Blender の宿題
 * どの向きへ運ぶか・緩急の曲線は舞台/sim と見た目の話で、ここには無い。型はこの長さに伸び縮みさせる
 */
export interface ActMotion {
  readonly seconds: number
  readonly meters: number
}
export const ACT_MOTION: Partial<Record<Act, ActMotion>> = {
  roll: { seconds: 1.6, meters: 4.3 },
  vault: { seconds: 1.14, meters: 2.06 },
  vaultUp: { seconds: 1.0, meters: 1.13 },
}

/**
 * **進む速さ** (m/s、姿勢 × 歩き方)。体の性能 — Body が今の状態から答える (Body.speed。ACT_MOTION・HEAD_HEIGHT と同じ)。
 * 2027-01-02 本人「そういう数値に関しては body class の仕事」。**mgo と同じ値** — 走る 2.74 (soldier.ts の MOVE_SPEED)、
 * 歩く 1.3・しゃがみ歩き 0.9 (locomotion.ts の WALK_TOP_SPEED・CROUCH_WALK_TOP_SPEED)、しゃがみ走りは ×0.7、伏せは ×0.28 (PRONE_SPEED_SCALE)
 */
export const MOVE_SPEED: Partial<Record<Stance, Partial<Record<Gait, number>>>> = {
  stand: { walk: 1.3, run: 2.74 },
  crouch: { walk: 0.9, run: 2.74 * 0.7 },
  prone: { walk: 2.74 * 0.28, run: 2.74 * 0.28 },
}
/** 構えている間の速さの割合 (mgo の M4 の aimSpeedScale。mgo は武器ごとに持つが、alacarte の銃は M4 だけ) */
export const AIM_SPEED_SCALE = 0.55
/**
 * はしごを登る速さ (m/s)。**歩くより遅い** — 渡っている間が危ないのがはしごの値打ち。mgo の domain/stage/ladder.ts の LADDER_SPEED と同じ値
 */
export const CLIMB_SPEED = 1.0

/**
 * 動作が終わった後の姿勢 (変わらない動作・終わり方を頼む動作 (ENDS) は書かない)。手を離す・起き上がるは立って終わる。
 * **登るはしゃがんで終わる** (mgo の hang_climb と同じ、縁の上へ登り切ってしゃがむ)
 */
export const AFTER: Partial<Record<Act, Stance>> = { climb: 'crouch', drop: 'stand', dropHard: 'stand', dropFatal: 'crouch', land: 'stand', landHard: 'stand', standUp: 'stand', proneRise: 'crouch', proneDown: 'prone', proneStand: 'stand', crouchStand: 'stand', standProne: 'prone', ladderMount: 'ladder', ladderMountDown: 'ladder', ladderTop: 'stand' }

/**
 * **終わり方を頼む動作の、あり得る終わり方** (始めた姿勢 → 終われる姿勢)。どれで終えるかは、始める時に頼まれる
 * (ボタンの押し方・始めた姿勢で分けるのは application。2026-12-31 本人「domain にありうるパターンをステートマシーン的な感じで、
 * application で実際にローリング開始時の姿勢や押した秒数とかを分岐させる」)。
 * しゃがんで転がる・跳び越えると、しゃがんで終わる (2026-12-31 本人「そのまま crouch で終わって欲しい」)。
 * **転がりは伏せでも終われる** (長押しで伏せて終わる、2026-12-31 本人「ローリングから prone は？」)。
 * 転がりの終わり方は、転がっている間にも変えられる (Body.endAs。押したままの長さが分かるのは転がり始めた後なので)。
 * 書いていない始めの姿勢は、NEEDS の姿勢の決まり (roll-stance など) が断る
 */
export const ENDS: Partial<Record<Act, { readonly rule: BodyRuleId; readonly from: Partial<Record<Stance, readonly Stance[]>> }>> = {
  roll: { rule: 'roll-end', from: { stand: ['stand', 'prone'], crouch: ['crouch', 'prone'] } },
  vault: { rule: 'vault-end', from: { stand: ['stand'], crouch: ['crouch'] } },
  vaultUp: { rule: 'vault-end', from: { stand: ['stand'], crouch: ['crouch'] } },
}

/**
 * **姿勢を変えるだけで、動作になる組み合わせ** (前の姿勢 → 頼まれた姿勢)。伏せ ⇔ しゃがみは時間がかかる
 * (2026-12-31 本人。型は Prone2Crouch、しゃがみから伏せるは同じ型を逆に流す)。終わると AFTER の姿勢になる。
 * **伏せから立つも時間がかかる** (2026-12-31 本人「prone から stand になる時にモーションが欲しい」。型は Prone2Crouch の後半に
 * Crouch2Standing をつないだ物)。**しゃがみから立つも** (本人「crouch から stand」、Crouch2Standing、0.73 秒)。
 * **立ちから伏せるも** (2027-01-01 本人「stand から prone へのモーションは？」。しゃがみから立つ型を逆に流し、しゃがみから伏せる型へ重ねた物、1.3 秒)。
 * 立ちからしゃがむは今のまま (すぐ変わる)
 */
export const STANCE_ACTS: Partial<Record<Stance, Partial<Record<Stance, Act>>>> = { prone: { crouch: 'proneRise', stand: 'proneStand' }, crouch: { prone: 'proneDown', stand: 'crouchStand' }, stand: { prone: 'standProne' } }

/**
 * できない動きになった時に落とす先。走りながら伏せると、這う (伏せの歩き) に落ちる。
 * 姿勢を優先するのは、伏せるのは「身を隠す」ためで、速さを保ちたい操作ではないから
 */
export const FALLBACK_GAIT: Gait = 'walk'

/**
 * 物の種類ごとの「使う」。**どちらも構えている時だけ** — 銃は構えないと撃てない (2026-12-29 本人)、
 * 投げる物は振りかぶっている時だけ投げる (構える → 投擲、2026-12-29 本人)
 */
export const USE: Record<Kind, { readonly event: Event; readonly needsAim: boolean; readonly act: Act | null }> = {
  gun: { event: 'shot', needsAim: true, act: null },
  throwable: { event: 'throw', needsAim: true, act: 'throw' },
}

/** 「それをするのに要ること」の 1 つ。書いた所だけを見る (姿勢がこのどれか・構えがこう・倒れ方がこう) */
export interface Need {
  readonly rule: BodyRuleId
  readonly stances?: readonly Stance[]
  readonly aiming?: boolean
  readonly down?: Down
}

/**
 * **することごとの、それをするのに要ること** (と、足りない時の決まりの名前)。上から順に見て、最初に足りない所で断る。
 * 状況でできないこと (BLOCKED_BY) を先に見て、通ったらここを見る。
 * 物の決まり (構えないと使えない・残り・弾倉・予備) は物の表 (USE・weapon/specs.ts の WEAPON_SPECS) を引く
 *
 * - 転がる: 立ち・しゃがみから (**伏せたまま前へは転がれない**。伏せの転がりは横への寝返りで、別の動き)。構えていない時
 * - 跳び越える・ぶら下がる: 立ち・しゃがみから (mgo の movesTable と同じ)。跳び越えるは構えていない時
 * - 登る・手を離す: ぶら下がっている時
 * - 起き上がる: 倒れている時 (死んでいたら BLOCKED_BY.dead で先に断る)
 */
export const NEEDS: Partial<Record<Doing, readonly Need[]>> = {
  roll: [
    { rule: 'roll-stance', stances: ['stand', 'crouch'] },
    { rule: 'no-roll-aiming', aiming: false },
  ],
  vault: [
    { rule: 'vault-stance', stances: ['stand', 'crouch'] },
    { rule: 'no-vault-aiming', aiming: false },
  ],
  hang: [{ rule: 'hang-stance', stances: ['stand', 'crouch'] }],
  ladder: [{ rule: 'ladder-stance', stances: ['stand', 'crouch'] }],
  climb: [{ rule: 'not-hanging', stances: ['hang'] }],
  // 上端に着いた事実を受けるのは、はしごに掴まっている時だけ (掴む・登り切る最中は BLOCKED_BY の busy-ladder が断る)
  ladderTop: [{ rule: 'not-on-ladder', stances: ['ladder'] }],
  standUp: [{ rule: 'not-downed', down: 'downed' }],
}

/**
 * 姿勢ごとの**判定の頭の高さ** (m、床から)。遮蔽越しに見えるか・頭に当たったかはこの高さで決まる。
 * **構えでは変えない** — 構えの出し入れが「頭を撃たせない技」にならないように (2026-12-29 本人)。
 *
 * mgo の domain/player/stance.ts の HEAD_HEIGHT と同じ値 (49b374a)。伏せの 0.5 は実測 (0.11) より高い —
 * 起き上がりの途中は頭が上がるので、その中間を採っている。
 * **ぶら下がりは mgo に値が無い** — 縁の高さで決まるので、舞台を作る時に決める (今は立ちと同じ仮の値)
 */
export const HEAD_HEIGHT: Record<Stance, number> = { stand: 1.47, crouch: 0.94, prone: 0.5, hang: 1.47, ladder: 1.47 }
/*
 * はしごを登る速さと、上端までの高さはここに無い — 舞台の事実だから (2027-01-01 本人)。
 * domain は「上端に着いた」という事実を与えられたら、登り切る動作で答える (Body.ladderTop)。
 * 速さと進みは舞台/sim が持ち、試写では application/control.ts が持つ
 */
/** 倒れている・眠っている・死んでいる時の頭の高さ (mgo の HEAD_HEIGHT.down) */
export const DOWN_HEAD_HEIGHT = 0.3

/**
 * スタミナ。**麻酔で減り、0 になると眠る** (mgo の domain/player/stamina.ts と同じ物・同じ数)。
 * 戻るのは、しゃがんで止まっている間だけ (少し待ってから)
 */
export const STAMINA = {
  /** 上限 (湧いた時・起きた時) */
  max: 100,
  /** 眠っている長さ (秒)。mgo の SLEEP_SECONDS (もがいて縮めるのはまだ無い) */
  sleepSeconds: 60,
  /** しゃがんで止まってから、戻り始めるまで (秒)。mgo の STAMINA_RECOVER_DELAY */
  recoverDelay: 1.5,
  /** 戻る速さ (毎秒)。mgo の STAMINA_RECOVER_RATE */
  recoverRate: 5,
} as const

/**
 * グリップ。**ぶら下がっていられる時間は、その時のスタミナで決まる** (2026-12-30 本人)。
 * スタミナが満タンならこの秒数、半分なら半分。**ぶら下がってもスタミナは減らない** (グリップで眠ることはない)。
 * 時間を過ぎたら手が離れて落ちる (grip-out)。**地面に足が着いたら数え直す** (ぶら下がりでなくなったら 0)
 */
export const GRIP_SECONDS_AT_MAX = 10

/** 体力。**落ちて減る** (撃たれる・爆風で減るのはまだ無い)。0 になったら死ぬ。mgo の MAX_HEALTH と同じ */
export const LIFE_MAX = 100

/**
 * 落ちた時。**着地の速さで、軽い着地か強着地 (体力が減る) かが決まる** (mgo の domain/rule/damage.ts と同じ線・同じ数、2026-12-30 本人 OK)。
 * 速さは下までの高さから出す (落ちる時の重力は mgo の 9.8 × FALL_GRAVITY_SCALE 1.8)。
 * - 速さが safeSpeed (12 m/s = 4.1m) まで: 軽い着地。体力は減らない
 * - それを超えたら: 強着地。超えた 1 m/s ごとに damagePerSpeed 減る (5m で 14、10m で 75、12.6m で死ぬ)。
 *   **体力が 0 になる時も、着地してから死ぬ** (dropFatal。終わると、着地でかがんだまましゃがみで死んでいる。2026-12-30 本人
 *   「しっかり着地した上で死んで欲しい」)。上限は置かない —
 *   自分で飛び降りたことなので、高い所から落ちて死ぬのは筋が通る (mgo と同じ考え)
 */
/** 落ちる時の重力 (m/s²)。mgo と同じ 9.8 × FALL_GRAVITY_SCALE 1.8 */
export const FALL_GRAVITY = 9.8 * 1.8
export const FALL = { gravity: FALL_GRAVITY, safeSpeed: 12, damagePerSpeed: 11, landHeight: 1.5, landSeconds: (34 - 12) / 30 / 2 } as const
/*
 * 縁から落ちた時 (fall) の着地 (mgo の soldier.ts と同じ):
 * - landHeight (1.5m) から: 膝を曲げて受け止める (land)。landSeconds (0.37 秒、mgo の LANDING_TIME) は動けない。
 *   mgo は 1m (LANDING_MIN_SPEED 5.9 m/s) からだが、alacarte は 1.5m から (2027-01-02 本人「1.5m 未満なんもなしにしていいよ」)
 *   — 段 (0.25m) や跳び越えの高さで膝を曲げると、一段ごとに屈んで見える (mgo 2026-10-21 本人)
 * - safeSpeed を超えたら: 受け身 (landHard、mgo の hard_land)。体力が減る。0 になるなら dropFatal (着地してから死ぬ)
 * - それ未満: 何も流さず、その姿勢のまま
 */

/** その高さ (m) を落ちた時の着地の速さ (m/s) */
export function fallSpeed(height: number): number {
  return Math.sqrt(2 * FALL.gravity * Math.max(0, height))
}

/** その高さ (m) を落ちた時に減る体力。軽い着地なら 0 */
export function fallDamage(height: number): number {
  const speed = fallSpeed(height)
  return speed <= FALL.safeSpeed ? 0 : Math.round((speed - FALL.safeSpeed) * FALL.damagePerSpeed)
}

/** そのスタミナで、ぶら下がっていられる時間 (秒) */
export function gripLimit(stamina: number): number {
  return (GRIP_SECONDS_AT_MAX * stamina) / STAMINA.max
}

/** 今の状況 (最中の動作・ぶら下がり・倒れている・死んでいる) */
export function situationsOf(s: { readonly down: Down; readonly stance: Stance; readonly act: Act | null }): Situation[] {
  const out: Situation[] = []
  if (s.down === 'dead') out.push('dead')
  if (s.down === 'downed') out.push('downed')
  if (s.down === 'asleep') out.push('asleep')
  if (s.stance === 'hang') out.push('hanging')
  if (s.stance === 'ladder') out.push('onLadder')
  if (s.act !== null) out.push(s.act)
  return out
}

/** その状況でできない決まり全部。**止められる動作を止めることは、できないことにしない** */
export function blockedRules(situations: readonly Situation[], act: Act | null, doing: Doing): BodyRuleId[] {
  const rules: BodyRuleId[] = []
  for (const situation of situations) {
    if (act === situation && CANCELLED_BY[act]?.includes(doing)) continue
    const row = BLOCKED_BY[situation]
    if (row.blocks.includes(doing) && !rules.includes(row.rule)) rules.push(row.rule)
  }
  return rules
}

/** それをするのに要ること (NEEDS) で足りない決まり全部 */
export function lackingRules(s: { readonly stance: Stance; readonly aiming: boolean; readonly down: Down }, doing: Doing): BodyRuleId[] {
  const rules: BodyRuleId[] = []
  for (const need of NEEDS[doing] ?? []) {
    if (need.stances && !need.stances.includes(s.stance)) rules.push(need.rule)
    if (need.aiming !== undefined && s.aiming !== need.aiming) rules.push(need.rule)
    if (need.down !== undefined && s.down !== need.down) rules.push(need.rule)
  }
  return rules
}

/** 体側でできない決まり全部。状況 (BLOCKED_BY) を先に、要ること (NEEDS) を後に並べる (順序は表示のためだけ) */
/**
 * 頼まれた終わり方 (ends) で終われるか (ENDS)。始めた姿勢が表に無ければ見ない (姿勢の決まりが先に断る)
 */
export function checkEnds(s: { readonly stance: Stance }, act: Act, ends: Stance): BodyRuleId[] {
  const row = ENDS[act]
  const allowed = row?.from[s.stance]
  return row && allowed && !allowed.includes(ends) ? [row.rule] : []
}

export function checkRules(
  s: { readonly down: Down; readonly stance: Stance; readonly act: Act | null; readonly aiming: boolean },
  doing: Doing,
): BodyRuleId[] {
  return [...blockedRules(situationsOf(s), s.act, doing), ...lackingRules(s, doing)]
}
