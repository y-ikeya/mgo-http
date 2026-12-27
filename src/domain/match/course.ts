import type { Team } from '../player/player'
import { STAGES, type Spot, type StageName, type TargetSpot } from '../stage'
import type { ModeSpec } from './room'

/**
 * **1 人で的と遊ぶ部屋の、的と猫の置き方** (練習とタイムアタック)。
 *
 * どちらも「入る人の色が決まっていて、反対の色に的と猫を置く」部屋。違うのは置く場所の表だけ —
 * 練習はステージの targets / practiceDolls、タイムアタックはステージの timeAttack。
 * サーバーが的を並べる所 (server/world.ts) と猫を置く所 (server/arms/doll.ts) はここを引く。
 */

/** 的と猫の色。**入る人の反対の色。** 人どうしの部屋 (selfTeam が無い) では赤 */
export function rivalOf(mode: Pick<ModeSpec, 'selfTeam'>): Team {
  return mode.selfTeam === 'red' ? 'blue' : 'red'
}

/** その部屋に置く的と猫。**的と遊ぶ部屋でなければ空** */
export function courseOf(mode: Pick<ModeSpec, 'id' | 'selfTeam'>, stage: StageName): { targets: TargetSpot[]; dolls: Spot[] } {
  if (!mode.selfTeam) return { targets: [], dolls: [] }
  const spec = STAGES[stage]
  if (mode.id === 'TA') return spec.timeAttack ?? { targets: [], dolls: [] }
  return { targets: spec.targets, dolls: spec.practiceDolls ?? [] }
}
