/**
 * 体の言葉 (一覧と型)。**何があるか**だけを書く — 何ができる・できないは決まりの表 (rules.ts)。
 * 表 (rules.ts) と Body (body.ts) の両方が読む。ここは何も読まない (土台)
 */

/** 動き。止まる・歩く・走る。**続く状態だけ** — 転がる・跳び越えるは一度きりの動作 (Act) */
export const GAITS = ['still', 'walk', 'run'] as const
export type Gait = (typeof GAITS)[number]

/** 姿勢。立つ・しゃがむ・伏せる・ぶら下がる・はしごに掴まる */
export const STANCES = ['stand', 'crouch', 'prone', 'hang', 'ladder'] as const
export type Stance = (typeof STANCES)[number]

/** はしごのどちらの端から掴むか。立っている所は舞台の事実なので、外から与えられる (bottom 下で・top 上で) */
export type LadderEnd = 'bottom' | 'top'

/**
 * 最中の動作。**始まって、終わる** (終わりは Body.finish)。長さはここで決めない —
 * 試写では型の長さ (見た目) で終わりを知らせてもらう。撃つは一瞬なので最中を持たない。
 * **リロードだけは長さを domain が持つ** (銃の決まり、weapon/specs.ts の reload)。時間で進み (Body.tick)、弾が移る位置を過ぎたら移る
 *
 * roll 転がる / throw 投げる / reload リロード / vault 跳び越える / vaultUp 乗り越える /
 * grab (縁から体を落として) 手を掛ける / climb (ぶら下がりから) 登る / drop (ぶら下がりから) 手を離して落ちる (着地の反応は、落ちた高さを与えられて fell が答える) /
 * dropHard (ぶら下がりから) 手を離して強着地する (下まで高い時。体力が減る) /
 * dropFatal (ぶら下がりから) 手を離して強着地し、死ぬ (体力が 0 になる高さ。着地してから死ぬ) / standUp 起き上がる /
 * proneRise 伏せからしゃがむ / proneDown しゃがみから伏せる / proneStand 伏せから立つ / crouchStand しゃがみから立つ / standProne 立ちから伏せる (姿勢の段で伏せ ⇔ しゃがみを変えた時。終わるまで姿勢は前のまま) /
 * windup 投げる物を振りかぶる (構えた時。終わると振りかぶったまま構えている。構えを解く・持ち替えると止まる) /
 * ladderMount (下で) はしごを掴む / ladderMountDown (上で) 振り返ってはしごを掴み、降り始める / ladderTop はしごを登り切る (上端に着いた時。終わると縁の上に立つ)
 */
export type Act = 'roll' | 'throw' | 'reload' | 'vault' | 'vaultUp' | 'grab' | 'climb' | 'drop' | 'dropHard' | 'dropFatal' | 'standUp' | 'proneRise' | 'proneDown' | 'proneStand' | 'crouchStand' | 'standProne' | 'windup' | 'ladderMount' | 'ladderMountDown' | 'ladderTop' | 'fall' | 'land' | 'landHard'

/**
 * 倒れているか。none 普段 / downed 倒れている (起き上がれる) / asleep 眠っている (スタミナが 0。時間で起きる) / dead 死んでいる
 */
export type Down = 'none' | 'downed' | 'asleep' | 'dead'

/** 起きた出来事 (見た目と音の手掛かり)。loaded は弾が弾倉へ移った、reloaded はリロードの動作が終わった */
export type Event =
  | 'shot'
  | 'throw'
  | 'roll'
  | 'reload'
  | 'loaded'
  | 'reloaded'
  | 'vault'
  | 'vaultUp'
  | 'hang'
  | 'climb'
  | 'drop'
  /** はしごを掴んだ */
  | 'ladder'
  /** はしごの上端に着いて、登り切り始めた */
  | 'ladderTop'
  | 'knocked'
  | 'died'
  | 'standUp'
  /** 麻酔を受けた (スタミナが減った。眠ってはいない) */
  | 'sedated'
  /** 麻酔でスタミナが 0 になり、眠った */
  | 'slept'
  /** 眠りから起きた */
  | 'woke'
