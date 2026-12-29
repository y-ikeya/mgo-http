/** 体の言葉 (型だけ)。表 (rules.ts) と Body (body.ts) の両方が読む */
import type { GAITS, STANCES } from './rules'

/** 動き。止まる・歩く・走る。**続く状態だけ** — 転がるは一度きりの動作 (Act) */
export type Gait = (typeof GAITS)[number]

/** 姿勢。立つ・しゃがむ・伏せる */
export type Stance = (typeof STANCES)[number]

/**
 * 最中の動作。**始まって、終わる** (終わりは Body.finish)。長さはここで決めない —
 * 試写では型の長さ (見た目) で終わりを知らせてもらう。転がる・投げる。撃つは一瞬なので最中を持たない
 */
export type Act = 'roll' | 'throw'

/** 起きた出来事 (見た目と音の手掛かり) */
export type Event = 'shot' | 'throw' | 'roll'
