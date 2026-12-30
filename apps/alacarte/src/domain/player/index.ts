/**
 * player の棚の扉。棚の外はここからだけ読む。
 * **決まりの表 (rules.ts) は出さない** — 体と持ち物を変えるのは Body / Player のメソッドだけ、
 * 今できることは Player.options() だけ
 */
export { Body, type BodyChanged, type BodyOutcome, type Change, type Note, type RuleId } from './body'
export { Player, type Changed, type Options, type Outcome, type Ticked } from './player'
export { GAITS, STANCES, type Act, type Down, type Event, type Gait, type Stance } from './types'
