/**
 * 体の棚の扉。棚の外はここからだけ読む。
 * **決まりの表 (rules.ts) は出さない** — 体を変えるのは Body のメソッドだけ、今できることは Body.options() だけ
 */
export { Body, GAITS, STANCES, type Input, type Options, type Outcome } from './body'
export type { Act, Event, Gait, Stance } from './types'
