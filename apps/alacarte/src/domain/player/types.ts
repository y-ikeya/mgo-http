/** 体の言葉 (型だけ)。表 (rules.ts) と Body (body.ts) の両方が読む */
import type { GAITS, GROUND_STANCES, STANCES } from './rules'

/** 動き。止まる・歩く・走る。**続く状態だけ** — 転がる・跳び越えるは一度きりの動作 (Act) */
export type Gait = (typeof GAITS)[number]

/** 姿勢。立つ・しゃがむ・伏せる・ぶら下がる */
export type Stance = (typeof STANCES)[number]
/** 入力で選べる姿勢 (ぶら下がるは Body.hang) */
export type GroundStance = (typeof GROUND_STANCES)[number]

/**
 * 最中の動作。**始まって、終わる** (終わりは Body.finish)。長さはここで決めない —
 * 試写では型の長さ (見た目) で終わりを知らせてもらう。撃つは一瞬なので最中を持たない。
 * **リロードだけは長さを domain が持つ** (銃の決まり、item.ts の reload)。時間で進み (Body.tick)、弾が移る位置を過ぎたら移る
 *
 * roll 転がる / throw 投げる / reload リロード / vault 跳び越える / vaultUp 乗り越える /
 * grab (縁から体を落として) 手を掛ける / climb (ぶら下がりから) 登る / drop (ぶら下がりから) 手を離す / standUp 起き上がる
 */
export type Act = 'roll' | 'throw' | 'reload' | 'vault' | 'vaultUp' | 'grab' | 'climb' | 'drop' | 'standUp'

/** 倒れているか。none 普段 / downed 倒れている (起き上がれる) / dead 死んでいる */
export type Down = 'none' | 'downed' | 'dead'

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
  | 'knocked'
  | 'died'
  | 'standUp'
