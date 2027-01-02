/**
 * player のディレクトリのゲートウェイ。ディレクトリの外はここからだけ読む。
 * **集約は Player。外に出すのは Player とその答えの型だけ** — 中身の体 (Body) と武器 (Weapon) は出さない。
 * 体だけ・物だけで答えさせると、片方の理由を見ないまま「できる」と言えてしまうから (2026-12-30 本人)。
 * 決まりの表 (rules.ts) も出さない。今できることは Player.options() だけ
 */
export type { Note, RuleId } from './body'
export { Player, type ActMotion, type Change, type Changed, type Loadout, type Options, type Outcome, type Ticked } from './player'
/** 落ちる時の重力 (m/s²)。着地の決まり (落ちた高さ → 速さ) と同じ値を、落ちる動き (application) も使う */
export { FALL_GRAVITY } from './rules'
export { GAITS, STANCES, type Act, type Down, type Event, type Gait, type LadderEnd, type Stance } from './types'
