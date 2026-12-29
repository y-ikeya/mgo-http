/**
 * 体の棚の扉。棚の外はここからだけ読む。
 * **決まりの表 (rules.ts) は出さない** — 体を変えるのは Body のメソッドだけ、今できることは Body.options() だけ
 */
export { Body, type Change, type Changed, type Note, type Options, type Outcome, type Ticked } from './body'
export type { RuleId } from './rules'
export { GAITS, STANCES, type Act, type Down, type Event, type Gait, type Stance } from './types'
